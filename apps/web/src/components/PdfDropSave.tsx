import { useEffect, useRef, useState } from "react";
import { Camera, CheckCircle2, Upload } from "lucide-react";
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
    bmp: "image/bmp",
    gif: "image/gif",
    tiff: "image/tiff",
    txt: "text/plain",
    csv: "text/csv",
    json: "application/json",
  };
  if (file.type) return file.type;
  return byExt[ext] ?? "application/octet-stream";
}

export const UPLOAD_ACCEPT = ".pdf,.png,.jpg,.jpeg,.webp,.heic,.heif,.tif,.tiff,.bmp,.gif,.txt,.csv,.json,image/*,application/pdf";

export function OpenAIUploadOption({ token, checked, onChange, busy }: {
  token: string; checked: boolean; onChange: (value: boolean) => void; busy: boolean;
}) {
  const [configured, setConfigured] = useState<boolean | null>(null);
  useEffect(() => {
    let active = true;
    apiRequest<{ openAIConfigured: boolean }>("/intake/reader", { token })
      .then(info => { if (active) setConfigured(info.openAIConfigured); })
      .catch(() => { if (active) setConfigured(false); });
    return () => { active = false; };
  }, [token]);
  return (
    <label>
      <span className="row" style={{ gap: "0.45rem", flexWrap: "nowrap" }}>
        <input type="checkbox" checked={checked} disabled={!configured || busy} onChange={e => onChange(e.target.checked)} />
        <span>Read with OpenAI</span>
      </span>
      <span className="hint">{configured === null ? "Checking availability…" : !configured
        ? "Local reading only. Configure OPENAI_API_KEY on the server to enable OpenAI."
        : "Sends selected PDFs and supported photos to OpenAI. API charges apply. Review each draft in Inbox."}</span>
    </label>
  );
}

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
  const cameraRef = useRef<HTMLInputElement | null>(null);
  const mountedRef = useRef(true);
  const [busy, setBusy] = useState("");
  const [starts, setStarts] = useState("");
  const [useOpenAI, setUseOpenAI] = useState(false);
  const [dragging, setDragging] = useState(false);
  const [errors, setErrors] = useState<string[]>([]);
  const [done, setDone] = useState<string[]>([]);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  async function uploadOne(file: File): Promise<PdfIntakeResult | null> {
    if (file.size > MAX_BYTES) throw new Error(`"${file.name}" is larger than 15 MB. Send a smaller copy or a photo.`);
    if (file.size === 0) throw new Error(`"${file.name}" is empty.`);
    const contentBase64 = await fileToBase64(file);
    const job = await apiRequest<{jobId:string}>("/intake/queue", {
      token,
      method: "POST",
      body: {
        fileName: (file.name || "photo.jpg").slice(0, 160),
        mimeType: inferMimeType(file),
        contentBase64,
        targetHint,
        pageStarts: starts.split(",").map(s=>Number(s.trim())).filter(n=>Number.isInteger(n)&&n>0),
        useOpenAI,
        ...(locationId ? { locationId } : {}),
      },
    });
    const MAX_POLLS = 200;
    for (let attempt = 0; attempt < MAX_POLLS; attempt += 1) {
      await new Promise((resolve) => setTimeout(resolve, 1500));
      if (!mountedRef.current) return null;
      const status = await apiRequest<{ status: string; error?: string; result?: PdfIntakeResult }>(`/intake/queue/${job.jobId}`, { token });
      if (!mountedRef.current) return null;
      setBusy(status.status === "queued" ? "File saved. Waiting to read..." : "File saved. Reading pages...");
      if (status.result) return status.result;
      if (status.status === "failed") throw new Error(status.error || "Reading failed. Original file retained.");
    }
    throw new Error("Reading is taking longer than expected. Check Document Inbox in a moment.");
  }

  /** Each file becomes its own item in Inbox. Files are sent one at a time so a phone on a slow line keeps up. */
  async function processFiles(list: FileList | File[]) {
    const files = Array.from(list);
    if (busy || files.length === 0) return;
    setErrors([]);
    setDone([]);
    const okMessages: string[] = [];
    const errMessages: string[] = [];
    for (let i = 0; i < files.length; i += 1) {
      if (!mountedRef.current) return;
      const file = files[i]!;
      setBusy(files.length > 1 ? `Reading ${i + 1} of ${files.length}...` : "Reading the file...");
      try {
        const res = await uploadOne(file);
        if (!res) return;
        okMessages.push(res.summaryMessage);
        onCompleted?.(res);
      } catch (err) {
        errMessages.push(files.length > 1 ? `${file.name}: ${errorText(err)}` : errorText(err));
      }
    }
    if (!mountedRef.current) return;
    setUseOpenAI(false);
    setBusy("");
    setDone(okMessages);
    setErrors(errMessages);
  }

  return (
    <div className="pdf-drop-wrap">
      <div className="form-grid top">
        <label>New document starts on pages<input value={starts} onChange={e=>setStarts(e.target.value)} placeholder="Optional, e.g. 1, 4, 7" /><span className="hint">Leave blank to suggest invoice boundaries automatically. Continuations stay together.</span></label>
        <OpenAIUploadOption token={token} checked={useOpenAI} onChange={setUseOpenAI} busy={Boolean(busy)} />
      </div>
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
          if (e.dataTransfer.files?.length) void processFiles(e.dataTransfer.files);
        }}
      >
        <div className="upload-zone-info">
          <div className="upload-icon">
            <Upload />
          </div>
          <div style={{ minWidth: 0 }}>
            <div className="upload-title">{title}</div>
            <div className="upload-sub">{subtitle}</div>
          </div>
        </div>
        <div className="upload-zone-actions">
          <button type="button" className="btn" disabled={Boolean(busy)} onClick={() => cameraRef.current?.click()}>
            <Camera />
            Take a photo
          </button>
          <button type="button" className="btn btn-primary" disabled={Boolean(busy)} onClick={() => inputRef.current?.click()}>
            <Upload />
            {busy || buttonLabel}
          </button>
        </div>
        <input
          ref={inputRef}
          type="file"
          multiple
          accept={UPLOAD_ACCEPT}
          disabled={Boolean(busy)}
          style={{ display: "none" }}
          onChange={(e) => {
            const files = e.target.files ? Array.from(e.target.files) : [];
            e.target.value = "";
            void processFiles(files);
          }}
        />
        <input
          ref={cameraRef}
          type="file"
          accept="image/*"
          capture="environment"
          disabled={Boolean(busy)}
          style={{ display: "none" }}
          onChange={(e) => {
            const files = e.target.files ? Array.from(e.target.files) : [];
            e.target.value = "";
            void processFiles(files);
          }}
        />
      </div>
      {errors.length > 0 && (
        <div role="alert" className="alert-banner error">
          <div>
            {errors.map((m, i) => (
              <div key={i}>{m}</div>
            ))}
          </div>
        </div>
      )}
      {done.length > 0 && (
        <div role="status" className="alert-banner ok">
          <CheckCircle2 />
          <div>
            {done.length > 1 && <div style={{ fontWeight: 600 }}>{done.length} files saved to Inbox.</div>}
            {done.map((m, i) => (
              <div key={i}>{m}</div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
