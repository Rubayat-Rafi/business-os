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

  private isS3Driver(): boolean {
    return (process.env.STORAGE_DRIVER ?? "local") === "s3_compatible" || (process.env.STORAGE_DRIVER ?? "local") === "s3";
  }

  getStorageDriverMode(): "local" | "s3_compatible" {
    return this.isS3Driver() ? "s3_compatible" : "local";
  }

  private getS3Config() {
    const endpoint = process.env.S3_ENDPOINT;
    const bucket = process.env.S3_BUCKET;
    const region = process.env.S3_REGION ?? "us-east-1";
    const accessKey = process.env.S3_ACCESS_KEY_ID;
    const secretKey = process.env.S3_SECRET_ACCESS_KEY;
    if (!endpoint || !bucket || !accessKey || !secretKey) {
      throw new Error("STORAGE_DRIVER=s3_compatible requires S3_ENDPOINT, S3_BUCKET, S3_ACCESS_KEY_ID, and S3_SECRET_ACCESS_KEY");
    }
    return { endpoint: endpoint.replace(/\/$/, ""), bucket, region, accessKey, secretKey };
  }

  private signS3Request(method: "PUT" | "GET", storageKey: string, payloadHash: string) {
    const cfg = this.getS3Config();
    const url = new URL(`${cfg.endpoint}/${cfg.bucket}/${storageKey}`);
    const amzDate = new Date().toISOString().replace(/[:-]|\.\d{3}/g, "");
    const dateStamp = amzDate.slice(0, 8);
    const canonicalHeaders = `host:${url.host}\nx-amz-content-sha256:${payloadHash}\nx-amz-date:${amzDate}\n`;
    const signedHeaders = "host;x-amz-content-sha256;x-amz-date";
    const canonicalRequest = `${method}\n${url.pathname}\n\n${canonicalHeaders}\n${signedHeaders}\n${payloadHash}`;
    const scope = `${dateStamp}/${cfg.region}/s3/aws4_request`;
    const stringToSign = `AWS4-HMAC-SHA256\n${amzDate}\n${scope}\n${crypto.createHash("sha256").update(canonicalRequest).digest("hex")}`;
    const hmac = (key: Buffer | string, val: string) => crypto.createHmac("sha256", key).update(val).digest();
    const kSigning = hmac(hmac(hmac(hmac(`AWS4${cfg.secretKey}`, dateStamp), cfg.region), "s3"), "aws4_request");
    const signature = crypto.createHmac("sha256", kSigning).update(stringToSign).digest("hex");
    return {
      url: url.toString(),
      headers: {
        Host: url.host,
        "x-amz-content-sha256": payloadHash,
        "x-amz-date": amzDate,
        Authorization: `AWS4-HMAC-SHA256 Credential=${cfg.accessKey}/${scope}, SignedHeaders=${signedHeaders}, Signature=${signature}`,
      },
    };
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
    const sha256Hash = crypto.createHash("sha256").update(params.bytes).digest("hex");

    if (this.isS3Driver()) {
      const signed = this.signS3Request("PUT", storageKey, sha256Hash);
      const res = await fetch(signed.url, {
        method: "PUT",
        headers: signed.headers,
        body: new Uint8Array(params.bytes),
      });
      if (!res.ok) {
        throw new Error(`S3 putObject failed (${res.status})`);
      }
      return { storageKey, sizeBytes: params.bytes.byteLength, sha256Hash };
    }

    const targetPath = this.resolveSafePath(storageKey);
    await fs.mkdir(path.dirname(targetPath), { recursive: true });
    await fs.writeFile(targetPath, params.bytes);

    return {
      storageKey,
      sizeBytes: params.bytes.byteLength,
      sha256Hash,
    };
  }

  async getObject(storageKey: string): Promise<Buffer> {
    if (this.isS3Driver()) {
      this.resolveSafePath(storageKey);
      const emptyHash = crypto.createHash("sha256").update("").digest("hex");
      const signed = this.signS3Request("GET", storageKey, emptyHash);
      const res = await fetch(signed.url, { method: "GET", headers: signed.headers });
      if (!res.ok) {
        throw new Error(`S3 getObject failed (${res.status})`);
      }
      return Buffer.from(await res.arrayBuffer());
    }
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
