import { Controller, Get, Inject, Post } from "@nestjs/common";
import { ApiBearerAuth, ApiTags } from "@nestjs/swagger";
import { createAiProviderFromEnv } from "@businessos/integrations";
import { PlatformAdminOnly, PublicRoute } from "../common/decorators.js";
import { PrismaService } from "../prisma/prisma.service.js";

@ApiTags("Health & Founder Admin Operations")
@Controller()
export class AdminController {
  private readonly aiAdapter = createAiProviderFromEnv();

  constructor(@Inject(PrismaService) private readonly prisma: PrismaService) {}

  @PublicRoute()
  @Get("health")
  async health() {
    await this.prisma.$queryRaw`SELECT 1`;
    return {
      status: "ok",
      service: "businessos-api",
      timestampUtc: new Date().toISOString(),
    };
  }

  @ApiBearerAuth()
  @PlatformAdminOnly()
  @Get("admin/jobs")
  async listProcessingJobs() {
    return this.prisma.processingJob.findMany({
      orderBy: { createdAt: "desc" },
      take: 50,
    });
  }

  @ApiBearerAuth()
  @PlatformAdminOnly()
  @Get("admin/audit-events")
  async listAuditEvents() {
    return this.prisma.auditEvent.findMany({
      orderBy: { createdAt: "desc" },
      take: 100,
    });
  }

  @ApiBearerAuth()
  @PlatformAdminOnly()
  @Get("admin/ai-metrics")
  async getAiMetrics() {
    const [jobsByStatus, pendingReviews, correctionCount, usageRows] = await Promise.all([
      this.prisma.processingJob.groupBy({
        by: ["status"],
        _count: { _all: true },
      }),
      this.prisma.reviewTask.findMany({
        where: { status: "pending_review" },
        select: { id: true, createdAt: true },
        orderBy: { createdAt: "asc" },
      }),
      this.prisma.reviewCorrection.count(),
      this.prisma.modelUsage.findMany({
        orderBy: { createdAt: "desc" },
        take: 200,
      }),
    ]);

    const queueDepth: Record<string, number> = {};
    for (const row of jobsByStatus) {
      queueDepth[row.status] = row._count._all;
    }

    const oldestPendingAgeSec =
      pendingReviews.length > 0
        ? Math.max(0, Math.round((Date.now() - pendingReviews[0]!.createdAt.getTime()) / 1000))
        : 0;

    let totalInputTokens = 0;
    let totalOutputTokens = 0;
    let totalLatencyMs = 0;
    let mockCalls = 0;
    let liveCalls = 0;

    for (const u of usageRows) {
      totalInputTokens += u.inputTokens;
      totalOutputTokens += u.outputTokens;
      totalLatencyMs += u.latencyMs;
      if (u.isMock) mockCalls += 1;
      else liveCalls += 1;
    }

    return {
      provider: {
        activeName: this.aiAdapter.providerName,
        isMock: this.aiAdapter.isMock,
      },
      queueDepth,
      failedOrDeadLetterCount: (queueDepth.failed ?? 0) + (queueDepth.dead_letter ?? 0),
      pendingReviewCount: pendingReviews.length,
      oldestPendingReviewAgeSec: oldestPendingAgeSec,
      reviewCorrectionCount: correctionCount,
      modelUsageSummary: {
        totalCalls: usageRows.length,
        mockCalls,
        liveCalls,
        totalInputTokens,
        totalOutputTokens,
        avgLatencyMs: usageRows.length > 0 ? Math.round(totalLatencyMs / usageRows.length) : 0,
      },
    };
  }

  @ApiBearerAuth()
  @PlatformAdminOnly()
  @Post("admin/evaluations/run")
  async runEvaluations() {
    const samples = await this.prisma.evaluationSample.findMany({
      orderBy: { createdAt: "asc" },
    });

    const results: Array<{
      sampleId: string;
      name: string;
      documentType: string;
      matchedFields: number;
      totalExpectedFields: number;
      accuracy: number;
      extracted: Record<string, unknown>;
      warnings: string[];
    }> = [];

    let totalMatched = 0;
    let totalExpected = 0;

    for (const sample of samples) {
      const expected = (sample.expectedFields ?? {}) as Record<string, unknown>;
      const schemaKeys = Object.keys(expected);
      const fieldSpec: Record<string, string> = {};
      for (const k of schemaKeys) {
        fieldSpec[k] = typeof expected[k] === "number" ? "decimal" : "string";
      }

      const extraction = await this.aiAdapter.extract(
        {
          organizationId: sample.organizationId ?? "platform",
          documentVersionId: `eval-${sample.id}`,
          mimeType: "text/plain",
          fileName: `${sample.name}.txt`,
          textContent: sample.inputText,
        },
        fieldSpec,
        { schemaVersion: 1, modelTier: "fast" },
      );

      let matched = 0;
      for (const key of schemaKeys) {
        const expVal = expected[key];
        const gotVal = extraction.extracted[key];
        if (typeof expVal === "number" && typeof gotVal === "number") {
          if (Math.abs(expVal - gotVal) < 0.0001) matched += 1;
        } else if (String(expVal ?? "").trim().toLowerCase() === String(gotVal ?? "").trim().toLowerCase()) {
          matched += 1;
        }
      }

      totalMatched += matched;
      totalExpected += schemaKeys.length;

      results.push({
        sampleId: sample.id,
        name: sample.name,
        documentType: sample.documentType,
        matchedFields: matched,
        totalExpectedFields: schemaKeys.length,
        accuracy: schemaKeys.length > 0 ? Number((matched / schemaKeys.length).toFixed(4)) : 1,
        extracted: extraction.extracted,
        warnings: extraction.warnings,
      });
    }

    return {
      providerName: this.aiAdapter.providerName,
      isMock: this.aiAdapter.isMock,
      sampleCount: samples.length,
      overallAccuracy: totalExpected > 0 ? Number((totalMatched / totalExpected).toFixed(4)) : 1,
      results,
    };
  }
}
