import {
  BadRequestException,
  Body,
  ConflictException,
  Controller,
  ForbiddenException,
  Get,
  Inject,
  NotFoundException,
  Param,
  Patch,
  Post,
  Query,
} from "@nestjs/common";
import { ApiBearerAuth, ApiTags } from "@nestjs/swagger";
import {
  buildReminderSchedule,
  DEFAULT_BILL_OFFSETS_DAYS,
  DEFAULT_RENEWAL_OFFSETS_DAYS,
} from "@businessos/business-rules";
import { ERROR_CODES, PERMISSIONS } from "@businessos/shared";
import type { Prisma } from "@prisma/client";
import { z } from "zod";
import { AuditService } from "../common/audit.service.js";
import type { AuthenticatedPrincipal } from "../common/auth.types.js";
import { CurrentPrincipal, RequirePermissions, RequireTenantScope } from "../common/decorators.js";
import { PrismaService } from "../prisma/prisma.service.js";

const createObligationSchema = z.object({
  documentId: z.string().uuid(),
  locationId: z.string().uuid().nullable().optional(),
  obligationType: z
    .enum(["license_renewal", "utility_bill", "insurance", "permit", "lease", "tax_filing", "other"])
    .default("other"),
  title: z.string().min(2).max(200),
  periodLabel: z.string().max(40).optional(),
  dueDate: z.string().datetime().nullable().optional(),
  expiryDate: z.string().datetime().nullable().optional(),
  amount: z.string().regex(/^\d+(?:\.\d{1,4})?$/).nullable().optional(),
  currency: z.string().length(3).default("USD"),
  reminderOffsetsDays: z.array(z.number().int().min(0).max(365)).optional(),
  notes: z.string().max(1000).optional(),
  verifyNow: z.boolean().default(false),
});

const resolveObligationSchema = z.object({
  resolutionStatus: z.enum(["paid", "renewed", "waived", "canceled"]),
  proofDocumentId: z.string().uuid().optional(),
  note: z.string().max(500).optional(),
});

const snoozeObligationSchema = z.object({
  snoozedUntil: z.string().datetime(),
  note: z.string().max(500).optional(),
});

