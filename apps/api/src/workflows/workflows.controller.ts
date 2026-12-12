import {
  BadRequestException,
  Body,
  Controller,
  Get,
  Inject,
  NotFoundException,
  Param,
  Post,
} from "@nestjs/common";
import { ApiBearerAuth, ApiTags } from "@nestjs/swagger";
import { ERROR_CODES, PERMISSIONS } from "@businessos/shared";
import type { Prisma } from "@prisma/client";
import { z } from "zod";
import { AuditService } from "../common/audit.service.js";
import type { AuthenticatedPrincipal } from "../common/auth.types.js";
import { CurrentPrincipal, PlatformAdminOnly, RequirePermissions, RequireTenantScope } from "../common/decorators.js";
import { PrismaService } from "../prisma/prisma.service.js";

const ALLOWED_TRIGGERS = [
  "obligation.due_soon",
  "document.needs_review",
  "fuel.discrepancy_verified",
  "inventory.low_stock",
] as const;

const ALLOWED_ACTIONS = [
  "create_action_task",
  "flag_attention",
  "schedule_reminder",
] as const;

const createWorkflowSchema = z.object({
  organizationId: z.string().uuid().nullable().optional(),
  name: z.string().min(3).max(160),
  triggerType: z.enum(ALLOWED_TRIGGERS),
  conditionSpec: z
    .object({
      daysAhead: z.number().int().min(1).max(365).optional(),
      minAmountUsd: z.number().min(0).optional(),
    })
    .default({}),
  actionSpec: z.object({
    actionType: z.enum(ALLOWED_ACTIONS),
    severity: z.enum(["high", "medium", "low"]).default("high"),
    titlePrefix: z.string().min(2).max(80).default("Workflow Alert"),
  }),
  status: z.enum(["draft", "published"]).default("published"),
});

const evaluateWorkflowSchema = z.object({
  idempotencyKey: z.string().min(3).max(160),
  triggerEvent: z.string().min(2).max(120).optional(),
  recursionDepth: z.number().int().min(0).max(10).default(0),
});

