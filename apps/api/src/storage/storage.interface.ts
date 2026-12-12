export interface StoredObjectResult {
  storageKey: string;
  sizeBytes: number;
  sha256Hash: string;
}

export interface SignedDownloadClaims {
  organizationId: string;
  documentId: string;
  versionId: string;
  storageKey: string;
  userId: string;
  exp: number;
}

export interface ObjectStorageAdapter {
  putObject(params: {
    organizationId: string;
    documentId: string;
    versionNumber: number;
    fileName: string;
    bytes: Buffer;
  }): Promise<StoredObjectResult>;
  getObject(storageKey: string): Promise<Buffer>;
  createSignedDownloadToken(claims: Omit<SignedDownloadClaims, "exp">, ttlSeconds?: number): string;
  verifySignedDownloadToken(token: string): SignedDownloadClaims | null;
}