@ApiTags("Document Vault & Obligations")
@ApiBearerAuth()
@RequireTenantScope()
@Controller("obligations")
export class ObligationsController {
  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(AuditService) private readonly audit: AuditService,
  ) {}

  @RequirePermissions(PERMISSIONS.DOCUMENT_READ)
  @Get()
  async listObligations(
    @CurrentPrincipal() principal: AuthenticatedPrincipal,
    @Query("locationId") locationId?: string,
    @Query("status") status?: string,
    @Query("search") search?: string,
  ) {
    const orgId = principal.organizationId!;
    if (locationId && principal.allowedLocationIds !== "ALL" && !principal.allowedLocationIds.includes(locationId)) {
      throw new ForbiddenException({
        code: ERROR_CODES.FORBIDDEN_LOCATION_SCOPE,
        message: "Location access denied",
      });
    }

    const where: Prisma.ObligationWhereInput = {
      organizationId: orgId,
      ...(locationId ? { locationId } : {}),
      ...(principal.allowedLocationIds !== "ALL" && !locationId
        ? { OR: [{ locationId: { in: principal.allowedLocationIds } }, { locationId: null }] }
        : {}),
      ...(status ? { status: status as Prisma.EnumDocumentStatusFilter } : {}),
      ...(search ? { title: { contains: search, mode: "insensitive" } } : {}),
    };

    return this.prisma.obligation.findMany({
      where,
      include: {
        document: { select: { id: true, title: true, documentType: true, referenceNumber: true } },
        location: { select: { id: true, code: true, name: true } },
        reminders: { orderBy: { scheduledForUtc: "asc" } },
        events: { orderBy: { createdAt: "desc" }, take: 20 },
      },
      orderBy: [{ dueDate: "asc" }, { expiryDate: "asc" }, { createdAt: "desc" }],
    });
  }

  @RequirePermissions(PERMISSIONS.DOCUMENT_WRITE)
  @Post()
  async createObligation(@CurrentPrincipal() principal: AuthenticatedPrincipal, @Body() body: unknown) {
    const parsed = createObligationSchema.safeParse(body);
    if (!parsed.success) {
      throw new BadRequestException(parsed.error.flatten());
    }
    const orgId = principal.organizationId!;

    const doc = await this.prisma.document.findFirst({
      where: { id: parsed.data.documentId, organizationId: orgId },
    });
    if (!doc) {
      throw new NotFoundException({ code: ERROR_CODES.RESOURCE_NOT_FOUND, message: "Document not found in organization" });
    }

    if (parsed.data.locationId) {
      const loc = await this.prisma.location.findFirst({
        where: { id: parsed.data.locationId, organizationId: orgId },
      });
      if (!loc) {
        throw new ForbiddenException({ code: ERROR_CODES.FORBIDDEN_LOCATION_SCOPE, message: "Invalid location" });
      }
      if (principal.allowedLocationIds !== "ALL" && !principal.allowedLocationIds.includes(loc.id)) {
        throw new ForbiddenException({ code: ERROR_CODES.FORBIDDEN_LOCATION_SCOPE, message: "Location denied" });
      }
    }

    const dueDate = parsed.data.dueDate ? new Date(parsed.data.dueDate) : null;
    const expiryDate = parsed.data.expiryDate ? new Date(parsed.data.expiryDate) : null;
    const hasTargetDate = Boolean(dueDate || expiryDate);

    // Spec Section 11: missing date enters review ('draft') rather than inventing a deadline
    const initialStatus = parsed.data.verifyNow && hasTargetDate ? this.computeActiveStatus(dueDate ?? expiryDate!) : "draft";
    const defaultOffsets =
      parsed.data.obligationType === "utility_bill"
        ? [...DEFAULT_BILL_OFFSETS_DAYS]
        : [...DEFAULT_RENEWAL_OFFSETS_DAYS];
    const offsets = parsed.data.reminderOffsetsDays ?? defaultOffsets;

    const created = await this.prisma.$transaction(async (tx) => {
      const obligation = await tx.obligation.create({
        data: {
          organizationId: orgId,
          documentId: doc.id,
          locationId: parsed.data.locationId ?? null,
          obligationType: parsed.data.obligationType,
          title: parsed.data.title,
          periodLabel: parsed.data.periodLabel ?? null,
          dueDate,
          expiryDate,
          amount: parsed.data.amount ?? null,
          currency: parsed.data.currency,
          status: initialStatus,
          assignedUserId: principal.userId,
          reminderOffsetsDays: offsets as unknown as Prisma.InputJsonValue,
          notes: parsed.data.notes ?? null,
        },
      });

      await tx.obligationEvent.create({
        data: {
          organizationId: orgId,
          obligationId: obligation.id,
          eventType: initialStatus === "draft" ? "created_needs_review" : "created_verified",
          note: hasTargetDate ? "Created with target date" : "Missing date — routed to draft review",
          actorUserId: principal.userId,
        },
      });

      if (initialStatus !== "draft") {
        await this.scheduleRemindersInTx(tx, orgId, obligation.id, dueDate ?? expiryDate, offsets);
      }

      return obligation;
    });

    await this.audit.record({
      organizationId: orgId,
      actorUserId: principal.userId,
      action: "obligation.created",
      targetType: "obligation",
      targetId: created.id,
      correlationId: principal.correlationId,
      metadata: { status: created.status },
    });

    return this.prisma.obligation.findUnique({
      where: { id: created.id },
      include: { reminders: true, events: true },
    });
  }

  @RequirePermissions(PERMISSIONS.DOCUMENT_WRITE)
  @Post(":id/verify")
  async verifyObligation(@CurrentPrincipal() principal: AuthenticatedPrincipal, @Param("id") id: string) {
    const orgId = principal.organizationId!;
    const ob = await this.prisma.obligation.findFirst({ where: { id, organizationId: orgId } });
    if (!ob) {
      throw new NotFoundException({ code: ERROR_CODES.RESOURCE_NOT_FOUND, message: "Obligation not found" });
    }
    const targetDate = ob.dueDate ?? ob.expiryDate;
    if (!targetDate) {
      throw new BadRequestException("Cannot verify obligation without dueDate or expiryDate");
    }

    const nextStatus = this.computeActiveStatus(targetDate);
    const offsets = Array.isArray(ob.reminderOffsetsDays)
      ? (ob.reminderOffsetsDays as number[])
      : [...DEFAULT_RENEWAL_OFFSETS_DAYS];

    await this.prisma.$transaction(async (tx) => {
      await tx.obligation.update({
        where: { id: ob.id },
        data: { status: nextStatus },
      });
      await tx.obligationEvent.create({
        data: {
          organizationId: orgId,
          obligationId: ob.id,
          eventType: "verified",
          actorUserId: principal.userId,
        },
      });
      await this.scheduleRemindersInTx(tx, orgId, ob.id, targetDate, offsets);
    });

    return this.prisma.obligation.findUnique({
      where: { id: ob.id },
      include: { reminders: true, events: true },
    });
  }

  @RequirePermissions(PERMISSIONS.DOCUMENT_WRITE)
  @Post(":id/resolve")
  async resolveObligation(
    @CurrentPrincipal() principal: AuthenticatedPrincipal,
    @Param("id") id: string,
    @Body() body: unknown,
  ) {
    const parsed = resolveObligationSchema.safeParse(body);
    if (!parsed.success) {
      throw new BadRequestException(parsed.error.flatten());
    }
    const orgId = principal.organizationId!;
    const ob = await this.prisma.obligation.findFirst({ where: { id, organizationId: orgId } });
    if (!ob) {
      throw new NotFoundException({ code: ERROR_CODES.RESOURCE_NOT_FOUND, message: "Obligation not found" });
    }

    await this.prisma.$transaction(async (tx) => {
      await tx.obligation.update({
        where: { id: ob.id },
        data: {
          status: parsed.data.resolutionStatus,
          proofDocumentId: parsed.data.proofDocumentId ?? ob.proofDocumentId,
        },
      });
      await tx.reminder.updateMany({
        where: { obligationId: ob.id, organizationId: orgId, status: "scheduled" },
        data: { status: "canceled", canceledReason: `Obligation resolved as ${parsed.data.resolutionStatus}` },
      });
      await tx.obligationEvent.create({
        data: {
          organizationId: orgId,
          obligationId: ob.id,
          eventType: parsed.data.resolutionStatus,
          note: parsed.data.note ?? null,
          proofDocumentId: parsed.data.proofDocumentId ?? null,
          actorUserId: principal.userId,
        },
      });
    });

    return this.prisma.obligation.findUnique({
      where: { id: ob.id },
      include: { reminders: true, events: true },
    });
  }

  @RequirePermissions(PERMISSIONS.DOCUMENT_WRITE)
  @Post(":id/snooze")
  async snoozeObligation(
    @CurrentPrincipal() principal: AuthenticatedPrincipal,
    @Param("id") id: string,
    @Body() body: unknown,
  ) {
    const parsed = snoozeObligationSchema.safeParse(body);
    if (!parsed.success) {
      throw new BadRequestException(parsed.error.flatten());
    }
    const orgId = principal.organizationId!;
    const ob = await this.prisma.obligation.findFirst({ where: { id, organizationId: orgId } });
    if (!ob) {
      throw new NotFoundException({ code: ERROR_CODES.RESOURCE_NOT_FOUND, message: "Obligation not found" });
    }

    await this.prisma.$transaction(async (tx) => {
      await tx.obligation.update({
        where: { id: ob.id },
        data: { snoozedUntil: new Date(parsed.data.snoozedUntil) },
      });
      await tx.reminder.updateMany({
        where: {
          obligationId: ob.id,
          organizationId: orgId,
          status: "scheduled",
          scheduledForUtc: { lte: new Date(parsed.data.snoozedUntil) },
        },
        data: { status: "snoozed" },
      });
      await tx.obligationEvent.create({
        data: {
          organizationId: orgId,
          obligationId: ob.id,
          eventType: "snoozed",
          note: parsed.data.note ?? null,
          actorUserId: principal.userId,
        },
      });
    });

    return this.prisma.obligation.findUnique({
      where: { id: ob.id },
      include: { reminders: true, events: true },
    });
  }

  @RequirePermissions(PERMISSIONS.DOCUMENT_WRITE)
  @Patch(":id")
  async updateObligation(
    @CurrentPrincipal() principal: AuthenticatedPrincipal,
    @Param("id") id: string,
    @Body() body: unknown,
  ) {
    const schema = z.object({
      title: z.string().min(2).max(200).optional(),
      obligationType: z.enum(["license_renewal", "utility_bill", "insurance", "permit", "lease", "tax_filing", "other"]).optional(),
      locationId: z.string().uuid().nullable().optional(),
      assignedUserId: z.string().uuid().nullable().optional(),
      periodLabel: z.string().max(40).nullable().optional(),
      dueDate: z.string().datetime().nullable().optional(),
      expiryDate: z.string().datetime().nullable().optional(),
      amount: z.string().regex(/^\d+(?:\.\d{1,4})?$/).nullable().optional(),
      notes: z.string().max(1000).nullable().optional(),
      expectedUpdatedAt: z.string().datetime().optional(),
      reason: z.string().max(300).optional(),
    });
    const parsed = schema.safeParse(body);
    if (!parsed.success) throw new BadRequestException(parsed.error.flatten());

    const orgId = principal.organizationId!;
    const ob = await this.prisma.obligation.findFirst({ where: { id, organizationId: orgId } });
    if (!ob) throw new NotFoundException({ code: ERROR_CODES.RESOURCE_NOT_FOUND, message: "Obligation not found" });
    if (ob.locationId && principal.allowedLocationIds !== "ALL" && !principal.allowedLocationIds.includes(ob.locationId)) {
      throw new ForbiddenException({ code: ERROR_CODES.FORBIDDEN_LOCATION_SCOPE, message: "Location denied" });
    }
    if (parsed.data.expectedUpdatedAt && new Date(parsed.data.expectedUpdatedAt).getTime() !== ob.updatedAt.getTime()) {
      throw new ConflictException({
        code: ERROR_CODES.CONFLICT_VERSION_MISMATCH,
        message: "This record was updated by someone else. Refresh before saving.",
      });
    }

    const nextDue = parsed.data.dueDate !== undefined ? (parsed.data.dueDate ? new Date(parsed.data.dueDate) : null) : ob.dueDate;
    const nextExpiry = parsed.data.expiryDate !== undefined ? (parsed.data.expiryDate ? new Date(parsed.data.expiryDate) : null) : ob.expiryDate;
    const targetDate = nextDue ?? nextExpiry;
    const nextStatus =
      targetDate && ["draft", "upcoming", "due", "overdue"].includes(ob.status)
        ? this.computeActiveStatus(targetDate)
        : ob.status;
    const offsets = Array.isArray(ob.reminderOffsetsDays)
      ? (ob.reminderOffsetsDays as number[])
      : [...DEFAULT_BILL_OFFSETS_DAYS];

    await this.prisma.$transaction(async (tx) => {
      await tx.obligation.update({
        where: { id: ob.id },
        data: {
          ...(parsed.data.title !== undefined ? { title: parsed.data.title } : {}),
          ...(parsed.data.obligationType !== undefined ? { obligationType: parsed.data.obligationType } : {}),
          ...(parsed.data.locationId !== undefined ? { locationId: parsed.data.locationId } : {}),
          ...(parsed.data.assignedUserId !== undefined ? { assignedUserId: parsed.data.assignedUserId } : {}),
          ...(parsed.data.periodLabel !== undefined ? { periodLabel: parsed.data.periodLabel } : {}),
          dueDate: nextDue,
          expiryDate: nextExpiry,
          ...(parsed.data.amount !== undefined ? { amount: parsed.data.amount } : {}),
          ...(parsed.data.notes !== undefined ? { notes: parsed.data.notes } : {}),
          status: nextStatus,
        },
      });

      // If due/expiry changed while open, cancel old scheduled reminders & rebuild without duplicates
      if ((parsed.data.dueDate !== undefined || parsed.data.expiryDate !== undefined) && ["draft", "upcoming", "due", "overdue"].includes(nextStatus)) {
        await tx.reminder.updateMany({
          where: { obligationId: ob.id, organizationId: orgId, status: "scheduled" },
          data: { status: "canceled", canceledReason: "Deadline updated" },
        });
        if (targetDate) {
          const specs = buildReminderSchedule({ obligationId: ob.id, targetDateUtc: targetDate, offsetsDays: offsets });
          for (const s of specs) {
            await tx.reminder.upsert({
              where: { organizationId_dedupeKey: { organizationId: orgId, dedupeKey: s.dedupeKey } },
              update: { scheduledForUtc: s.scheduledForUtc, status: "scheduled", canceledReason: null },
              create: {
                organizationId: orgId,
                obligationId: ob.id,
                offsetDays: s.offsetDays,
                scheduledForUtc: s.scheduledForUtc,
                channel: s.channel,
                dedupeKey: s.dedupeKey,
              },
            });
          }
        }
      }

      await tx.obligationEvent.create({
        data: {
          organizationId: orgId,
          obligationId: ob.id,
          eventType: "corrected",
          note: parsed.data.reason ?? "Updated details",
          actorUserId: principal.userId,
        },
      });
    });

    await this.audit.record({
      organizationId: orgId,
      actorUserId: principal.userId,
      action: "obligation.updated",
      targetType: "obligation",
      targetId: ob.id,
      correlationId: principal.correlationId,
      metadata: { reason: parsed.data.reason ?? null },
    });

    return this.prisma.obligation.findUnique({
      where: { id: ob.id },
      include: { document: true, location: true, reminders: true, events: { orderBy: { createdAt: "desc" } } },
    });
  }

  @RequirePermissions(PERMISSIONS.DOCUMENT_WRITE)
  @Post(":id/renew")
  async renewObligation(
    @CurrentPrincipal() principal: AuthenticatedPrincipal,
    @Param("id") id: string,
    @Body() body: unknown,
  ) {
    const schema = z.object({
      nextPeriodLabel: z.string().max(40).optional(),
      nextDueDate: z.string().datetime().nullable().optional(),
      nextExpiryDate: z.string().datetime().nullable().optional(),
      nextDocumentId: z.string().uuid().optional(),
      proofDocumentId: z.string().uuid().optional(),
      amount: z.string().regex(/^\d+(?:\.\d{1,4})?$/).nullable().optional(),
      note: z.string().max(500).optional(),
    });
    const parsed = schema.safeParse(body);
    if (!parsed.success) throw new BadRequestException(parsed.error.flatten());

    const orgId = principal.organizationId!;
    const ob = await this.prisma.obligation.findFirst({ where: { id, organizationId: orgId } });
    if (!ob) throw new NotFoundException({ code: ERROR_CODES.RESOURCE_NOT_FOUND, message: "Obligation not found" });

    const nextDue = parsed.data.nextDueDate ? new Date(parsed.data.nextDueDate) : null;
    const nextExpiry = parsed.data.nextExpiryDate ? new Date(parsed.data.nextExpiryDate) : null;
    const targetDate = nextDue ?? nextExpiry;
    const offsets = Array.isArray(ob.reminderOffsetsDays)
      ? (ob.reminderOffsetsDays as number[])
      : [...DEFAULT_RENEWAL_OFFSETS_DAYS];

    const renewed = await this.prisma.$transaction(async (tx) => {
      await tx.obligation.update({
        where: { id: ob.id },
        data: {
          status: "renewed",
          proofDocumentId: parsed.data.proofDocumentId ?? ob.proofDocumentId,
        },
      });
      await tx.reminder.updateMany({
        where: { obligationId: ob.id, organizationId: orgId, status: "scheduled" },
        data: { status: "canceled", canceledReason: "Renewed into next period" },
      });
      await tx.obligationEvent.create({
        data: {
          organizationId: orgId,
          obligationId: ob.id,
          eventType: "renewed",
          note: parsed.data.note ?? "Renewed for next period",
          proofDocumentId: parsed.data.proofDocumentId ?? null,
          actorUserId: principal.userId,
        },
      });

      const nextStatus = targetDate ? this.computeActiveStatus(targetDate) : "draft";
      const nextPeriod = await tx.obligation.create({
        data: {
          organizationId: orgId,
          documentId: parsed.data.nextDocumentId ?? ob.documentId,
          locationId: ob.locationId,
          obligationType: ob.obligationType,
          title: ob.title,
          periodLabel: parsed.data.nextPeriodLabel ?? null,
          dueDate: nextDue,
          expiryDate: nextExpiry,
          amount: parsed.data.amount ?? ob.amount,
          currency: ob.currency,
          status: nextStatus,
          assignedUserId: ob.assignedUserId,
          reminderOffsetsDays: offsets,
        },
      });
      if (targetDate) {
        await this.scheduleRemindersInTx(tx, orgId, nextPeriod.id, targetDate, offsets);
      }
      return nextPeriod;
    });

    return { previousObligationId: ob.id, nextObligation: renewed };
  }

  private computeActiveStatus(targetDate: Date): "upcoming" | "due" | "overdue" {
    const now = Date.now();
    const diffDays = (targetDate.getTime() - now) / 86_400_000;
    if (diffDays < 0) return "overdue";
    if (diffDays <= 7) return "due";
    return "upcoming";
  }

  private async scheduleRemindersInTx(
    tx: Prisma.TransactionClient,
    organizationId: string,
    obligationId: string,
    targetDate: Date | null,
    offsetsDays: number[],
  ): Promise<void> {
    const specs = buildReminderSchedule({ obligationId, targetDateUtc: targetDate, offsetsDays });
    for (const s of specs) {
      await tx.reminder.upsert({
        where: { organizationId_dedupeKey: { organizationId, dedupeKey: s.dedupeKey } },
        update: { scheduledForUtc: s.scheduledForUtc },
        create: {
          organizationId,
          obligationId,
          offsetDays: s.offsetDays,
          scheduledForUtc: s.scheduledForUtc,
          channel: s.channel,
          dedupeKey: s.dedupeKey,
        },
      });
    }
  }
}
