import type { IngestionSourceChannel } from "@businessos/shared";

export interface EmailAttachmentPayload {
  attachmentId: string;
  fileName: string;
  mimeType: string;
  sizeBytes: number;
  sha256Hash: string;
}

export interface NormalizedInboundEmail {
  externalMessageId: string;
  channel: IngestionSourceChannel;
  fromAddress: string;
  toAddress: string;
  subject: string;
  receivedAtUtc: string;
  sanitizedBodyText: string;
  attachments: EmailAttachmentPayload[];
  isMock: boolean;
}

export interface EmailConnectionHealth {
  providerKey: string;
  status: "mock_ready" | "connected" | "disconnected" | "degraded" | "error";
  lastSyncAt: string | null;
  cursor: string | null;
  isMock: boolean;
  message: string;
}

export interface EmailIngestionAdapter {
  readonly providerKey: string;
  readonly isMock: boolean;
  health(connectionId: string): Promise<EmailConnectionHealth>;
  pollMessages(connectionId: string, cursor: string | null): Promise<{
    messages: NormalizedInboundEmail[];
    nextCursor: string | null;
  }>;
}

export class MockEmailIngestionAdapter implements EmailIngestionAdapter {
  readonly providerKey = "mock-gmail-forward";
  readonly isMock = true;

  async health(connectionId: string): Promise<EmailConnectionHealth> {
    return {
      providerKey: this.providerKey,
      status: "mock_ready",
      lastSyncAt: null,
      cursor: `mock-cursor-${connectionId}`,
      isMock: true,
      message: "Mock email adapter ready (no live Gmail OAuth credentials configured)",
    };
  }

  async pollMessages(_connectionId: string, cursor: string | null): Promise<{
    messages: NormalizedInboundEmail[];
    nextCursor: string | null;
  }> {
    return {
      messages: [],
      nextCursor: cursor ?? "mock-cursor-0",
    };
  }
}
