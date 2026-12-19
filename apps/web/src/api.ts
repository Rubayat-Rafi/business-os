const API_BASE = "/api/v1";

let unauthorizedHandler: ((message: string) => void) | null = null;

export function setUnauthorizedHandler(fn: ((message: string) => void) | null): void {
  unauthorizedHandler = fn;
}

export class ApiError extends Error {
  status: number;
  code: string | null;
  constructor(message: string, status: number, code: string | null) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

function friendlyMessage(status: number, code: string | null, raw: string): string {
  if (status === 401) return "Your sign-in has ended. Please sign in again.";
  if (status === 403) return raw && !/forbidden/i.test(raw) ? raw : "Your account does not have access to this.";
  if (status === 413) return "This file is too large to upload. The limit is 15 MB.";
  if (status >= 500) return "Something went wrong on the server. Please try again.";
  if (!raw) return code ? code.replace(/_/g, " ").toLowerCase() : "The request did not go through.";
  return raw;
}

export async function apiRequest<T>(
  path: string,
  options: {
    token?: string;
    method?: string;
    body?: unknown;
    organizationId?: string | null;
  } = {},
): Promise<T> {
  const headers: Record<string, string> = {};
  if (options.token) {
    headers["Authorization"] = `Bearer ${options.token}`;
  }
  if (options.organizationId) {
    headers["X-Organization-Id"] = options.organizationId;
  }
  if (options.body !== undefined) {
    headers["Content-Type"] = "application/json";
  }

  let res: Response;
  try {
    res = await fetch(`${API_BASE}${path}`, {
      method: options.method ?? "GET",
      headers,
      body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
    });
  } catch {
    throw new ApiError("Cannot reach the server. Check the connection and try again.", 0, null);
  }

  if (!res.ok) {
    let raw = "";
    let code: string | null = null;
    try {
      const errJson = (await res.json()) as { message?: string | string[]; code?: string };
      code = errJson.code ?? null;
      raw = Array.isArray(errJson.message) ? errJson.message.join(" ") : (errJson.message ?? "");
    } catch {
      raw = "";
    }
    const message = friendlyMessage(res.status, code, raw);
    if (res.status === 401 && options.token) {
      unauthorizedHandler?.(message);
    }
    throw new ApiError(message, res.status, code);
  }

  const contentType = res.headers.get("content-type") ?? "";
  if (contentType.includes("application/json")) {
    return (await res.json()) as T;
  }
  return (await res.text()) as unknown as T;
}

export async function apiDownload(path: string, token: string, fallbackFileName: string): Promise<void> {
  let res: Response;
  try {
    res = await fetch(`${API_BASE}${path}`, {
      headers: token ? { Authorization: `Bearer ${token}` } : {},
    });
  } catch {
    throw new ApiError("Cannot reach the server. Check the connection and try again.", 0, null);
  }

  if (!res.ok) {
    let raw = "";
    let code: string | null = null;
    try {
      const errJson = (await res.json()) as { message?: string | string[]; code?: string };
      code = errJson.code ?? null;
      raw = Array.isArray(errJson.message) ? errJson.message.join(" ") : (errJson.message ?? "");
    } catch {
      raw = "";
    }
    const message = friendlyMessage(res.status, code, raw);
    if (res.status === 401 && token) {
      unauthorizedHandler?.(message);
    }
    throw new ApiError(message, res.status, code);
  }

  const blob = await res.blob();
  const disposition = res.headers.get("content-disposition") ?? "";
  const match = /filename="?([^";]+)"?/i.exec(disposition);
  const fileName = match?.[1]?.trim() || fallbackFileName;
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = fileName;
  a.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/** Turns any thrown value into a sentence for the screen. */
export function errorText(err: unknown): string {
  if (err instanceof Error) return err.message;
  return String(err);
}
