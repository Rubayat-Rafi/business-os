/**
 * Reads the text of an uploaded file on this server. Nothing is sent to an outside service.
 * - Digital PDFs: text layer, rebuilt into rows so table lines stay together.
 * - Scanned PDFs and photos: OCR with Tesseract and the English model shipped in node_modules.
 * - CSV and text files: read as text.
 */
import { createRequire } from "node:module";
import path from "node:path";
import { readWithPythonOcr, resolvePythonOcrConfig, shouldUsePythonOcr } from "./python-ocr.js";

export type ReadMethod = "pdf_text" | "pdf_ocr" | "image_ocr" | "plain_text" | "unreadable" | "openai";

export interface DocumentReading {
  method: ReadMethod;
  text: string;
  pages: number;
  ocrConfidence: number | null;
  warnings: string[];
  pageReadings?: Array<{ page: number; text: string; method: ReadMethod; confidence: number | null }>;
}

export interface ReadDocumentInput {
  bytes: Uint8Array;
  mimeType: string;
  fileName: string;
  maxOcrPages?: number;
  ocrMode?: "hybrid" | "docling" | "rapidocr";
}

const require = createRequire(import.meta.url);

function englishModelPath(): string {
  return path.join(path.dirname(require.resolve("@tesseract.js-data/eng/package.json")), "4.0.0_best_int");
}

function looksLikePdf(bytes: Uint8Array): boolean {
  return bytes.length > 4 && bytes[0] === 0x25 && bytes[1] === 0x50 && bytes[2] === 0x44 && bytes[3] === 0x46;
}

function decodeText(bytes: Uint8Array): string {
  return Buffer.from(bytes).toString("utf8").replace(/\r\n?/g, "\n");
}

function mostlyPrintable(text: string): boolean {
  if (!text) return false;
  const sample = text.slice(0, 4000);
  const printable = sample.replace(/[^\x20-\x7E\n\t]/g, "").length;
  return printable / sample.length > 0.85;
}

function letterCount(text: string): number {
  return (text.match(/[A-Za-z]/g) ?? []).length;
}

interface TextItem {
  str: string;
  x: number;
  y: number;
  width: number;
  fontSize: number;
}

/** Groups PDF text items that share a baseline into one line, in reading order. */
function rebuildLines(items: TextItem[]): string[] {
  const visible = items.filter((it) => it.str.trim().length > 0);
  visible.sort((a, b) => (Math.abs(b.y - a.y) > 0.5 ? b.y - a.y : a.x - b.x));
  const rows: TextItem[][] = [];
  for (const item of visible) {
    const row = rows[rows.length - 1];
    const tolerance = Math.max(2, (item.fontSize || 10) * 0.45);
    if (row && Math.abs(row[0]!.y - item.y) <= tolerance) row.push(item);
    else rows.push([item]);
  }
  return rows.map((row) => {
    row.sort((a, b) => a.x - b.x);
    let line = "";
    let prevEnd: number | null = null;
    for (const item of row) {
      const size = item.fontSize || 10;
      if (prevEnd !== null) {
        const gap = item.x - prevEnd;
        if (gap > size * 1.2) line += "   ";
        else if (gap > size * 0.12 && !line.endsWith(" ") && !item.str.startsWith(" ")) line += " ";
      }
      line += item.str;
      prevEnd = item.x + item.width;
    }
    return line.replace(/\s+$/, "");
  });
}

async function ocrImages(images: Uint8Array[]): Promise<{ text: string; confidence: number | null }> {
  const { createWorker } = await import("tesseract.js");
  const worker = await createWorker("eng", 1, { langPath: englishModelPath(), cacheMethod: "none", gzip: true });
  try {
    const texts: string[] = [];
    const confidences: number[] = [];
    for (const image of images) {
      const { data } = await worker.recognize(Buffer.from(image));
      texts.push(data.text);
      confidences.push(data.confidence);
    }
    const confidence = confidences.length ? Math.round(confidences.reduce((s, c) => s + c, 0) / confidences.length) : null;
    return { text: texts.join("\n\f\n").replace(/\n{3,}/g, "\n\n").trim(), confidence };
  } finally {
    await worker.terminate();
  }
}

