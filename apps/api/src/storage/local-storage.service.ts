import { Injectable } from "@nestjs/common";
import crypto from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import type { ObjectStorageAdapter, SignedDownloadClaims, StoredObjectResult } from "./storage.interface.js";

@Injectable()
export class LocalPrivateStorageService implements ObjectStorageAdapter {
  private readonly rootDir: string;

  constructor() {
    const configured = process.env.LOCAL_STORAGE_ROOT ?? ".data/private-storage";
    this.rootDir = path.resolve(configured);
  }

  private getSigningSecret(): string {
    const secret = process.env.STORAGE_SIGNING_SECRET;
    if (!secret || secret.length < 16) {
      if (process.env.NODE_ENV === "production") {
        throw new Error("STORAGE_SIGNING_SECRET must be configured in production");
      }
      return "dev-storage-signing-secret-change-me";
    }
    return secret;
  }

  private resolveSafePath(storageKey: string): string {
    if (!storageKey || storageKey.includes("\0") || storageKey.includes("..")) {
      throw new Error("Invalid storageKey: path traversal rejected");
    }
    const resolved = path.resolve(this.rootDir, storageKey);
    const rootWithSep = this.rootDir.endsWith(path.sep) ? this.rootDir : `${this.rootDir}${path.sep}`;
    if (!resolved.startsWith(rootWithSep)) {
      throw new Error("Resolved storage path escapes private root");
    }
    return resolved;
  }

  async putObject(params: {
    organizationId: string;
    documentId: string;
    versionNumber: number;
    fileName: string;
    bytes: Buffer;
  }): Promise<StoredObjectResult> {
    const sanitizedName = params.fileName.replace(/[^a-zA-Z0-9._-]/g, "_").slice(0, 80) || "file.bin";
    const storageKey = `${params.organizationId}/${params.documentId}/v${params.versionNumber}-${sanitizedName}`;
    const targetPath = this.resolveSafePath(storageKey);

    await fs.mkdir(path.dirname(targetPath), { recursive: true });
    await fs.writeFile(targetPath, params.bytes);

    const sha256Hash = crypto.createHash("sha256").update(params.bytes).digest("hex");
    return {
      storageKey,
      sizeBytes: params.bytes.byteLength,
      sha256Hash,
    };
  }

  async getObject(storageKey: string): Promise<Buffer> {
    const targetPath = this.resolveSafePath(storageKey);
    return fs.readFile(targetPath);
  }

  createSignedDownloadToken(claims: Omit<SignedDownloadClaims, "exp">, ttlSeconds = 120): string {
    const exp = Math.floor(Date.now() / 1000) + ttlSeconds;
    const payload: SignedDownloadClaims = { ...claims, exp };
    const encoded = Buffer.from(JSON.stringify(payload), "utf8").toString("base64url");
    const sig = crypto.createHmac("sha256", this.getSigningSecret()).update(encoded).digest("base64url");
    return `${encoded}.${sig}`;
  }

  verifySignedDownloadToken(token: string): SignedDownloadClaims | null {
    const dot = token.indexOf(".");
    if (dot <= 0) return null;
    const encoded = token.slice(0, dot);
    const sig = token.slice(dot + 1);
    const expected = crypto.createHmac("sha256", this.getSigningSecret()).update(encoded).digest("base64url");
    const sigBuf = Buffer.from(sig);
    const expBuf = Buffer.from(expected);
    if (sigBuf.length !== expBuf.length || !crypto.timingSafeEqual(sigBuf, expBuf)) {
      return null;
    }
    try {
      const claims = JSON.parse(Buffer.from(encoded, "base64url").toString("utf8")) as SignedDownloadClaims;
      if (claims.exp < Math.floor(Date.now() / 1000)) return null;
      return claims;
    } catch {
      return null;
    }
  }
}
