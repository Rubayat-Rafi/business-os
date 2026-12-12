import { Inject, Injectable, OnModuleDestroy } from "@nestjs/common";
import type { Prisma } from "@prisma/client";
import { Queue } from "bullmq";
import { PrismaService } from "../prisma/prisma.service.js";

@Injectable()
export class QueueService implements OnModuleDestroy {
  private bullQueue: Queue | null = null;

  constructor(@Inject(PrismaService) private readonly prisma: PrismaService) {
    const redisUrl = process.env.REDIS_URL;
    if (redisUrl && process.env.QUEUE_DRIVER === "bullmq") {
      this.bullQueue = new Queue("businessos-ingestion", {
        connection: { url: redisUrl },
      });
    }
  }

  async enqueueDocumentProcessing(params: {
    organizationId: string;
    documentVersionId: string;
    jobType: string;
    idempotencyKey: string;
    payload: Record<string, unknown>;
  }): Promise<{ jobId: string; deduplicated: boolean }> {
    const existing = await this.prisma.processingJob.findUnique({
      where: {
        organizationId_idempotencyKey: {
          organizationId: params.organizationId,
          idempotencyKey: params.idempotencyKey,
        },
      },
    });
    if (existing) {
      return { jobId: existing.id, deduplicated: true };
    }

    const job = await this.prisma.processingJob.create({
      data: {
        organizationId: params.organizationId,
        documentVersionId: params.documentVersionId,
        jobType: params.jobType,
        status: "queued",
        idempotencyKey: params.idempotencyKey,
        payload: params.payload as Prisma.InputJsonValue,
      },
    });

    if (this.bullQueue) {
      await this.bullQueue.add(
        params.jobType,
        { jobId: job.id, organizationId: params.organizationId },
        { jobId: job.id, attempts: 3, backoff: { type: "exponential", delay: 2000 } },
      );
    }

    return { jobId: job.id, deduplicated: false };
  }

  async onModuleDestroy(): Promise<void> {
    if (this.bullQueue) {
      await this.bullQueue.close();
    }
  }
}