/** Large phone photos are scaled down and turned gray before OCR. That is faster and reads as well. */
async function prepareImage(bytes: Uint8Array): Promise<Uint8Array> {
  try {
    const { createCanvas, loadImage } = await import("@napi-rs/canvas");
    const img = await loadImage(Buffer.from(bytes));
    const longest = Math.max(img.width, img.height);
    const scale = longest > 2200 ? 2200 / longest : longest < 900 ? 900 / longest : 1;
    const width = Math.max(1, Math.round(img.width * scale));
    const height = Math.max(1, Math.round(img.height * scale));
    const canvas = createCanvas(width, height);
    const ctx = canvas.getContext("2d");
    ctx.fillStyle = "#ffffff";
    ctx.fillRect(0, 0, width, height);
    ctx.drawImage(img, 0, 0, width, height);
    const pixels = ctx.getImageData(0, 0, width, height);
    const d = pixels.data;
    for (let i = 0; i < d.length; i += 4) {
      const gray = Math.round(0.299 * d[i]! + 0.587 * d[i + 1]! + 0.114 * d[i + 2]!);
      d[i] = gray;
      d[i + 1] = gray;
      d[i + 2] = gray;
    }
    ctx.putImageData(pixels, 0, 0);
    return canvas.toBuffer("image/png");
  } catch {
    return bytes;
  }
}

function isHeic(mime: string, name: string): boolean {
  return mime.includes("heic") || mime.includes("heif") || /\.hei[cf]$/.test(name);
}

/** iPhone photos are HEIC. They are turned into a JPEG so they can be read and shown in any browser. */
export async function heicToJpeg(bytes: Uint8Array): Promise<Uint8Array | null> {
  try {
    const { default: decode } = await import("heic-decode");
    const image = await decode({ buffer: Buffer.from(bytes) });
    const { createCanvas } = await import("@napi-rs/canvas");
    const canvas = createCanvas(image.width, image.height);
    const ctx = canvas.getContext("2d");
    const pixels = ctx.createImageData(image.width, image.height);
    pixels.data.set(image.data);
    ctx.putImageData(pixels, 0, 0);
    return canvas.toBuffer("image/jpeg", 90);
  } catch {
    return null;
  }
}

export interface PreparedUpload {
  bytes: Uint8Array;
  mimeType: string;
  fileName: string;
  convertedFrom: string | null;
}

/**
 * The file as it is stored. A HEIC photo is kept as a JPEG of the same picture, so every browser can show it.
 * Every other file is stored exactly as uploaded.
 */
export async function prepareUpload(input: { bytes: Uint8Array; mimeType: string; fileName: string }): Promise<PreparedUpload> {
  const mime = input.mimeType.toLowerCase();
  if (isHeic(mime, input.fileName.toLowerCase())) {
    const jpeg = await heicToJpeg(input.bytes);
    if (jpeg) {
      const base = input.fileName.replace(/\.hei[cf]$/i, "");
      return { bytes: jpeg, mimeType: "image/jpeg", fileName: `${base}.jpg`, convertedFrom: mime.includes("heif") ? "image/heif" : "image/heic" };
    }
  }
  return { bytes: input.bytes, mimeType: input.mimeType, fileName: input.fileName, convertedFrom: null };
}

function lowConfidenceWarning(confidence: number | null): string[] {
  if (confidence === null || confidence >= 70) return [];
  return ["Parts of this picture were hard to read. Check each value against the picture, or retake it straight on in good light."];
}

