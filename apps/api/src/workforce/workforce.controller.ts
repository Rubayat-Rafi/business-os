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
  Res,
} from "@nestjs/common";
import { ApiBearerAuth, ApiTags } from "@nestjs/swagger";
import { aggregateWorkforceMinutes } from "@businessos/business-rules";
import { ERROR_CODES, PERMISSIONS } from "@businessos/shared";
import type { Prisma } from "@prisma/client";
import type { Response } from "express";
import { z } from "zod";
import { AuditService } from "../common/audit.service.js";
import type { AuthenticatedPrincipal } from "../common/auth.types.js";
import { CurrentPrincipal, RequirePermissions, RequireTenantScope } from "../common/decorators.js";
import { PrismaService } from "../prisma/prisma.service.js";

const createEmployeeSchema = z.object({
  employeeCode: z.string().min(2).max(40),
  fullName: z.string().min(2).max(120),
  userId: z.string().uuid().nullable().optional(),
  hourlyRate: z.string().regex(/^\d+(?:\.\d{1,4})?$/).nullable().optional(),
  locationIds: z.array(z.string().uuid()).min(1),
});

const attendanceEventSchema = z.object({
  employeeId: z.string().uuid().optional(),
  locationId: z.string().uuid(),
  eventType: z.enum(["clock_in", "clock_out", "break_start", "break_end"]),
  eventTimeUtc: z.string().datetime().optional(),
  deviceSource: z.string().max(60).default("web"),
  clientEventId: z.string().min(4).max(120),
});

const correctAttendanceSchema = z.object({
  employeeId: z.string().uuid(),
  locationId: z.string().uuid(),
  eventType: z.enum(["clock_in", "clock_out", "break_start", "break_end"]),
  eventTimeUtc: z.string().datetime(),
  correctedEventId: z.string().uuid().optional(),
  correctionReason: z.string().min(3).max(300),
  clientEventId: z.string().min(4).max(120),
});

const generateTimesheetSchema = z.object({
  employeeId: z.string().uuid(),
  locationId: z.string().uuid().nullable().optional(),
  periodStartUtc: z.string().datetime(),
  periodEndUtc: z.string().datetime(),
});

function sanitizeCsvCell(value: unknown): string {
  const raw = value === null || value === undefined ? "" : String(value);
  const safe = /^[=+\-@\t\r]/.test(raw) ? `'${raw}` : raw;
  return `"${safe.replace(/"/g, '""')}"`;
}

