import { execFileSync, spawn } from "node:child_process";
import { createInterface } from "node:readline/promises";
import { Writable } from "node:stream";
import { fileURLToPath } from "node:url";

process.chdir(fileURLToPath(new URL("../", import.meta.url)));

// Only replace a preview launched in this workspace. Leave other apps and databases alone.
function previewProcesses() {
  if (process.platform !== "win32") return [];
  const query = `
    $ErrorActionPreference = "Stop"
    $ports = @(Get-NetTCPConnection -LocalPort 3001,5433,5173 -State Listen -ErrorAction SilentlyContinue)
    if (!$ports.Count) { return }
    $apiId = ($ports | Where-Object LocalPort -eq 3001).OwningProcess
    $webId = ($ports | Where-Object LocalPort -eq 5173).OwningProcess
    if (!$apiId -or !$webId -or ($ports | Where-Object LocalPort -eq 5433).OwningProcess -ne $apiId) {
      throw "Cannot verify preview ports. Stop the current preview first."
    }
    $project = (Get-Location).Path
    $parentId = [int](Get-Content -LiteralPath ".data/local-deploy.pid" -Raw)
    $api = Get-CimInstance Win32_Process -Filter "ProcessId=$apiId"
    $web = Get-CimInstance Win32_Process -Filter "ProcessId=$webId"
    if ($api.ParentProcessId -ne $parentId -or !$api.CommandLine.Contains($project) -or
        !$api.CommandLine.Contains("scripts/dev-preview.ts") -or !$web.CommandLine.Contains($project) -or
        $web.CommandLine -notmatch 'vite') {
      throw "Ports in use by another process. Stop the current preview first."
    }
    ConvertTo-Json -InputObject @($webId,$apiId) -Compress
  `;
  const result = execFileSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", query],
    { encoding: "utf8", windowsHide: true }).trim();
  return result ? JSON.parse(result) : [];
}

async function launch() {
  const existing = previewProcesses();
  if (process.argv.includes("--check")) {
    console.log(existing.length ? "Verified the running BusinessOS preview." : "No existing Windows preview detected.");
    return;
  }
  if (existing.length && !process.argv.includes("--restart")) throw new Error("Save edits and finish uploads before using --restart.");
  if (!process.stdin.isTTY) throw new Error("Run this command in an interactive terminal.");
  const hidden = new Writable({ write(_chunk, _encoding, done) { done(); } });
  const reader = createInterface({ input: process.stdin, output: hidden, terminal: true, historySize: 0 });
  process.stdout.write("OpenAI API key for this session (hidden, Enter to continue) ");
  let key;
  try { key = (await reader.question("")).trim(); }
  finally { reader.close(); process.stdout.write("\n"); }
  if (!key) throw new Error("No key entered. Preview unchanged.");
  if (existing.length) {
    if (JSON.stringify(previewProcesses()) !== JSON.stringify(existing)) throw new Error("Preview changed. Try again.");
    for (const pid of existing) process.kill(pid);
  }
  const child = spawn(process.execPath, ["node_modules/tsx/dist/cli.mjs", "--tsconfig", "tsconfig.base.json", "scripts/dev-preview.ts"], {
    stdio: "inherit", env: { ...process.env, DOCUMENT_EXTRACTION_PROVIDER: "openai", OPENAI_API_KEY: key },
  });
  child.on("exit", code => { process.exitCode = code ?? 1; });
}

launch().catch(error => { console.error(error.message); process.exitCode = 1; });