export async function readDocument(input: ReadDocumentInput): Promise<DocumentReading> {
  const mime = input.mimeType.toLowerCase();
  const name = input.fileName.toLowerCase();

  if (mime.startsWith("image/") || /\.(png|jpe?g|webp|bmp|gif|tiff?|hei[cf])$/.test(name)) {
    let bytes = input.bytes;
    if (isHeic(mime, name)) {
      const jpeg = await heicToJpeg(input.bytes);
      if (!jpeg) {
        return {
          method: "unreadable",
          text: "",
          pages: 1,
          ocrConfidence: null,
          warnings: ["This HEIC photo could not be opened. Send it again as a JPG or PNG, or type the values next to it."],
        };
      }
      bytes = jpeg;
    }
    const usePython = shouldUsePythonOcr();
    if (usePython) {
      try {
        return await readWithPythonOcr({ bytes, mimeType: mime, fileName: input.fileName, mode: input.ocrMode });
      } catch (err) {
        if (resolvePythonOcrConfig().mode === "python") throw err;
      }
    }
    const prepared = await prepareImage(bytes);
    const { text, confidence } = await ocrImages([prepared]);
    return {
      method: letterCount(text) > 0 ? "image_ocr" : "unreadable",
      text,
      pages: 1,
      ocrConfidence: confidence,
      warnings: letterCount(text) > 0 ? lowConfidenceWarning(confidence) : ["No text was found in this picture. Enter the values by hand."],
    };
  }

  if (mime === "application/pdf" || name.endsWith(".pdf")) {
    if (!looksLikePdf(input.bytes)) {
      const text = decodeText(input.bytes);
      if (mostlyPrintable(text)) return { method: "plain_text", text: text.trim(), pages: 1, ocrConfidence: null, warnings: [] };
      return { method: "unreadable", text: "", pages: 0, ocrConfidence: null, warnings: ["This file is not a readable PDF."] };
    }
    if (shouldUsePythonOcr()) {
      try {
        return await readWithPythonOcr({
          bytes: input.bytes,
          mimeType: mime,
          fileName: input.fileName,
          maxPages: input.maxOcrPages,
          mode: input.ocrMode,
        });
      } catch (err) {
        if (resolvePythonOcrConfig().mode === "python") throw err;
      }
    }
    const { getDocumentProxy, extractTextItems, renderPageAsImage } = await import("unpdf");
    const pdf = await getDocumentProxy(new Uint8Array(input.bytes));
    const { totalPages, items } = await extractTextItems(pdf);
    const pageTexts = items.map((pageItems) => rebuildLines(pageItems as TextItem[]).join("\n"));
    const pageReadings: NonNullable<DocumentReading["pageReadings"]> = [];
    const warnings: string[] = [];
    let remaining = input.maxOcrPages ?? totalPages;
    for (let index = 0; index < totalPages; index++) {
      const source = pageTexts[index] ?? "";
      const words = source.match(/[A-Za-z]{2,}/g) ?? [];
      const damaged = source.match(/[~_¦]/g)?.length ?? 0;
      const good = letterCount(source) >= 25 && words.length > 5 && damaged < words.length / 4;
      if (good) {
        pageReadings.push({ page: index + 1, text: source, method: "pdf_text", confidence: null });
        continue;
      }
      if (remaining-- <= 0) {
        pageReadings.push({ page: index + 1, text: source, method: "unreadable", confidence: null });
        warnings.push(`Page ${index + 1} needs OCR. Read limit reached.`);
        continue;
      }
      try {
        const rendered = await renderPageAsImage(pdf, index + 1, { canvasImport: () => import("@napi-rs/canvas"), scale: 2 });
        const ocr = await ocrImages([rendered]);
        pageReadings.push({ page: index + 1, text: ocr.text || source, method: "pdf_ocr", confidence: ocr.confidence });
        warnings.push(...lowConfidenceWarning(ocr.confidence).map(w => `Page ${index + 1}. ${w}`));
      } catch {
        pageReadings.push({ page: index + 1, text: source, method: "unreadable", confidence: null });
        warnings.push(`Page ${index + 1} could not be read. Enter its values manually.`);
      }
    }
    return {
      method: pageReadings.some(p => p.method === "pdf_ocr") ? "pdf_ocr" : "pdf_text",
      text: pageReadings.map(p => p.text).join("\n\f\n"),
      pages: totalPages, ocrConfidence: null, warnings, pageReadings,
    };
  }

  const text = decodeText(input.bytes);
  if (mostlyPrintable(text)) return { method: "plain_text", text: text.trim(), pages: 1, ocrConfidence: null, warnings: [] };
  return {
    method: "unreadable",
    text: "",
    pages: 0,
    ocrConfidence: null,
    warnings: ["This file type cannot be read. Upload a PDF, a photo (JPG or PNG), or a CSV file."],
  };
}
