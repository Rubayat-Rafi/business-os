import { describe, expect, it } from "vitest";
import { MockAiProviderAdapter, MockEmailIngestionAdapter, MockPosAdapter } from "./index.js";

describe("Mock integration adapter contracts", () => {
  it("MockAiProviderAdapter returns null for unverified financial facts", async () => {
    const ai = new MockAiProviderAdapter();
    expect(ai.isMock).toBe(true);
    const extracted = await ai.extract(
      {
        organizationId: "org-1",
        documentVersionId: "ver-1",
        mimeType: "application/pdf",
        fileName: "fuel_bol.pdf",
        textContent: "2000 gallons",
      },
      { supplierAccount: "string", quotedUnitPrice: "decimal" },
    );
    expect(extracted.extracted.supplierAccount).toBeNull();
    expect(extracted.usage.isMock).toBe(true);
  });

  it("MockPosAdapter declares read-only capabilities and truthful mock status", async () => {
    const pos = new MockPosAdapter();
    const caps = pos.capabilities();
    expect(caps.isReadOnly).toBe(true);
    const health = await pos.health();
    expect(health.isMock).toBe(true);
    expect(health.status).toBe("mock_ready");
  });

  it("MockEmailIngestionAdapter reports mock_ready health", async () => {
    const email = new MockEmailIngestionAdapter();
    const health = await email.health("conn-1");
    expect(health.isMock).toBe(true);
    expect(health.status).toBe("mock_ready");
  });
});
