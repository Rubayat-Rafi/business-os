import { PrismaClient, type Prisma } from "@prisma/client";
import { createAiProviderFromEnv, MockEmailIngestionAdapter, MockPosAdapter } from "@businessos/integrations";

export class WorkerEngine {
  private readonly aiAdapter = createAiProviderFromEnv();
  private readonly emailAdapter = new MockEmailIngestionAdapter();
  private readonly posAdapter = new MockPosAdapter();

  constructor(private readonly prisma: PrismaClient) {}

  async processNextBatch(limit = 10): Promise<{ processed: number; failed: number }> {
    const jobs = await this.prisma.processingJob.findMany({
      where: {
        status: "queued",
        jobType: { notIn: ["packet_intake", "ocr_scan_queue"] },
        scheduledAt: { lte: new Date() },
      },
      orderBy: { scheduledAt: "asc" },
      take: limit,
    });

    let processed = 0;
    let failed = 0;

    for (const job of jobs) {
      try {
        const claim = await this.prisma.processingJob.updateMany({
          where: { id: job.id, status: "queued" },
          data: { status: "extracting", startedAt: new Date(), attemptCount: job.attemptCount + 1 },
        });

        if (claim.count === 0) continue;

        const payload = (job.payload ?? {}) as {
          documentVersionId?: string;
          fileName?: string;
          mimeType?: string;
          textContent?: string;
        };

        const docVersionId = payload.documentVersionId ?? job.documentVersionId;
        const textContent = payload.textContent ?? payload.fileName ?? "";

        const classification = await this.aiAdapter.classify(
          {
            organizationId: job.organizationId,
            documentVersionId: docVersionId ?? "unknown",
            mimeType: payload.mimeType ?? "application/pdf",
            fileName: payload.fileName ?? "unknown.pdf",
            textContent,
          },
          1,
        );

        const extraction = await this.aiAdapter.extract(
          {
            organizationId: job.organizationId,
            documentVersionId: docVersionId ?? "unknown",
            mimeType: payload.mimeType ?? "application/pdf",
            fileName: payload.fileName ?? "unknown.pdf",
            textContent,
          },
          { supplierAccount: "string", deliveryReference: "string", deliveryDate: "date", quantityGallons: "decimal", quotedUnitPrice: "decimal" },
          { schemaVersion: 1, modelTier: "fast" },
        );

        await this.prisma.$transaction(async (tx) => {
          await tx.modelUsage.create({
            data: {
              organizationId: job.organizationId,
              providerName: extraction.usage.provider,
              modelName: extraction.usage.model,
              operation: "extract",
              inputTokens: extraction.usage.inputTokens,
              outputTokens: extraction.usage.outputTokens,
              latencyMs: extraction.usage.latencyMs,
              isMock: extraction.usage.isMock,
            },
          });

          if (docVersionId) {
            const run = await tx.extractionRun.create({
              data: {
                organizationId: job.organizationId,
                documentVersionId: docVersionId,
                schemaVersion: extraction.schemaVersion,
                providerName: extraction.usage.provider,
                modelName: extraction.usage.model,
                isMock: extraction.usage.isMock,
                documentType: classification.documentType,
                extractedPayload: extraction.extracted as Prisma.InputJsonValue,
                evidence: extraction.evidence as unknown as Prisma.InputJsonValue,
                warnings: [...classification.warnings, ...extraction.warnings] as Prisma.InputJsonValue,
              },
            });

            await tx.reviewTask.create({
              data: {
                organizationId: job.organizationId,
                documentVersionId: docVersionId,
                extractionRunId: run.id,
                targetModuleKey: classification.documentType === "fuel_delivery" ? "fuel_delivery" : "document",
                status: "pending_review",
                proposedData: extraction.extracted as Prisma.InputJsonValue,
              },
            });
          }

          await tx.processingJob.update({
            where: { id: job.id },
            data: {
              status: "needs_review",
              completedAt: new Date(),
              result: {
                classification,
                extraction,
                note: "Routed to human Review Center (no autonomous financial posting)",
              } as unknown as Prisma.InputJsonValue,
            },
          });
        });

        processed++;
      } catch (err) {
        failed++;
        const nextStatus = job.attemptCount + 1 >= job.maxAttempts ? "dead_letter" : "failed";
        await this.prisma.processingJob.updateMany({
          where: { id: job.id, status: "extracting" },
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
