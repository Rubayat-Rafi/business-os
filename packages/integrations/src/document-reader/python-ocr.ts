/**
 * Persistent stdio bridge to the Python hybrid OCR runner (`scripts/ocr_invoices.py`).
 * Uses Docling (full-page OCR + table structure) for full-width invoice pages and
 * RapidOCR (spatial row-grouped) for narrow thermal receipts and photos.
 */
import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import fs from "node:fs";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { DocumentReading, ReadMethod } from "./read-document.js";

interface PythonPageReading {
  page: number;
  text: string;
  method: ReadMethod;
  confidence: number | null;
  engine?: string;
}

interface PythonOcrResponse {
  ok: boolean;
  id?: number;
  method?: ReadMethod;
  text?: string;
  pages?: number;
  ocrConfidence?: number | null;
  warnings?: string[];
  pageReadings?: PythonPageReading[];
  error?: string;
}

interface PendingRequest {
  id: number;
  resolve: (value: PythonOcrResponse) => void;
  reject: (reason: Error) => void;
  timer: ReturnType<typeof setTimeout>;
}

const MIME_TO_EXT: Record<string, string> = {
  "application/pdf": ".pdf",
  "image/png": ".png",
  "image/jpeg": ".jpg",
  "image/webp": ".webp",
  "image/gif": ".gif",
  "image/bmp": ".bmp",
  "image/tiff": ".tif",
};

function findRepoRoot(): string | null {
  const starts = [path.dirname(fileURLToPath(import.meta.url)), process.cwd()];
  for (const start of starts) {
    let cur = path.resolve(start);
    for (let depth = 0; depth < 8; depth += 1) {
      if (fs.existsSync(path.join(cur, "scripts", "ocr_invoices.py"))) {
        return cur;
      }
      const parent = path.dirname(cur);
      if (parent === cur) break;
      cur = parent;
    }
  }
  return null;
}

export function resolvePythonOcrConfig(): {
  mode: "auto" | "python" | "tesseract";
  pythonPath: string | null;
  scriptPath: string | null;
  artifactsDir: string | null;
} {
  const rawMode = (process.env.BUSINESSOS_OCR_ENGINE ?? "auto").trim().toLowerCase();
  const mode = rawMode === "python" ? "python" : rawMode === "tesseract" || rawMode === "local" ? "tesseract" : "auto";

  const repoRoot = findRepoRoot();
  const scriptPath = repoRoot ? path.join(repoRoot, "scripts", "ocr_invoices.py") : null;

  const isWin = process.platform === "win32";
  const venvRel = isWin ? ["Scripts", "python.exe"] : ["bin", "python"];
  const pythonCandidates = [
    process.env.BUSINESSOS_OCR_PYTHON?.trim(),
    repoRoot ? path.join(repoRoot, ".venv-ocr", ...venvRel) : null,
    isWin ? null : "/opt/ocr-venv/bin/python",
    path.join(os.homedir(), "venvs", "ocr", ...venvRel),
  ].filter((p): p is string => Boolean(p));

  const pythonPath = pythonCandidates.find((p) => fs.existsSync(p)) ?? null;

  const artifactCandidates = [
    process.env.BUSINESSOS_OCR_ARTIFACTS_DIR?.trim(),
    repoRoot ? path.join(repoRoot, ".data", "ocr-models") : null,
  ].filter((p): p is string => Boolean(p));

  const artifactsDir = artifactCandidates.find((p) => fs.existsSync(p)) ?? null;
  return { mode, pythonPath, scriptPath, artifactsDir };
}

export function shouldUsePythonOcr(): boolean {
  const cfg = resolvePythonOcrConfig();
  if (cfg.mode === "tesseract") return false;
  if (cfg.mode === "python") return true;
  return Boolean(cfg.pythonPath && cfg.scriptPath);
}

class PythonOcrWorker {
  private child: ChildProcessWithoutNullStreams | null = null;
  private buffer = "";
  private nextId = 1;
  private inFlight: PendingRequest | null = null;
  private queue: Array<{
    payload: Record<string, unknown>;
    timeoutMs: number;
    resolve: (v: PythonOcrResponse) => void;
    reject: (e: Error) => void;
  }> = [];
  private idleTimer: ReturnType<typeof setTimeout> | null = null;
  private stderrTail = "";

  constructor() {
    process.once("exit", () => this.shutdown());
  }

  private clearIdleTimer() {
    if (this.idleTimer) {
      clearTimeout(this.idleTimer);
      this.idleTimer = null;
    }
  }

  private armIdleTimer() {
    this.clearIdleTimer();
    this.idleTimer = setTimeout(() => {
      if (!this.inFlight && this.queue.length === 0) {
        this.shutdown();
      }
    }, 30_000);
    this.idleTimer.unref();
  }