@ApiTags("Workforce Management")
@ApiBearerAuth()
@RequireTenantScope()
@Controller("workforce")
export class WorkforceController {
  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(AuditService) private readonly audit: AuditService,
  ) {}

  @RequirePermissions(PERMISSIONS.WORKFORCE_READ_SELF)
  @Get("shifts")
  async listShifts(@CurrentPrincipal() principal: AuthenticatedPrincipal) {
    return this.prisma.shift.findMany({
      where: {
        organizationId: principal.organizationId!,
        ...(principal.allowedLocationIds === "ALL" ? {} : { locationId: { in: principal.allowedLocationIds } }),
        ...(principal.role === "employee" ? { employee: { userId: principal.userId } } : {}),
      },
      include: { employee: { select: { fullName: true } }, location: { select: { name: true, code: true } } },
      orderBy: { scheduledStartUtc: "desc" }, take: 200,
    });
  }

  @RequirePermissions(PERMISSIONS.WORKFORCE_APPROVE)
  @Post("shifts")
  async createShift(@CurrentPrincipal() principal: AuthenticatedPrincipal, @Body() body: unknown) {
    const input = z.object({
      employeeId: z.string().uuid(), locationId: z.string().uuid(),
      scheduledStartUtc: z.string().datetime(), scheduledEndUtc: z.string().datetime(),
      notes: z.string().max(1000).optional(),
    }).safeParse(body);
    if (!input.success) throw new BadRequestException(input.error.flatten());
    const data = input.data;
    if (Date.parse(data.scheduledEndUtc) <= Date.parse(data.scheduledStartUtc)) throw new BadRequestException("Shift end must follow its start");
    if (principal.allowedLocationIds !== "ALL" && !principal.allowedLocationIds.includes(data.locationId)) throw new ForbiddenException("Location denied");
    const orgId = principal.organizationId!;
    const shift = await this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM "Employee" WHERE id=${data.employeeId}::uuid AND "organizationId"=${orgId}::uuid FOR UPDATE`;
      const assignment = await tx.employeeLocationAssignment.findFirst({ where: { organizationId: orgId, employeeId: data.employeeId, locationId: data.locationId } });
      if (!assignment) throw new BadRequestException("Employee must be assigned to this store");
      const overlap = await tx.shift.findFirst({ where: {
        organizationId: orgId, employeeId: data.employeeId,
        scheduledStartUtc: { lt: new Date(data.scheduledEndUtc) }, scheduledEndUtc: { gt: new Date(data.scheduledStartUtc) },
      } });
      if (overlap) throw new ConflictException("This employee already has a shift during that time");
      return tx.shift.create({ data: { ...data, organizationId: orgId } });
    });
    await this.audit.record({ organizationId: orgId, actorUserId: principal.userId, action: "shift.created", targetType: "shift", targetId: shift.id, correlationId: principal.correlationId });
    return shift;
  }

  @RequirePermissions(PERMISSIONS.WORKFORCE_APPROVE)
  @Patch("shifts/:id")
  async updateShift(
    @CurrentPrincipal() principal: AuthenticatedPrincipal,
    @Param("id") id: string,
    @Body() body: unknown,
  ) {
    const schema = z.object({
      locationId: z.string().uuid().optional(),
      scheduledStartUtc: z.string().datetime().optional(),
      scheduledEndUtc: z.string().datetime().optional(),
      notes: z.string().max(1000).nullable().optional(),
      reason: z.string().max(300).optional(),
    });
    const parsed = schema.safeParse(body);
    if (!parsed.success) throw new BadRequestException(parsed.error.flatten());
    const orgId = principal.organizationId!;

    const existing = await this.prisma.shift.findFirst({ where: { id, organizationId: orgId } });
    if (!existing) throw new NotFoundException({ code: ERROR_CODES.RESOURCE_NOT_FOUND, message: "Shift not found" });

    const nextLoc = parsed.data.locationId ?? existing.locationId;
    const nextStart = parsed.data.scheduledStartUtc ? new Date(parsed.data.scheduledStartUtc) : existing.scheduledStartUtc;
    const nextEnd = parsed.data.scheduledEndUtc ? new Date(parsed.data.scheduledEndUtc) : existing.scheduledEndUtc;
    if (nextEnd.getTime() <= nextStart.getTime()) {
      throw new BadRequestException("Shift end must follow its start");
    }
    if (principal.allowedLocationIds !== "ALL" && !principal.allowedLocationIds.includes(nextLoc)) {
      throw new ForbiddenException({ code: ERROR_CODES.FORBIDDEN_LOCATION_SCOPE, message: "Location denied" });
    }

    const updated = await this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM "Employee" WHERE id=${existing.employeeId}::uuid AND "organizationId"=${orgId}::uuid FOR UPDATE`;
      const assignment = await tx.employeeLocationAssignment.findFirst({
        where: { organizationId: orgId, employeeId: existing.employeeId, locationId: nextLoc },
      });
      if (!assignment) throw new BadRequestException("Employee must be assigned to the target store");

      const overlap = await tx.shift.findFirst({
        where: {
          organizationId: orgId,
          employeeId: existing.employeeId,
          id: { not: existing.id },
          scheduledStartUtc: { lt: nextEnd },
          scheduledEndUtc: { gt: nextStart },
        },
      });
      if (overlap) throw new ConflictException("This employee already has an overlapping shift");

      return tx.shift.update({
        where: { id: existing.id },
        data: {
          locationId: nextLoc,
          scheduledStartUtc: nextStart,
          scheduledEndUtc: nextEnd,
          ...(parsed.data.notes !== undefined ? { notes: parsed.data.notes } : {}),
        },
        include: { employee: { select: { fullName: true } }, location: { select: { name: true, code: true } } },
      });
    });

    await this.audit.record({
      organizationId: orgId,
      actorUserId: principal.userId,
      action: "shift.updated",
      targetType: "shift",
      targetId: updated.id,
      correlationId: principal.correlationId,
      metadata: { reason: parsed.data.reason ?? null },
    });
    return updated;
  }

  @RequirePermissions(PERMISSIONS.WORKFORCE_APPROVE)
  @Post("shifts/:id/cancel")
  async cancelShift(
    @CurrentPrincipal() principal: AuthenticatedPrincipal,
    @Param("id") id: string,
    @Body() body: unknown,
  ) {
    const schema = z.object({ reason: z.string().max(300).optional() });
    const parsed = schema.safeParse(body ?? {});
    if (!parsed.success) throw new BadRequestException(parsed.error.flatten());
    const orgId = principal.organizationId!;

    const existing = await this.prisma.shift.findFirst({ where: { id, organizationId: orgId } });
    if (!existing) throw new NotFoundException({ code: ERROR_CODES.RESOURCE_NOT_FOUND, message: "Shift not found" });
    if (principal.allowedLocationIds !== "ALL" && !principal.allowedLocationIds.includes(existing.locationId)) {
      throw new ForbiddenException({ code: ERROR_CODES.FORBIDDEN_LOCATION_SCOPE, message: "Location denied" });
    }

    await this.prisma.shift.delete({ where: { id: existing.id } });
    await this.audit.record({
      organizationId: orgId,
      actorUserId: principal.userId,
      action: "shift.canceled",
      targetType: "shift",
      targetId: existing.id,
      correlationId: principal.correlationId,
      metadata: { employeeId: existing.employeeId, reason: parsed.data.reason ?? "Canceled by manager" },
    });
    return { canceled: true, shiftId: existing.id };
  }

  @RequirePermissions(PERMISSIONS.WORKFORCE_READ_SELF)
  @Get("employees")
  async listEmployees(@CurrentPrincipal() principal: AuthenticatedPrincipal) {
    const orgId = principal.organizationId!;
    if (principal.role === "employee") {
      return this.prisma.employee.findMany({
        where: { organizationId: orgId, userId: principal.userId },
        include: { assignments: { include: { location: { select: { id: true, code: true, name: true } } } } },
      });
    }

    const where: Prisma.EmployeeWhereInput =
      principal.allowedLocationIds === "ALL"
        ? { organizationId: orgId }
        : {
            organizationId: orgId,
            assignments: { some: { locationId: { in: principal.allowedLocationIds } } },
          };

    return this.prisma.employee.findMany({
      where,
      include: { assignments: { include: { location: { select: { id: true, code: true, name: true } } } } },
      orderBy: { fullName: "asc" },
    });
  }

  @RequirePermissions(PERMISSIONS.WORKFORCE_APPROVE)
  @Post("employees")
  async createEmployee(@CurrentPrincipal() principal: AuthenticatedPrincipal, @Body() body: unknown) {
    const parsed = createEmployeeSchema.safeParse(body);
    if (!parsed.success) throw new BadRequestException(parsed.error.flatten());
    const orgId = principal.organizationId!;

    const locs = await this.prisma.location.findMany({
      where: { organizationId: orgId, id: { in: parsed.data.locationIds } },
    });
    if (locs.length !== parsed.data.locationIds.length) {
      throw new ForbiddenException({ code: ERROR_CODES.FORBIDDEN_LOCATION_SCOPE, message: "Invalid locationIds" });
    }

    return this.prisma.$transaction(async (tx) => {
      const emp = await tx.employee.create({
        data: {
          organizationId: orgId,
          employeeCode: parsed.data.employeeCode,
          fullName: parsed.data.fullName,
          userId: parsed.data.userId ?? null,
          hourlyRate: parsed.data.hourlyRate ?? null,
        },
      });
      for (let i = 0; i < parsed.data.locationIds.length; i++) {
        await tx.employeeLocationAssignment.create({
          data: {
            organizationId: orgId,
            employeeId: emp.id,
            locationId: parsed.data.locationIds[i]!,
            isPrimary: i === 0,
          },
        });
      }
      return tx.employee.findUnique({ where: { id: emp.id }, include: { assignments: true } });
    });
  }

  @RequirePermissions(PERMISSIONS.WORKFORCE_APPROVE)
  @Patch("employees/:id")
  async updateEmployee(
    @CurrentPrincipal() principal: AuthenticatedPrincipal,
    @Param("id") id: string,
    @Body() body: unknown,
  ) {
    const schema = z.object({
      fullName: z.string().min(2).max(120).optional(),
      hourlyRate: z.string().regex(/^\d+(?:\.\d{1,4})?$/).nullable().optional(),
      locationIds: z.array(z.string().uuid()).min(1).optional(),
    });
    const parsed = schema.safeParse(body);
    if (!parsed.success) throw new BadRequestException(parsed.error.flatten());
    const orgId = principal.organizationId!;

    const existing = await this.prisma.employee.findFirst({ where: { id, organizationId: orgId } });
    if (!existing) throw new NotFoundException({ code: ERROR_CODES.RESOURCE_NOT_FOUND, message: "Employee not found" });

    if (parsed.data.locationIds) {
      const locs = await this.prisma.location.findMany({
        where: { organizationId: orgId, id: { in: parsed.data.locationIds } },
        select: { id: true },
      });
      if (locs.length !== parsed.data.locationIds.length) {
        throw new ForbiddenException({ code: ERROR_CODES.FORBIDDEN_LOCATION_SCOPE, message: "Invalid locationIds" });
      }
      if (
        principal.allowedLocationIds !== "ALL" &&
        parsed.data.locationIds.some((locId) => !principal.allowedLocationIds.includes(locId))
      ) {
        throw new ForbiddenException({ code: ERROR_CODES.FORBIDDEN_LOCATION_SCOPE, message: "Location denied" });
      }
    }

    return this.prisma.$transaction(async (tx) => {
      await tx.employee.update({
        where: { id: existing.id },
        data: {
          ...(parsed.data.fullName !== undefined ? { fullName: parsed.data.fullName } : {}),
          ...(parsed.data.hourlyRate !== undefined ? { hourlyRate: parsed.data.hourlyRate } : {}),
        },
      });
      if (parsed.data.locationIds) {
        await tx.employeeLocationAssignment.deleteMany({
          where: { organizationId: orgId, employeeId: existing.id },
        });
        for (let i = 0; i < parsed.data.locationIds.length; i++) {
          await tx.employeeLocationAssignment.create({
            data: {
              organizationId: orgId,
              employeeId: existing.id,
              locationId: parsed.data.locationIds[i]!,
              isPrimary: i === 0,
            },
          });
        }
      }
      return tx.employee.findUnique({
        where: { id: existing.id },
        include: { assignments: { include: { location: { select: { id: true, code: true, name: true } } } } },
      });
    });
  }

  @RequirePermissions(PERMISSIONS.WORKFORCE_READ_SELF)
  @Get("attendance/events")
  async listAttendanceEvents(
    @CurrentPrincipal() principal: AuthenticatedPrincipal,
    @Query("employeeId") employeeId?: string,
  ) {
    const orgId = principal.organizationId!;
    let scopedEmployeeId = employeeId;
    if (principal.role === "employee") {
      const own = await this.prisma.employee.findFirst({
        where: { organizationId: orgId, userId: principal.userId },
      });
      if (!own) return [];
      if (employeeId && employeeId !== own.id) {
        throw new ForbiddenException({
          code: ERROR_CODES.FORBIDDEN_ROLE_PERMISSION,
          message: "Employees can only view their own attendance records",
        });
      }
      scopedEmployeeId = own.id;
    }

    return this.prisma.attendanceEvent.findMany({
      where: {
        organizationId: orgId,
        ...(scopedEmployeeId ? { employeeId: scopedEmployeeId } : {}),
        ...(principal.allowedLocationIds !== "ALL" ? { locationId: { in: principal.allowedLocationIds } } : {}),
      },
      include: {
        employee: { select: { id: true, employeeCode: true, fullName: true } },
        location: { select: { id: true, code: true, name: true } },
      },
      orderBy: { eventTimeUtc: "desc" },
    });
  }

  @RequirePermissions(PERMISSIONS.WORKFORCE_READ_SELF)
  @Post("attendance/events")
  async recordAttendanceEvent(@CurrentPrincipal() principal: AuthenticatedPrincipal, @Body() body: unknown) {
    const parsed = attendanceEventSchema.safeParse(body);
    if (!parsed.success) throw new BadRequestException(parsed.error.flatten());
    const orgId = principal.organizationId!;

    const existingByClientId = await this.prisma.attendanceEvent.findUnique({
      where: { organizationId_clientEventId: { organizationId: orgId, clientEventId: parsed.data.clientEventId } },
    });
    if (existingByClientId) {
      return { idempotentReplay: true, event: existingByClientId };
    }

    // A punch saved on a phone without signal keeps the time it was made. An employee may send a
    // time up to 72 hours old and not in the future. Older punches go through a manager correction.
    if (parsed.data.eventTimeUtc && principal.role === "employee") {
      const at = Date.parse(parsed.data.eventTimeUtc);
      if (at > Date.now() + 5 * 60_000 || at < Date.now() - 72 * 3_600_000) {
        throw new BadRequestException({
          code: ERROR_CODES.VALIDATION_FAILED,
          message: "This punch is too old to send. Ask your manager to add it as a correction.",
        });
      }
    }

    let targetEmployeeId = parsed.data.employeeId;
    if (principal.role === "employee" || !targetEmployeeId) {
      const own = await this.prisma.employee.findFirst({
        where: { organizationId: orgId, userId: principal.userId },
      });
      if (!own) {
        throw new ForbiddenException({ code: ERROR_CODES.FORBIDDEN_ROLE_PERMISSION, message: "This sign-in is not linked to a staff profile. Ask your manager." });
      }
      if (principal.role === "employee" && targetEmployeeId && targetEmployeeId !== own.id) {
        throw new ForbiddenException({ code: ERROR_CODES.FORBIDDEN_ROLE_PERMISSION, message: "You can only clock yourself in and out." });
      }
      targetEmployeeId = own.id;
    }

    const assignment = await this.prisma.employeeLocationAssignment.findUnique({
      where: { employeeId_locationId: { employeeId: targetEmployeeId, locationId: parsed.data.locationId } },
    });
    if (!assignment) {
      throw new ForbiddenException({
        code: ERROR_CODES.FORBIDDEN_LOCATION_SCOPE,
        message: "This person does not work at this store. Pick one of their stores.",
      });
    }

    const lastEvent = await this.prisma.attendanceEvent.findFirst({
      where: { organizationId: orgId, employeeId: targetEmployeeId },
      orderBy: { eventTimeUtc: "desc" },
    });
    if (
      parsed.data.eventType === "clock_in" &&
      lastEvent &&
      (lastEvent.eventType === "clock_in" || lastEvent.eventType === "break_start" || lastEvent.eventType === "break_end")
    ) {
      throw new ConflictException({
        code: ERROR_CODES.CONFLICT_DUPLICATE_KEY,
        message: "Already clocked in. Clock out first.",
      });
    }

    const event = await this.prisma.attendanceEvent.create({
      data: {
        organizationId: orgId,
        locationId: parsed.data.locationId,
        employeeId: targetEmployeeId,
        eventType: parsed.data.eventType,
        eventTimeUtc: parsed.data.eventTimeUtc ? new Date(parsed.data.eventTimeUtc) : new Date(),
        deviceSource: parsed.data.deviceSource,
        clientEventId: parsed.data.clientEventId,
      },
    });

    return { idempotentReplay: false, event };
  }

  @RequirePermissions(PERMISSIONS.WORKFORCE_APPROVE)
  @Post("attendance/correct")
  async correctAttendance(@CurrentPrincipal() principal: AuthenticatedPrincipal, @Body() body: unknown) {
    const parsed = correctAttendanceSchema.safeParse(body);
    if (!parsed.success) throw new BadRequestException(parsed.error.flatten());
    const orgId = principal.organizationId!;

    if (principal.allowedLocationIds !== "ALL" && !principal.allowedLocationIds.includes(parsed.data.locationId)) {
      throw new ForbiddenException({ code: ERROR_CODES.FORBIDDEN_LOCATION_SCOPE, message: "Location denied" });
    }

    const correction = await this.prisma.attendanceEvent.create({
      data: {
        organizationId: orgId,
        locationId: parsed.data.locationId,
        employeeId: parsed.data.employeeId,
        eventType: parsed.data.eventType,
        eventTimeUtc: new Date(parsed.data.eventTimeUtc),
        deviceSource: "manager_correction",
        clientEventId: parsed.data.clientEventId,
        isManualCorrection: true,
        correctedEventId: parsed.data.correctedEventId ?? null,
        correctionReason: parsed.data.correctionReason,
        approvedByUserId: principal.userId,
      },
    });

    await this.audit.record({
      organizationId: orgId,
      actorUserId: principal.userId,
      action: "workforce.attendance.corrected",
      targetType: "attendance_event",
      targetId: correction.id,
      correlationId: principal.correlationId,
      metadata: {
        employeeId: parsed.data.employeeId,
        eventType: parsed.data.eventType,
        reason: parsed.data.correctionReason,
      },
    });

    return correction;
  }

  @RequirePermissions(PERMISSIONS.WORKFORCE_READ_SELF)
  @Get("timesheets")
  async listTimesheets(@CurrentPrincipal() principal: AuthenticatedPrincipal) {
    const orgId = principal.organizationId!;
    if (principal.role === "employee") {
      const own = await this.prisma.employee.findFirst({
        where: { organizationId: orgId, userId: principal.userId },
      });
      if (!own) return [];
      return this.prisma.timesheet.findMany({
        where: { organizationId: orgId, employeeId: own.id },
        include: { employee: { select: { id: true, employeeCode: true, fullName: true } } },
        orderBy: { periodStartUtc: "desc" },
      });
    }

    return this.prisma.timesheet.findMany({
      where: {
        organizationId: orgId,
        ...(principal.allowedLocationIds !== "ALL"
          ? { employee: { assignments: { some: { locationId: { in: principal.allowedLocationIds } } } } }
          : {}),
      },
      include: { employee: { select: { id: true, employeeCode: true, fullName: true } } },
      orderBy: { periodStartUtc: "desc" },
    });
  }

  @RequirePermissions(PERMISSIONS.WORKFORCE_APPROVE)
  @Post("timesheets/generate")
  async generateTimesheet(@CurrentPrincipal() principal: AuthenticatedPrincipal, @Body() body: unknown) {
    const parsed = generateTimesheetSchema.safeParse(body);
    if (!parsed.success) throw new BadRequestException(parsed.error.flatten());
    const orgId = principal.organizationId!;

    const emp = await this.prisma.employee.findFirst({
      where: { id: parsed.data.employeeId, organizationId: orgId },
    });
    if (!emp) throw new NotFoundException({ code: ERROR_CODES.RESOURCE_NOT_FOUND, message: "Employee not found" });

    const start = new Date(parsed.data.periodStartUtc);
    const end = new Date(parsed.data.periodEndUtc);

    const events = await this.prisma.attendanceEvent.findMany({
      where: {
        organizationId: orgId,
        employeeId: emp.id,
        ...(parsed.data.locationId ? { locationId: parsed.data.locationId } : {}),
        eventTimeUtc: { gte: start, lte: end },
      },
      orderBy: { eventTimeUtc: "asc" },
    });

    const agg = aggregateWorkforceMinutes(
      events.map((e) => ({ id: e.id, eventType: e.eventType, eventTimeUtc: e.eventTimeUtc })),
    );

    return this.prisma.timesheet.create({
      data: {
        organizationId: orgId,
        locationId: parsed.data.locationId ?? null,
        employeeId: emp.id,
        periodStartUtc: start,
        periodEndUtc: end,
        regularMinutes: agg.regularMinutes,
        breakMinutes: agg.breakMinutes,
        overtimeMinutes: agg.overtimeMinutes,
        hasMissedCheckout: agg.hasMissedCheckout,
        status: agg.hasMissedCheckout ? "open" : "submitted",
      },
      include: { employee: { select: { id: true, employeeCode: true, fullName: true } } },
    });
  }

  @RequirePermissions(PERMISSIONS.WORKFORCE_APPROVE)
  @Post("timesheets/:id/approve")
  async approveTimesheet(@CurrentPrincipal() principal: AuthenticatedPrincipal, @Param("id") id: string) {
    const orgId = principal.organizationId!;
    const ts = await this.prisma.timesheet.findFirst({ where: { id, organizationId: orgId } });
    if (!ts) throw new NotFoundException({ code: ERROR_CODES.RESOURCE_NOT_FOUND, message: "Timesheet not found" });
    if (ts.hasMissedCheckout) {
      throw new BadRequestException("Resolve missed checkout before approving timesheet");
    }

    const updated = await this.prisma.timesheet.update({
      where: { id: ts.id },
      data: {
        status: "approved",
        approvedByUserId: principal.userId,
        approvedAt: new Date(),
      },
    });
    await this.audit.record({
      organizationId: orgId,
      actorUserId: principal.userId,
      action: "workforce.timesheet.approved",
      targetType: "timesheet",
      targetId: updated.id,
      correlationId: principal.correlationId,
    });
    return updated;
  }

  @RequirePermissions(PERMISSIONS.WORKFORCE_APPROVE)
  @Get("timesheets/export")
  async exportApprovedTimesheets(@CurrentPrincipal() principal: AuthenticatedPrincipal, @Res() res: Response) {
    const rows = await this.prisma.timesheet.findMany({
      where: { organizationId: principal.organizationId!, status: "approved" },
      include: { employee: { select: { employeeCode: true, fullName: true } } },
      orderBy: { periodStartUtc: "desc" },
    });
    const headers = ["employeeCode", "fullName", "periodStartUtc", "periodEndUtc", "regularHours", "overtimeHours", "breakMinutes"];
    const lines = [headers.map(sanitizeCsvCell).join(",")];
    for (const r of rows) {
      lines.push(
        [
          r.employee.employeeCode,
          r.employee.fullName,
          r.periodStartUtc.toISOString(),
          r.periodEndUtc.toISOString(),
          (r.regularMinutes / 60).toFixed(2),
          (r.overtimeMinutes / 60).toFixed(2),
          r.breakMinutes,
        ]
          .map(sanitizeCsvCell)
          .join(","),
      );
    }
    res.setHeader("Content-Type", "text/csv; charset=utf-8");
    res.setHeader("Content-Disposition", 'attachment; filename="approved-timesheets.csv"');
    res.send(lines.join("\n"));
  }
}