@ApiTags("Metadata-Driven Workflow Rules Engine")
@ApiBearerAuth()
@Controller("workflows")
export class WorkflowsController {
  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(AuditService) private readonly audit: AuditService,
  ) {}

  @RequireTenantScope()
  @RequirePermissions(PERMISSIONS.ORG_READ)
  @Get()
  async listWorkflows(@CurrentPrincipal() principal: AuthenticatedPrincipal) {
    const orgId = principal.organizationId!;
    const [definitions, recentLogs] = await Promise.all([
      this.prisma.workflowDefinition.findMany({
        where: {
          OR: [{ organizationId: orgId }, { organizationId: null }],
        },
        orderBy: { createdAt: "desc" },
      }),
      this.prisma.ruleExecutionLog.findMany({
        where: { organizationId: orgId },
        orderBy: { executedAt: "desc" },
        take: 30,
      }),
    ]);

    return {
      definitions,
      recentLogs,
      allowedTriggers: ALLOWED_TRIGGERS,
      allowedActions: ALLOWED_ACTIONS,
    };
  }

  /**
   * Binding v1.1 Founder Decision #1:
   * Only platform_admin (founder) can author or modify workflow definitions.
   */
  @PlatformAdminOnly()
  @Post()
  async createWorkflow(@CurrentPrincipal() principal: AuthenticatedPrincipal, @Body() body: unknown) {
    const parsed = createWorkflowSchema.safeParse(body);
    if (!parsed.success) {
      throw new BadRequestException(parsed.error.flatten());
    }

    const wf = await this.prisma.workflowDefinition.create({
      data: {
        organizationId: parsed.data.organizationId ?? null,
        name: parsed.data.name,
        triggerType: parsed.data.triggerType,
        conditionSpec: parsed.data.conditionSpec as Prisma.InputJsonValue,
        actionSpec: parsed.data.actionSpec as Prisma.InputJsonValue,
        status: parsed.data.status,
        version: 1,
        createdByUserId: principal.userId,
      },
    });

    await this.audit.record({
      organizationId: wf.organizationId,
      actorUserId: principal.userId,
      action: "workflow.created",
      targetType: "workflow_definition",
      targetId: wf.id,
      correlationId: principal.correlationId,
      metadata: { triggerType: wf.triggerType, actionSpec: wf.actionSpec },
    });

    return wf;
  }

  @RequireTenantScope()
  @RequirePermissions(PERMISSIONS.ORG_READ)
  @Post(":id/evaluate")
  async evaluateWorkflow(
    @CurrentPrincipal() principal: AuthenticatedPrincipal,
    @Param("id") id: string,
    @Body() body: unknown,
  ) {
    const parsed = evaluateWorkflowSchema.safeParse(body);
    if (!parsed.success) {
      throw new BadRequestException(parsed.error.flatten());
    }
    const orgId = principal.organizationId!;

    const wf = await this.prisma.workflowDefinition.findFirst({
      where: {
        id,
        OR: [{ organizationId: orgId }, { organizationId: null }],
      },
    });
    if (!wf) {
      throw new NotFoundException({ code: ERROR_CODES.RESOURCE_NOT_FOUND, message: "Workflow definition not found" });
    }

    const scopedIdempotencyKey = `${wf.id}:${parsed.data.idempotencyKey}`;

    // Loop prevention guard
    if (parsed.data.recursionDepth >= 3) {
      const blockedLog = await this.prisma.ruleExecutionLog.upsert({
        where: {
          organizationId_idempotencyKey: {
            organizationId: orgId,
            idempotencyKey: scopedIdempotencyKey,
          },
        },
        update: {},
        create: {
          organizationId: orgId,
          workflowId: wf.id,
          triggerEvent: parsed.data.triggerEvent ?? wf.triggerType,
          idempotencyKey: scopedIdempotencyKey,
          status: "loop_blocked",
          actionResult: { reason: "Recursion depth exceeded safety limit (3)" },
        },
      });
      return { executed: false, deduplicated: false, log: blockedLog };
    }

    // Idempotency guarantee per (organizationId, workflowId, idempotencyKey)
    const existingLog = await this.prisma.ruleExecutionLog.findUnique({
      where: {
        organizationId_idempotencyKey: {
          organizationId: orgId,
          idempotencyKey: scopedIdempotencyKey,
        },
      },
    });
    if (existingLog) {
      return { executed: false, deduplicated: true, log: existingLog };
    }

    const cond = (wf.conditionSpec ?? {}) as { daysAhead?: number; minAmountUsd?: number };
    const actionSpec = (wf.actionSpec ?? {}) as {
      actionType?: string;
      severity?: "high" | "medium" | "low";
      titlePrefix?: string;
    };

    if (!ALLOWED_ACTIONS.includes((actionSpec.actionType ?? "") as (typeof ALLOWED_ACTIONS)[number])) {
      throw new BadRequestException("Workflow actionType is not allowlisted");
    }

    let matchedTargetId: string | null = null;
    let matchedSummary = "No matching records";

    if (wf.triggerType === "obligation.due_soon") {
      const daysAhead = cond.daysAhead ?? 30;
      const horizon = new Date(Date.now() + daysAhead * 86400_000);
      const ob = await this.prisma.obligation.findFirst({
        where: {
          organizationId: orgId,
          status: { in: ["draft", "upcoming", "due", "overdue"] },
          OR: [{ dueDate: { lte: horizon } }, { expiryDate: { lte: horizon } }],
        },
        orderBy: { dueDate: "asc" },
      });
      if (ob) {
        matchedTargetId = ob.id;
        matchedSummary = `Obligation "${ob.title}" requires action`;
      }
    } else if (wf.triggerType === "document.needs_review") {
      const task = await this.prisma.reviewTask.findFirst({
        where: { organizationId: orgId, status: "pending_review" },
        orderBy: { createdAt: "asc" },
      });
      if (task) {
        matchedTargetId = task.id;
        matchedSummary = `ReviewTask ${task.id} pending verification`;
      }
    } else if (wf.triggerType === "fuel.discrepancy_verified") {
      const minUsd = cond.minAmountUsd ?? 0;
      const recon = await this.prisma.fuelReconciliation.findFirst({
        where: {
          organizationId: orgId,
          status: { in: ["discrepancy_verified", "disputed"] },
        },
        orderBy: { createdAt: "desc" },
      });
      if (recon && Number(recon.verifiedDiscrepancyAmount.toString()) >= minUsd) {
        matchedTargetId = recon.id;
        matchedSummary = `Verified discrepancy $${recon.verifiedDiscrepancyAmount.toString()}`;
      }
    } else if (wf.triggerType === "inventory.low_stock") {
      const rule = await this.prisma.reorderRule.findFirst({
        where: { organizationId: orgId },
      });
      if (rule) {
        matchedTargetId = rule.productId;
        matchedSummary = `Low-stock threshold check triggered for product ${rule.productId}`;
      }
    }

    const result = await this.prisma.$transaction(async (tx) => {
      let createdTaskId: string | null = null;
      if (matchedTargetId && (actionSpec.actionType === "create_action_task" || actionSpec.actionType === "flag_attention")) {
        const taskItem = await tx.taskItem.create({
          data: {
            organizationId: orgId,
            moduleKey: wf.triggerType.split(".")[0] ?? "workflow",
            targetType: wf.triggerType,
            targetId: matchedTargetId,
            title: `${actionSpec.titlePrefix ?? "Workflow Alert"}: ${matchedSummary}`.slice(0, 180),
            severity: actionSpec.severity ?? "high",
            status: "open",
          },
        });
        createdTaskId = taskItem.id;
      }

      const log = await tx.ruleExecutionLog.create({
        data: {
          organizationId: orgId,
          workflowId: wf.id,
          triggerEvent: parsed.data.triggerEvent ?? wf.triggerType,
          idempotencyKey: scopedIdempotencyKey,
          status: matchedTargetId ? "executed" : "no_match",
          actionResult: {
            actionType: actionSpec.actionType,
            matchedTargetId,
            createdTaskId,
            summary: matchedSummary,
          } as Prisma.InputJsonValue,
        },
      });

      return { createdTaskId, log };
    });

    return {
      executed: Boolean(matchedTargetId),
      deduplicated: false,
      ...result,
    };
  }
}