  private ensureStarted(): ChildProcessWithoutNullStreams {
    if (this.child && !this.child.killed && this.child.exitCode === null) {
      return this.child;
    }
    const cfg = resolvePythonOcrConfig();
    if (!cfg.pythonPath || !cfg.scriptPath) {
      throw new Error(
        "Python OCR environment not found. Create .venv-ocr or set BUSINESSOS_OCR_PYTHON.",
      );
    }
    const args = ["-u", cfg.scriptPath, "--serve", "--mode", "hybrid"];
    if (cfg.artifactsDir) {
      args.push("--artifacts-dir", cfg.artifactsDir);
    }
    const child = spawn(cfg.pythonPath, args, {
      stdio: ["pipe", "pipe", "pipe"],
      shell: false,
      windowsHide: true,
      env: {
        ...process.env,
        ...(cfg.artifactsDir ? { HF_HUB_OFFLINE: "1" } : {}),
      },
    });
    this.buffer = "";
    this.stderrTail = "";

    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (chunk: string) => {
      this.buffer += chunk;
      let nl = this.buffer.indexOf("\n");
      while (nl !== -1) {
        const line = this.buffer.slice(0, nl).trim();
        this.buffer = this.buffer.slice(nl + 1);
        if (line && this.inFlight) {
          const current = this.inFlight;
          this.inFlight = null;
          clearTimeout(current.timer);
          try {
            const parsed = JSON.parse(line) as PythonOcrResponse;
            current.resolve(parsed);
          } catch (err) {
            current.reject(new Error(`Invalid Python OCR output: ${String(err)}`));
          }
          this.pump();
        }
        nl = this.buffer.indexOf("\n");
      }
    });

    child.stderr.setEncoding("utf8");
    child.stderr.on("data", (chunk: string) => {
      this.stderrTail = (this.stderrTail + chunk).slice(-2000);
    });

    child.on("exit", (code) => {
      this.clearIdleTimer();
      this.child = null;
      if (this.inFlight) {
        const current = this.inFlight;
        this.inFlight = null;
        clearTimeout(current.timer);
        current.reject(
          new Error(`Python OCR worker exited (code ${code ?? "unknown"}): ${this.stderrTail.trim()}`),
        );
      }
      this.pump();
    });

    child.on("error", (err) => {
      this.clearIdleTimer();
      this.child = null;
      if (this.inFlight) {
        const current = this.inFlight;
        this.inFlight = null;
        clearTimeout(current.timer);
        current.reject(err);
      }
      this.pump();
    });

    this.child = child;
    return child;
  }

  private pump() {
    if (this.inFlight) return;
    const next = this.queue.shift();
    if (!next) {
      this.armIdleTimer();
      return;
    }
    this.clearIdleTimer();
    let child: ChildProcessWithoutNullStreams;
    try {
      child = this.ensureStarted();
    } catch (err) {
      next.reject(err instanceof Error ? err : new Error(String(err)));
      this.pump();
      return;
    }
    const id = this.nextId++;
    const timer = setTimeout(() => {
      if (this.inFlight?.id === id) {
        const expired = this.inFlight;
        this.inFlight = null;
        this.shutdown();
        expired.reject(new Error("Python OCR timed out while reading document."));
        this.pump();
      }
    }, next.timeoutMs);
    timer.unref();
    this.inFlight = { id, resolve: next.resolve, reject: next.reject, timer };
    child.stdin.write(JSON.stringify({ ...next.payload, id }) + "\n");
  }

  request(payload: Record<string, unknown>, timeoutMs: number): Promise<PythonOcrResponse> {
    return new Promise((resolve, reject) => {
      this.queue.push({ payload, timeoutMs, resolve, reject });
      this.pump();
    });
  }

  shutdown() {
    this.clearIdleTimer();
    if (this.child) {
      const c = this.child;
      this.child = null;
      try {
        c.stdin.end();
        c.kill();
      } catch {
        // Ignore teardown errors when process has already exited.
      }
    }
  }
}

const worker = new PythonOcrWorker();

export function shutdownPythonOcr(): void {
  worker.shutdown();
}

function extensionFor(fileName: string, mimeType: string): string {
  const ext = path.extname(fileName).toLowerCase();
  if (ext && /^[a-z0-9.]{2,6}$/.test(ext)) return ext;
  return MIME_TO_EXT[mimeType.toLowerCase()] ?? ".bin";
}

export async function readWithPythonOcr(input: {
  bytes: Uint8Array;
  fileName: string;
  mimeType: string;
  maxPages?: number;
  mode?: "hybrid" | "docling" | "rapidocr";
}): Promise<DocumentReading> {
  const tempDir = await fsp.mkdtemp(path.join(os.tmpdir(), "businessos-ocr-"));
  const filePath = path.join(tempDir, `upload${extensionFor(input.fileName, input.mimeType)}`);
  try {
    await fsp.writeFile(filePath, input.bytes);
    const timeoutMs = Math.max(180_000, (input.maxPages ?? 40) * 30_000);
    const res = await worker.request(
      {
        file_path: filePath,
        mode: input.mode ?? "hybrid",
        dpi: 250,
        ...(input.maxPages ? { max_pages: input.maxPages } : {}),
      },
      timeoutMs,
    );
    if (!res.ok || !res.method) {
      throw new Error(res.error || "Python OCR returned an error");
    }
    return {
      method: res.method,
      text: res.text ?? "",
      pages: res.pages ?? 1,
      ocrConfidence: res.ocrConfidence ?? null,
      warnings: res.warnings ?? [],
      pageReadings: (res.pageReadings ?? []).map((p) => ({
        page: p.page,
        text: p.text,
        method: p.method,
        confidence: p.confidence,
      })),
    };
  } finally {
    await fsp.rm(tempDir, { recursive: true, force: true }).catch(() => undefined);
  }
}
