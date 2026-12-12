import { Controller, Get, Inject } from "@nestjs/common";
import { ApiBearerAuth, ApiTags } from "@nestjs/swagger";
import { PlatformAdminOnly, PublicRoute } from "../common/decorators.js";
import { PrismaService } from "../prisma/prisma.service.js";

@ApiTags("Health & Founder Admin Operations")
@Controller()
export class AdminController {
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
}
