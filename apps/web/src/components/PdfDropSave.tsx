import { useRef, useState } from "react";
import { CheckCircle2, Upload } from "lucide-react";
import { apiRequest, errorText } from "../api.ts";

export interface PdfIntakeResult {
  savedTargetType: string;
  savedTargetId: string;
  documentId: string;
  resolvedCategory: string;
  locationCode: string;
  summaryMessage: string;
  duplicate?: boolean;
  extracted: Record<string, unknown>;
}

export type UploadHint =
  | "auto"
  | "fuel"
  | "fuel_delivery"
  | "fuel_invoice"
  | "inventory"
  | "bill"
  | "license"
  | "utility_bill"
  | "insurance_permit"
  | "general_document";

const MAX_BYTES = 15 * 1024 * 1024;

export function fileToBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const text = String(reader.result ?? "");
      resolve(text.slice(text.indexOf(",") + 1));
    };
    reader.onerror = () => reject(new Error("The file could not be opened."));
    reader.readAsDataURL(file);
  });
}

export function inferMimeType(file: File): string {
  const ext = file.name.split(".").pop()?.toLowerCase() ?? "";
  const byExt: Record<string, string> = {
    pdf: "application/pdf",
    jpg: "image/jpeg",
    jpeg: "image/jpeg",
    png: "image/png",
    webp: "image/webp",
    heic: "image/heic",
    heif: "image/heif",
    tif: "image/tiff",
    tiff: "image/tiff",
    txt: "text/plain",
    csv: "text/csv",
    json: "application/json",
  };
  if (file.type) return file.type;
  return byExt[ext] ?? "application/octet-stream";
}

export const UPLOAD_ACCEPT = ".pdf,.png,.jpg,.jpeg,.webp,.heic,.heif,.tif,.tiff,.txt,.csv,.json,image/*,application/pdf";

export function PdfDropSave({
  token,
  targetHint,
  locationId,
  title,
  subtitle,
  buttonLabel = "Upload file or photo",
  onCompleted,
}: {
  token: string;
  targetHint: UploadHint;
  locationId?: string;
  title: string;
  subtitle: string;
  buttonLabel?: string;
  onCompleted?: (res: PdfIntakeResult) => void;
}) {
  const inputRef = useRef<HTMLInputElement | null>(null);
  const [busy, setBusy] = useState(false);
  const [dragging, setDragging] = useState(false);
  const [error, setError] = useState("");
  const [done, setDone] = useState("");

  async function processFile(file: File) {
    setError("");
    setDone("");
    if (file.size > MAX_BYTES) {
      setError(`"${file.name}" is larger than 15 MB. Send a smaller copy or a photo.`);
      return;
    }
    setBusy(true);
    try {
      const contentBase64 = await fileToBase64(file);
      const res = await apiRequest<PdfIntakeResult>("/intake/pdf-extract-save", {
        token,
        method: "POST",
        body: {
          fileName: file.name.slice(0, 160),
          mimeType: inferMimeType(file),
          contentBase64,
          targetHint,
          ...(locationId ? { locationId } : {}),
        },
      });
      setDone(res.summaryMessage);
      onCompleted?.(res);
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div>
      <div
        className={`upload-zone${dragging ? " dragging" : ""}`}
        onDragOver={(e) => {
          e.preventDefault();
          setDragging(true);
        }}
        onDragLeave={() => setDragging(false)}
        onDrop={(e) => {
          e.preventDefault();
          setDragging(false);
          const f = e.dataTransfer.files?.[0];
          if (f) void processFile(f);
        }}
      >
        <div className="row" style={{ gap: "0.85rem", flexWrap: "nowrap" }}>
          <div className="upload-icon">
            <Upload />
          </div>
          <div>
            <div className="upload-title">{title}</div>
            <div className="upload-sub">{subtitle}</div>
          </div>
        </div>
        <button type="button" className="btn btn-primary" disabled={busy} onClick={() => inputRef.current?.click()}>
          <Upload />
          {busy ? "Reading the file..." : buttonLabel}
        </button>
        <input
          ref={inputRef}
          type="file"
          accept={UPLOAD_ACCEPT}
          disabled={busy}
          style={{ display: "none" }}
          onChange={(e) => {
            const f = e.target.files?.[0];
            e.target.value = "";
            if (f) void processFile(f);
          }}
        />
      </div>
      {error && (
        <div role="alert" className="alert-banner error">
          {error}
        </div>
      )}
      {done && (
        <div role="status" className="alert-banner ok">
          <CheckCircle2 />
          <span>{done}</span>
        </div>
      )}
    </div>
  );
}
