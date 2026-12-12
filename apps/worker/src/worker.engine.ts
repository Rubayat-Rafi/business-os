import { PrismaClient, type Prisma } from "@prisma/client";
import { MockAiProviderAdapter, MockEmailIngestionAdapter, MockPosAdapter } from "@businessos/integrations";

export class WorkerEngine {
  private readonly aiAdapter = new MockAiProviderAdapter();
  private readonly emailAdapter = new MockEmailIngestionAdapter();
  private readonly posAdapter = new MockPosAdapter();

  constructor(private readonly prisma: PrismaClient) {}

  async processNextBatch(limit = 10): Promise<{ processed: number; failed: number }> {
    const jobs = await this.prisma.processingJob.findMany({
      where: {
        status: "queued",
        scheduledAt: { lte: new Date() },
      },
      orderBy: { scheduledAt: "asc" },
      take: limit,
    });

    let processed = 0;
    let failed = 0;

    for (const job of jobs) {
      try {
        await this.prisma.processingJob.update({
          where: { id: job.id },
          data: { status: "extracting", startedAt: new Date(), attemptCount: job.attemptCount + 1 },
        });

        const payload = (job.payload ?? {}) as {
          documentVersionId?: string;
          fileName?: string;
          mimeType?: string;
        };

        const classification = await this.aiAdapter.classify(
          {
            organizationId: job.organizationId,
            documentVersionId: payload.documentVersionId ?? job.documentVersionId ?? "unknown",
            mimeType: payload.mimeType ?? "application/pdf",
            fileName: payload.fileName ?? "unknown.pdf",
            textContent: payload.fileName ?? "",
          },
          1,
        );

        const extraction = await this.aiAdapter.extract(
          {
            organizationId: job.organizationId,
            documentVersionId: payload.documentVersionId ?? job.documentVersionId ?? "unknown",
            mimeType: payload.mimeType ?? "application/pdf",
            fileName: payload.fileName ?? "unknown.pdf",
            textContent: "",
          },
          { supplierAccount: "string", deliveryReference: "string", deliveryDate: "date" },
          { schemaVersion: 1, modelTier: "fast" },
        );

        await this.prisma.processingJob.update({
          where: { id: job.id },
          data: {
            status: "needs_review",
            completedAt: new Date(),
            result: {
              classification,
              extraction,
              note: "Routed to human review per Step 1 safety policy (no autonomous posting)",
            } as unknown as Prisma.InputJsonValue,
          },
        });
        processed++;
      } catch (err) {
        failed++;
        const nextStatus = job.attemptCount + 1 >= job.maxAttempts ? "dead_letter" : "failed";
        await this.prisma.processingJob.update({
          where: { id: job.id },
          data: {
            status: nextStatus,
            lastError: err instanceof Error ? err.message : String(err),
          },
        });
      }
    }

    return { processed, failed };
  }

  async checkIntegrationStubs(): Promise<{ emailMock: boolean; posMock: boolean }> {
    const emailHealth = await this.emailAdapter.health("startup-check");
    const posHealth = await this.posAdapter.health();
    return { emailMock: emailHealth.isMock, posMock: posHealth.isMock };
  }
}
