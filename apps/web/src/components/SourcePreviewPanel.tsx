import { useEffect, useState } from "react";
import { apiRequest } from "../api.ts";

interface DownloadUrlInfo {
  downloadUrl: string;
  inlinePreviewUrl: string;
  mimeType: string;
  fileName: string;
  expiresInSeconds: number;
}

export function SourcePreviewPanel({
  token,
  documentId,
  compact = false,
  page = 1,
}: {
  token: string;
  documentId: string | null | undefined;
  compact?: boolean;
  page?: number;
}) {
  const [info, setInfo] = useState<DownloadUrlInfo | null>(null);
  const [textPreview, setTextPreview] = useState<string | null>(null);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    if (!documentId) {
      setInfo(null);
      setTextPreview(null);
      return;
    }
    let cancelled = false;
    setLoading(true);
    setError("");
    setTextPreview(null);

    apiRequest<DownloadUrlInfo>(`/documents/${documentId}/download-url`, { token })
      .then(async (res) => {
        if (cancelled) return;
        setInfo(res);
        if (res.mimeType.startsWith("text/") || res.mimeType === "application/json") {
          const raw = await fetch(res.inlinePreviewUrl);
          if (!cancelled && raw.ok) {
            setTextPreview(await raw.text());
          }
        }
      })
      .catch((err) => {
        if (!cancelled) setError(err instanceof Error ? err.message : "Could not load source preview");
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [token, documentId]);

  if (!documentId) {
    return (
      <div className="inline-edit-box" style={{ marginTop: 0 }}>
        <p style={{ margin: 0, fontSize: "0.84rem", color: "var(--muted)" }}>
          No file is attached.
        </p>
      </div>
    );
  }

  if (loading) {
    return (
      <div className="inline-edit-box" style={{ marginTop: 0 }}>
        <p style={{ margin: 0, fontSize: "0.84rem", color: "var(--muted)" }}>Loading the file...</p>
      </div>
    );
  }

  if (error || !info) {
    return (
      <div className="alert-banner error" style={{ marginBottom: 0 }}>
        {error || "The file is not stored on this server. Sample records have no file."}
      </div>
    );
  }

  const height = compact ? 280 : 620;

  return (
    <div style={{ display: "grid", gap: "0.55rem" }}>
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: "0.5rem" }}>
        <div style={{ fontSize: "0.82rem" }}>
          <span className="muted">The file as uploaded</span>
        </div>
        <a href={info.downloadUrl} target="_blank" rel="noreferrer" className="btn btn-sm" style={{ textDecoration: "none" }}>
          Open file
        </a>
      </div>

      {info.mimeType === "application/pdf" ? (
        <iframe
          title={`Preview ${info.fileName}`}
          src={info.inlinePreviewUrl + "#page=" + page}
          style={{ width: "100%", height, border: "1px solid var(--border)", borderRadius: 10, background: "#ffffff" }}
        />
      ) : info.mimeType.startsWith("image/") ? (
        <img
          src={info.inlinePreviewUrl}
          alt={info.fileName}
          style={{ maxWidth: "100%", maxHeight: height, objectFit: "contain", border: "1px solid var(--border)", borderRadius: 10 }}
        />
      ) : (
        <pre
          style={{
            margin: 0,
            padding: "0.75rem",
            maxHeight: height,
            overflow: "auto",
            background: "var(--surface-sunken)",
            fontFamily: "var(--font-mono)",
            border: "1px solid var(--border)",
            borderRadius: 10,
            fontSize: "0.8rem",
            whiteSpace: "pre-wrap",
          }}
        >
          {textPreview ?? "Preview loaded."}
        </pre>
      )}
    </div>
  );
}
