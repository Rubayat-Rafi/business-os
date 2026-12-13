import { BadRequestException, ConflictException, ForbiddenException, Inject, Injectable, NotFoundException } from "@nestjs/common";
import {
  businessDate,
  receiptComparison,
  type ReceiptMeasurement,
  checkFuelInvoiceLine,
  daysBetween,
  findPriceDateMatch,
  formatDecimalScaled,
  multiplyScaled,
  normalizeFuelGrade,
  parseDecimalScaled,
  sameFuelGrade,
  type DayPrice,
  type FuelLineCheckResult,
  type PriceDateMatch,
} from "@businessos/business-rules";
import { ERROR_CODES } from "@businessos/shared";
import type { FuelAuditStatus, Prisma } from "@prisma/client";
import { AuditService } from "../common/audit.service.js";
import type { AuthenticatedPrincipal } from "../common/auth.types.js";
import { PrismaService } from "../prisma/prisma.service.js";

/**
 * The fuel flow follows the way a store works:
 * 1. A store logs a delivery: ticket, vendor, gallons per grade and that day's price.
 * 2. The vendor invoice arrives days later. It is matched to the delivery.
 * 3. Each grade on the invoice is checked against the delivery-day price.
 * 4. The owner confirms or dismisses a possible overcharge.
 */

export interface LogDeliveryInput {
  locationId: string;
  supplierId?: string | null;
  supplierName?: string | null;
  ticket?: string | null;
  deliveredAt: string;
  lines: Array<{ grade: string; gallons: string; dayPrice?: string | null }>;
  note?: string | null;
  sourceDocumentId?: string | null;
}

export interface EnterInvoiceInput {
  locationId?: string | null;
  supplierId?: string | null;
  supplierName?: string | null;
  invoiceNumber: string;
  invoiceDate: string;
  dueDate?: string | null;
  ticket?: string | null;
  deliveryDate?: string | null;
  lines: Array<{ grade: string; gallons: string; unitPrice: string; amount?: string | null; ticket?: string | null }>;
  taxes?: string | null;
  freight?: string | null;
  fees?: string | null;
  discounts?: string | null;
  total?: string | null;
  sourceDocumentId?: string | null;
  isCorrectionOfId?: string | null;
}

export interface DayPriceInput {
  date: string;
  entries: Array<{ grade: string; price: string }>;
  supplierId?: string | null;
  supplierName?: string | null;
  locationId?: string | null;
  sourceName?: string | null;
  sourceUrl?: string | null;
  note?: string | null;
}

export type LineState =
  | "waiting_for_invoice"
  | "needs_day_price"
  | "matches"
  | "billed_less"
  | "possible_overcharge"
  | "overcharge_confirmed"
  | "disputed"
  | "credit_requested"
  | "resolved"
  | "credit_received"
  | "no_delivery"
  | "needs_review";

/** Most urgent first. A load shows the most urgent state of its grades. */
const STATE_ORDER: LineState[] = [
  "possible_overcharge",
  "overcharge_confirmed",
  "disputed",
  "credit_requested",
  "needs_day_price",
  "no_delivery",
  "needs_review",
  "waiting_for_invoice",
  "billed_less",
  "resolved",
  "credit_received",
  "matches",
];

/** Checks a person has already acted on. A re-check never overwrites them. */
const REVIEWED: ReadonlySet<FuelAuditStatus> = new Set<FuelAuditStatus>([
  "discrepancy_verified",
  "disputed",
  "credit_requested",
  "resolved",
  "credit_received",
]);

const DEFAULT_TOLERANCE = "0.0050";
const ZERO = "0.0000";

const AMOUNT = /^-?\d+(?:\.\d{1,6})?$/;

function cleanAmount(value: string | null | undefined): string | null {
  if (value === null || value === undefined) return null;
  const text = String(value).replace(/[$,\s]/g, "");
  if (!text) return null;
  if (!AMOUNT.test(text)) throw new BadRequestException({ code: ERROR_CODES.VALIDATION_FAILED, message: `"${value}" is not a number` });
  return text;
}

/** The database returns 3 for 3.0000. Prices are compared and shown with four decimals. */
function fixed4(value: string): string {
  return formatDecimalScaled(parseDecimalScaled(value, 6), 6);
}

function addAmounts(values: Array<string | null | undefined>): string {
  let sum = 0n;
  for (const v of values) if (v) sum += parseDecimalScaled(v, 6);
  return formatDecimalScaled(sum >= 0n ? (sum + 50n) / 100n : -((-sum + 50n) / 100n), 4);
}

/** A date-only value is stored at noon UTC, so its UTC date is the same day in every US time zone. */
export function dateOnlyToInstant(value: string): Date {
  const d = /^\d{4}-\d{2}-\d{2}$/.test(value) ? new Date(`${value}T12:00:00.000Z`) : new Date(value);
  if (Number.isNaN(d.getTime())) {
    throw new BadRequestException({ code: ERROR_CODES.VALIDATION_FAILED, message: `"${value}" is not a date` });
  }
  return d;
}

function noticeDate(effectiveDate: Date): string {
  return effectiveDate.toISOString().slice(0, 10);
}

function addDays(date: string, days: number): string {
  const d = new Date(`${date}T12:00:00.000Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

function ticketKey(value: string | null | undefined): string {
  return (value ?? "").toUpperCase().replace(/[^A-Z0-9]/g, "");
}

export function formatMoney(value: string | null | undefined): string {
  const n = Number(value ?? 0);
  const abs = Math.abs(Number.isFinite(n) ? n : 0);
  return `$${abs.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

/** Prices per gallon keep up to four decimals ($2.4875) but never fewer than two. */
export function formatPrice(value: string | null | undefined): string {
  const n = Math.abs(Number(value ?? 0));
  return `$${n.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 6 })}`;
}

function formatGallons(value: string | null | undefined): string {
  const n = Math.abs(Number(value ?? 0));
  return n.toLocaleString("en-US", { maximumFractionDigits: 1 });
}

function shortDate(date: string): string {
  return new Date(`${date}T12:00:00.000Z`).toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" });
}

export function explainCheck(input: {
  grade: string;
  outcome: FuelLineCheckResult["outcome"];
  result: FuelLineCheckResult;
  deliveryDate: string | null;
  deliveryDayPrice: string | null;
  invoicedUnitPrice: string;
  priceDateMatch: PriceDateMatch | null;
}): string {
  const { grade, outcome, result } = input;
  if (outcome === "no_delivery") return `No ${grade} delivery is logged for this invoice line yet. Log the delivery or link one.`;
  if (outcome === "no_day_price") {
    return `No ${grade} price is saved for ${input.deliveryDate ? shortDate(input.deliveryDate) : "the delivery day"}. Add the day price and the check runs again.`;
  }
  const day = input.deliveryDate ? shortDate(input.deliveryDate) : "the delivery day";
  const parts: string[] = [];
  const perGallon = parseDecimalScaled(result.pricePerGallonDifference, 6);
  if (perGallon === 0n) {
    parts.push(`Billed at ${formatPrice(input.invoicedUnitPrice)} a gallon, the ${day} price.`);
  } else {
    let sentence = `Delivered ${day} at ${formatPrice(input.deliveryDayPrice)} a gallon. Billed at ${formatPrice(input.invoicedUnitPrice)}`;
    const m = input.priceDateMatch;
    if (m && m.daysFromDelivery !== 0) {
      const when = m.daysFromDelivery > 0 ? `${m.daysFromDelivery} day${m.daysFromDelivery === 1 ? "" : "s"} later` : `${-m.daysFromDelivery} day${m.daysFromDelivery === -1 ? "" : "s"} earlier`;
      sentence += `, the price from ${shortDate(m.date)} (${when})`;
    }
    parts.push(`${sentence}.`);
    parts.push(
      `That is ${formatPrice(result.pricePerGallonDifference)} a gallon ${perGallon > 0n ? "more" : "less"}: ${formatMoney(result.priceDifferenceAmount)}.`,
    );
  }
  const gallonDiff = parseDecimalScaled(result.gallonDifference, 6);
  if (gallonDiff !== 0n) {
    parts.push(
      `Billed for ${formatGallons(result.gallonDifference)} gallons ${gallonDiff > 0n ? "more" : "fewer"} than delivered: ${formatMoney(result.gallonDifferenceAmount)}.`,
    );
  }
  if (outcome === "overcharged") parts.push(`Total over the delivery-day price: ${formatMoney(result.totalDifference)}.`);
  if (outcome === "undercharged") parts.push(`Total under the delivery-day price: ${formatMoney(result.totalDifference)}.`);
  if (outcome === "matches" && (perGallon !== 0n || gallonDiff !== 0n)) parts.push("The difference is within the allowed rounding.");
  return parts.join(" ");
}

function stateFor(status: FuelAuditStatus, outcome: string | null): LineState {
  switch (status) {
    case "awaiting_price":
      return "needs_day_price";
    case "matched":
      return outcome === "undercharged" ? "billed_less" : "matches";
    case "flagged_unverified":
      return "possible_overcharge";
    case "discrepancy_verified":
      return "overcharge_confirmed";
    case "disputed":
      return "disputed";
    case "credit_requested":
      return "credit_requested";
    case "resolved":
      return "resolved";
    case "credit_received":
      return "credit_received";
    default:
      return outcome === "no_delivery" ? "no_delivery" : "needs_review";
  }
}

function worstState(states: LineState[]): LineState {
  let best = STATE_ORDER.length - 1;
  for (const s of states) best = Math.min(best, STATE_ORDER.indexOf(s));
  return STATE_ORDER[best] ?? "matches";
}

function evidenceOf(value: Prisma.JsonValue): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
}

type Db = Prisma.TransactionClient | PrismaService;

@Injectable()
export class FuelFlowService {
  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(AuditService) private readonly audit: AuditService,
  ) {}

  private assertLocation(principal: AuthenticatedPrincipal, locationId: string) {
    if (principal.allowedLocationIds !== "ALL" && !principal.allowedLocationIds.includes(locationId)) {
      throw new ForbiddenException({ code: ERROR_CODES.FORBIDDEN_LOCATION_SCOPE, message: "You do not have access to this store" });
    }
  }

  private async getLocation(principal: AuthenticatedPrincipal, locationId: string) {
    this.assertLocation(principal, locationId);
    const loc = await this.prisma.location.findFirst({ where: { id: locationId, organizationId: principal.organizationId! } });
    if (!loc) throw new NotFoundException({ code: ERROR_CODES.RESOURCE_NOT_FOUND, message: "Store not found" });
    return loc;
  }

  private locationScope(principal: AuthenticatedPrincipal): Prisma.FuelDeliveryWhereInput {
    return principal.allowedLocationIds === "ALL" ? {} : { locationId: { in: principal.allowedLocationIds } };
  }

  /** Finds a vendor by id or by name. A new name creates the vendor. */
  async resolveSupplier(db: Db, orgId: string, supplierId?: string | null, supplierName?: string | null) {
    if (supplierId) {
      const found = await db.supplier.findFirst({ where: { id: supplierId, organizationId: orgId } });
      if (!found) throw new NotFoundException({ code: ERROR_CODES.RESOURCE_NOT_FOUND, message: "Vendor not found" });
      return found;
    }
    const name = supplierName?.trim().replace(/\s+/g, " ");
    if (!name) return null;
    const existing = await db.supplier.findFirst({
      where: { organizationId: orgId, name: { equals: name, mode: "insensitive" } },
    });
    if (existing) return existing;
    const base = name.toUpperCase().replace(/[^A-Z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 24) || "VENDOR";
    let code = base;
    for (let n = 2; await db.supplier.findUnique({ where: { organizationId_supplierCode: { organizationId: orgId, supplierCode: code } } }); n++) {
      code = `${base}-${n}`;
    }
    return db.supplier.create({ data: { organizationId: orgId, name: name.slice(0, 120), supplierCode: code } });
  }

  // ---------------------------------------------------------------- deliveries

  async logDelivery(principal: AuthenticatedPrincipal, input: LogDeliveryInput) {
    const orgId = principal.organizationId!;
    const loc = await this.getLocation(principal, input.locationId);
    const deliveredAt = new Date(input.deliveredAt);
    if (Number.isNaN(deliveredAt.getTime())) {
      throw new BadRequestException({ code: ERROR_CODES.VALIDATION_FAILED, message: "Delivery time is not valid" });
    }
    if (deliveredAt.getTime() > Date.now() + 6 * 3_600_000) {
      throw new BadRequestException({ code: ERROR_CODES.VALIDATION_FAILED, message: "Delivery time is in the future" });
    }

    const lines = input.lines.map((l) => ({
      grade: normalizeFuelGrade(l.grade),
      gallons: cleanAmount(l.gallons) ?? "",
      dayPrice: cleanAmount(l.dayPrice ?? null),
    }));
    const seen = new Set<string>();
    for (const l of lines) {
      if (!l.grade) throw new BadRequestException({ code: ERROR_CODES.VALIDATION_FAILED, message: "Every line needs a fuel grade" });
      if (!l.gallons || parseDecimalScaled(l.gallons, 6) <= 0n) {
        throw new BadRequestException({ code: ERROR_CODES.VALIDATION_FAILED, message: `${l.grade}: enter the gallons delivered` });
      }
      if (seen.has(l.grade.toLowerCase())) {
        throw new BadRequestException({ code: ERROR_CODES.VALIDATION_FAILED, message: `${l.grade} is listed twice. Add the gallons together.` });
      }
      seen.add(l.grade.toLowerCase());
    }

    if (input.sourceDocumentId) {
      const doc = await this.prisma.document.findFirst({ where: { id: input.sourceDocumentId, organizationId: orgId }, select: { id: true } });
      if (!doc) throw new BadRequestException({ code: ERROR_CODES.VALIDATION_FAILED, message: "The ticket photo was not found. Attach it again." });
    }

    const day = businessDate(deliveredAt, loc.timezone);
    let ticket = input.ticket?.trim().slice(0, 80) || "";
    if (!ticket) {
      const prefix = `${loc.code}-${day.replace(/-/g, "")}-`;
      const taken = await this.prisma.fuelDelivery.findMany({
        where: { organizationId: orgId, bolReference: { startsWith: prefix } },
        select: { bolReference: true },
      });
      ticket = `${prefix}${new Set(taken.map((t) => t.bolReference)).size + 1}`;
    }

    const created = await this.prisma.$transaction(async (tx) => {
      const supplier = await this.resolveSupplier(tx, orgId, input.supplierId, input.supplierName);
      const dupes = await tx.fuelDelivery.findMany({ where: { organizationId: orgId, bolReference: ticket } });
      for (const l of lines) {
        if (dupes.some((d) => sameFuelGrade(d.fuelGrade, l.grade))) {
          throw new ConflictException({
            code: ERROR_CODES.CONFLICT_DUPLICATE_KEY,
            message: `Ticket ${ticket} already has a ${l.grade} delivery`,
          });
        }
      }
      const rows = [];
      for (const l of lines) {
        rows.push(
          await tx.fuelDelivery.create({
            data: {
              organizationId: orgId,
              locationId: loc.id,
              supplierId: supplier?.id ?? null,
              bolReference: ticket,
              deliveryTimestamp: deliveredAt,
              fuelGrade: l.grade,
              quantityGallons: l.gallons,
              quotedUnitPrice: l.dayPrice,
              status: "awaiting_invoice",
              customFields: {
                ...(input.note ? { note: input.note.slice(0, 500) } : {}),
                ...(input.sourceDocumentId ? { sourceDocumentId: input.sourceDocumentId } : {}),
              } as Prisma.InputJsonValue,
              createdByUserId: principal.userId,
            },
          }),
        );
      }
      return rows;
    });

    await this.audit.record({
      organizationId: orgId,
      actorUserId: principal.userId,
      action: "fuel.delivery.logged",
      targetType: "fuel_delivery",
      targetId: created[0]!.id,
      correlationId: principal.correlationId,
      metadata: { ticket, locationCode: loc.code, grades: lines.map((l) => l.grade) },
    });

    // An invoice that arrived before the delivery was logged can match now.
    const open = await this.prisma.supplierInvoice.findMany({
      where: {
        organizationId: orgId,
        OR: [{ locationId: loc.id }, { locationId: null }],
        lines: { some: { allocations: { none: {} } } },
        invoiceDate: { gte: new Date(deliveredAt.getTime() - 2 * 86_400_000) },
      },
      select: { id: true },
      take: 20,
    });
    for (const inv of open) await this.matchAndCheck(principal, inv.id);

    return { ticket, deliveryIds: created.map((d) => d.id) };
  }

  // ------------------------------------------------------------------ invoices

  private async findDeliveryFor(params: {
    principal: AuthenticatedPrincipal;
    locationId: string | null;
    supplierId: string | null;
    grade: string;
    gallons: string;
    ticket: string | null;
    deliveryDate: string | null;
    invoiceDate: Date;
    exclude: Set<string>;
  }) {
    const orgId = params.principal.organizationId!;
    const invoiceDay = params.invoiceDate.toISOString().slice(0, 10);
    const from = params.deliveryDate ? addDays(params.deliveryDate, -2) : addDays(invoiceDay, -21);
    const to = params.deliveryDate ? addDays(params.deliveryDate, 2) : addDays(invoiceDay, 2);
    const or: Prisma.FuelDeliveryWhereInput[] = [
      { deliveryTimestamp: { gte: new Date(`${from}T00:00:00.000Z`), lte: new Date(`${to}T23:59:59.999Z`) } },
    ];
    if (params.ticket) or.push({ bolReference: { equals: params.ticket.trim(), mode: "insensitive" } });

    const candidates = (
      await this.prisma.fuelDelivery.findMany({
        where: {
          organizationId: orgId,
          ...this.locationScope(params.principal),
          ...(params.locationId ? { locationId: params.locationId } : {}),
          allocations: { none: {} },
          OR: or,
        },
        include: { location: true },
        orderBy: { deliveryTimestamp: "desc" },
        take: 300,
      })
    ).filter((d) => !params.exclude.has(d.id) && sameFuelGrade(d.fuelGrade, params.grade));

    // Quantity similarity cannot establish identity when investigating a short delivery.
    if (!params.locationId || !params.ticket || !params.supplierId) return null;
    const key = ticketKey(params.ticket);
    const exact = candidates.filter(d => ticketKey(d.bolReference) === key && d.supplierId === params.supplierId);
    return exact.length === 1 ? exact[0]! : null;
  }

  async enterInvoice(principal: AuthenticatedPrincipal, input: EnterInvoiceInput) {
    const orgId = principal.organizationId!;
    if (input.locationId) await this.getLocation(principal, input.locationId);
    const invoiceDate = dateOnlyToInstant(input.invoiceDate);
    const dueDate = input.dueDate ? dateOnlyToInstant(input.dueDate) : null;
    const deliveryDate = input.deliveryDate ? dateOnlyToInstant(input.deliveryDate).toISOString().slice(0, 10) : null;
    const invoiceNumber = input.invoiceNumber.trim();
    if (!invoiceNumber) throw new BadRequestException({ code: ERROR_CODES.VALIDATION_FAILED, message: "Enter the invoice number" });
    if (input.lines.length === 0) {
      throw new BadRequestException({ code: ERROR_CODES.VALIDATION_FAILED, message: "Add at least one fuel line" });
    }

    const lines = input.lines.map((l) => {
      const grade = normalizeFuelGrade(l.grade);
      const gallons = cleanAmount(l.gallons);
      const unitPrice = cleanAmount(l.unitPrice);
      if (!grade) throw new BadRequestException({ code: ERROR_CODES.VALIDATION_FAILED, message: "Every line needs a fuel grade" });
      if (!gallons || parseDecimalScaled(gallons, 6) <= 0n) {
        throw new BadRequestException({ code: ERROR_CODES.VALIDATION_FAILED, message: `${grade}: enter the gallons billed` });
      }
      if (!unitPrice || parseDecimalScaled(unitPrice, 6) <= 0n) {
        throw new BadRequestException({ code: ERROR_CODES.VALIDATION_FAILED, message: `${grade}: enter the price per gallon` });
      }
      const amount =
        cleanAmount(l.amount ?? null) ??
        formatDecimalScaled(multiplyScaled(parseDecimalScaled(gallons, 6), parseDecimalScaled(unitPrice, 6), 6), 6);
      return { grade, gallons, unitPrice, amount, ticket: l.ticket?.trim() || null };
    });

    const supplier = await this.resolveSupplier(this.prisma, orgId, input.supplierId, input.supplierName);

    const duplicate = await this.prisma.supplierInvoice.findFirst({
      where: {
        organizationId: orgId,
        invoiceNumber: { equals: invoiceNumber, mode: "insensitive" },
        ...(supplier ? { OR: [{ supplierId: supplier.id }, { supplierId: null }] } : {}),
      },
    });
    if (duplicate && !input.isCorrectionOfId) {
      throw new ConflictException({
        code: ERROR_CODES.CONFLICT_DUPLICATE_KEY,
        message: `Invoice ${invoiceNumber} is already saved`,
        existingInvoiceId: duplicate.id,
      });
    }

    // Match before saving, so the invoice takes the store of its delivery when no store was picked.
    const exclude = new Set<string>();
    const matched: Array<Prisma.FuelDeliveryGetPayload<{ include: { location: true } }> | null> = [];
    for (const l of lines) {
      const delivery = await this.findDeliveryFor({
        principal,
        locationId: input.locationId ?? null,
        supplierId: supplier?.id ?? null,
        grade: l.grade,
        gallons: l.gallons,
        ticket: l.ticket ?? input.ticket ?? null,
        deliveryDate,
        invoiceDate,
        exclude,
      });
      if (delivery) exclude.add(delivery.id);
      matched.push(delivery);
    }
    const locationId = input.locationId ?? matched.find((d) => d)?.locationId ?? null;
    if (!locationId) {
      throw new BadRequestException({
        code: ERROR_CODES.VALIDATION_FAILED,
        message: "No logged delivery matches this invoice. Pick the store it is for.",
      });
    }
    const deliverySupplierId = matched.find((d) => d?.supplierId)?.supplierId ?? null;

    const taxes = cleanAmount(input.taxes ?? null) ?? ZERO;
    const freight = cleanAmount(input.freight ?? null) ?? ZERO;
    const fees = cleanAmount(input.fees ?? null) ?? ZERO;
    const discounts = cleanAmount(input.discounts ?? null) ?? ZERO;
    const linesTotal = addAmounts(lines.map((l) => l.amount));
    const computedTotal = formatDecimalScaled(
      parseDecimalScaled(addAmounts([linesTotal, taxes, freight, fees]), 6) - parseDecimalScaled(discounts, 6),
      6,
    );
    const total = cleanAmount(input.total ?? null) ?? computedTotal;

    const invoice = await this.prisma.$transaction(async (tx) => {
      const inv = await tx.supplierInvoice.create({
        data: {
          organizationId: orgId,
          locationId,
          supplierId: supplier?.id ?? deliverySupplierId,
          invoiceNumber,
          invoiceDate,
          dueDate,
          isCorrectionOfId: input.isCorrectionOfId ?? null,
          totalTaxes: taxes,
          totalFreight: freight,
          totalFees: fees,
          totalDiscounts: discounts,
          invoiceTotal: total,
          status: "needs_review",
          sourceDocumentId: input.sourceDocumentId ?? null,
          customFields: {
            ...(input.ticket ? { ticket: input.ticket.trim() } : {}),
            ...(deliveryDate ? { deliveryDate } : {}),
            linesTotal,
          } as Prisma.InputJsonValue,
          createdByUserId: principal.userId,
        },
      });
      const lineTickets: Record<string, string> = {};
      for (let i = 0; i < lines.length; i++) {
        const l = lines[i]!;
        const line = await tx.invoiceLine.create({
          data: {
            organizationId: orgId,
            supplierInvoiceId: inv.id,
            fuelGrade: l.grade,
            invoicedQuantity: l.gallons,
            invoicedUnitPrice: l.unitPrice,
            lineSubtotal: l.amount,
          },
        });
        if (l.ticket) lineTickets[line.id] = l.ticket;
        const delivery = matched[i];
        if (delivery && delivery.locationId === locationId) {
          await tx.deliveryInvoiceAllocation.create({
            data: { organizationId: orgId, fuelDeliveryId: delivery.id, invoiceLineId: line.id, allocatedGallons: l.gallons },
          });
          await tx.fuelDelivery.update({ where: { id: delivery.id }, data: { status: "invoiced" } });
        }
      }
      if (Object.keys(lineTickets).length > 0) {
        await tx.supplierInvoice.update({
          where: { id: inv.id },
          data: { customFields: { ...evidenceOf(inv.customFields), lineTickets } as Prisma.InputJsonValue },
        });
      }
      return inv;
    });

    await this.audit.record({
      organizationId: orgId,
      actorUserId: principal.userId,
      action: "fuel.invoice.entered",
      targetType: "supplier_invoice",
      targetId: invoice.id,
      correlationId: principal.correlationId,
      metadata: { invoiceNumber, lines: lines.length, matched: matched.filter(Boolean).length },
    });

    await this.runChecks(principal, invoice.id);
    return this.getInvoice(principal, invoice.id);
  }

  /** Matches lines that have no delivery yet, then checks every line again. */
  async matchAndCheck(principal: AuthenticatedPrincipal, invoiceId: string) {
    const orgId = principal.organizationId!;
    const invoice = await this.prisma.supplierInvoice.findFirst({
      where: { id: invoiceId, organizationId: orgId },
      include: { lines: { include: { allocations: true } } },
    });
    if (!invoice) throw new NotFoundException({ code: ERROR_CODES.RESOURCE_NOT_FOUND, message: "Invoice not found" });
    if (invoice.locationId) this.assertLocation(principal, invoice.locationId);

    const custom = evidenceOf(invoice.customFields);
    const ticket = typeof custom.ticket === "string" ? custom.ticket : null;
    const deliveryDate = typeof custom.deliveryDate === "string" ? custom.deliveryDate : null;
    const lineTickets = evidenceOf((custom.lineTickets ?? null) as Prisma.JsonValue) as Record<string, string>;
    const exclude = new Set<string>(invoice.lines.flatMap((l) => l.allocations.map((a) => a.fuelDeliveryId)));
    let locationId = invoice.locationId;

    for (const line of invoice.lines) {
      if (line.allocations.length > 0) continue;
      const delivery = await this.findDeliveryFor({
        principal,
        locationId,
        supplierId: invoice.supplierId,
        grade: line.fuelGrade,
        gallons: line.invoicedQuantity.toString(),
        ticket: lineTickets[line.id] ?? ticket,
        deliveryDate,
        invoiceDate: invoice.invoiceDate,
        exclude,
      });
      if (!delivery) continue;
      exclude.add(delivery.id);
      await this.prisma.deliveryInvoiceAllocation.create({
        data: { organizationId: orgId, fuelDeliveryId: delivery.id, invoiceLineId: line.id, allocatedGallons: line.invoicedQuantity },
      });
      await this.prisma.fuelDelivery.update({ where: { id: delivery.id }, data: { status: "invoiced" } });
      if (!locationId) {
        locationId = delivery.locationId;
        await this.prisma.supplierInvoice.update({ where: { id: invoice.id }, data: { locationId } });
      }
    }
    return this.runChecks(principal, invoice.id);
  }

  /** Links one invoice line to a delivery picked by hand, or unlinks it. */
  async linkLine(principal: AuthenticatedPrincipal, invoiceId: string, lineId: string, deliveryId: string | null) {
    const orgId = principal.organizationId!;
    const line = await this.prisma.invoiceLine.findFirst({
      where: { id: lineId, supplierInvoiceId: invoiceId, organizationId: orgId },
      include: { invoice: true, allocations: true },
    });
    if (!line) throw new NotFoundException({ code: ERROR_CODES.RESOURCE_NOT_FOUND, message: "Invoice line not found" });
    if (line.invoice.locationId) this.assertLocation(principal, line.invoice.locationId);

    const reviewed = await this.prisma.fuelReconciliation.findMany({ where: { organizationId: orgId, supplierInvoiceId: invoiceId } });
    if (reviewed.some((r) => evidenceOf(r.evidence).invoiceLineId === lineId && REVIEWED.has(r.status))) {
      throw new ConflictException({
        code: ERROR_CODES.CONFLICT_VERSION_MISMATCH,
        message: "This line was already reviewed. Reopen the check before changing the delivery.",
      });
    }

    let delivery = null;
    if (deliveryId) {
      delivery = await this.prisma.fuelDelivery.findFirst({
        where: { id: deliveryId, organizationId: orgId },
        include: { allocations: true },
      });
      if (!delivery) throw new NotFoundException({ code: ERROR_CODES.RESOURCE_NOT_FOUND, message: "Delivery not found" });
      this.assertLocation(principal, delivery.locationId);
      if (line.invoice.locationId && line.invoice.locationId !== delivery.locationId) throw new BadRequestException("Invoice and delivery belong to different stores");
      if (!sameFuelGrade(line.fuelGrade, delivery.fuelGrade)) throw new BadRequestException("Fuel products do not match");
      if (line.invoice.supplierId && delivery.supplierId !== line.invoice.supplierId) throw new BadRequestException("Suppliers do not match");
      if (delivery.allocations.some((a) => a.invoiceLineId !== lineId)) {
        throw new ConflictException({ code: ERROR_CODES.CONFLICT_DUPLICATE_KEY, message: "That delivery is already on another invoice" });
      }
    }

    await this.prisma.$transaction(async (tx) => {
      for (const a of line.allocations) {
        await tx.deliveryInvoiceAllocation.delete({ where: { id: a.id } });
        await tx.fuelDelivery.update({ where: { id: a.fuelDeliveryId }, data: { status: "awaiting_invoice" } });
      }
      if (delivery) {
        await tx.deliveryInvoiceAllocation.create({
          data: { organizationId: orgId, fuelDeliveryId: delivery.id, invoiceLineId: line.id, allocatedGallons: line.invoicedQuantity },
        });
        await tx.fuelDelivery.update({ where: { id: delivery.id }, data: { status: "invoiced" } });
        if (!line.invoice.locationId) {
          await tx.supplierInvoice.update({ where: { id: invoiceId }, data: { locationId: delivery.locationId } });
        }
      }
    });

    await this.audit.record({
      organizationId: orgId,
      actorUserId: principal.userId,
      action: deliveryId ? "fuel.invoice.line_linked" : "fuel.invoice.line_unlinked",
      targetType: "invoice_line",
      targetId: lineId,
      correlationId: principal.correlationId,
      metadata: { invoiceId, deliveryId },
    });
    await this.runChecks(principal, invoiceId);
    return this.getInvoice(principal, invoiceId);
  }

  private async dayPricesAround(params: {
    orgId: string;
    grade: string;
    supplierId: string | null;
    locationId: string;
    deliveryDate: string;
  }) {
    const from = addDays(params.deliveryDate, -3);
    const to = addDays(params.deliveryDate, 14);
    const notices = await this.prisma.priceNotice.findMany({
      where: {
        organizationId: params.orgId,
        effectiveDate: { gte: new Date(`${from}T00:00:00.000Z`), lte: new Date(`${to}T23:59:59.999Z`) },
        AND: [
          { OR: params.supplierId ? [{ supplierId: params.supplierId }, { supplierId: null }] : [{ supplierId: null }] },
          { OR: [{ locationId: params.locationId }, { locationId: null }] },
        ],
      },
      orderBy: { createdAt: "asc" },
    });
    // One price per day. A vendor's own price beats a general one, a store price beats a chain-wide one,
    // and a newer entry for the same day replaces an older one.
    const best = new Map<string, { notice: (typeof notices)[number]; score: number }>();
    for (const n of notices) {
      if (!sameFuelGrade(n.fuelGrade, params.grade)) continue;
      if (n.supplierId && n.supplierId !== params.supplierId) continue;
      const score = (n.supplierId ? 2 : 0) + (n.locationId ? 1 : 0);
      const date = noticeDate(n.effectiveDate);
      const current = best.get(date);
      if (!current || score >= current.score) best.set(date, { notice: n, score });
    }
    return best;
  }

  /** Checks every line of an invoice and saves one check per line. */
  async runChecks(principal: AuthenticatedPrincipal, invoiceId: string) {
    const orgId = principal.organizationId!;
    const invoice = await this.prisma.supplierInvoice.findFirst({
      where: { id: invoiceId, organizationId: orgId },
      include: {
        location: true,
        lines: { include: { allocations: { include: { fuelDelivery: { include: { location: true } } } } } },
      },
    });
    if (!invoice) throw new NotFoundException({ code: ERROR_CODES.RESOURCE_NOT_FOUND, message: "Invoice not found" });
    const existing = await this.prisma.fuelReconciliation.findMany({
      where: { organizationId: orgId, supplierInvoiceId: invoice.id },
    });

    const statuses: FuelAuditStatus[] = [];
    for (const line of invoice.lines) {
      const prior = existing.find((r) => evidenceOf(r.evidence).invoiceLineId === line.id) ?? null;
      if (prior && REVIEWED.has(prior.status)) {
        statuses.push(prior.status);
        continue;
      }
      const delivery = line.allocations[0]?.fuelDelivery ?? null;
      const locationId = delivery?.locationId ?? invoice.locationId;
      if (!locationId) continue;
      const timeZone = delivery?.location.timezone ?? invoice.location?.timezone ?? "America/Chicago";
      const deliveryDate = delivery ? businessDate(delivery.deliveryTimestamp, timeZone) : null;
      const supplierId = delivery?.supplierId ?? invoice.supplierId ?? null;

      const prices = deliveryDate
        ? await this.dayPricesAround({ orgId, grade: line.fuelGrade, supplierId, locationId, deliveryDate })
        : new Map<string, { notice: { id: string; quotedUnitPrice: Prisma.Decimal; sourceName: string | null; sourceUrl: string | null }; score: number }>();
      const enteredPrice = delivery?.quotedUnitPrice ? fixed4(delivery.quotedUnitPrice.toString()) : null;
      const listed = deliveryDate ? (prices.get(deliveryDate)?.notice ?? null) : null;
      const deliveryDayPrice = enteredPrice ?? (listed ? fixed4(listed.quotedUnitPrice.toString()) : null);
      const dayPriceSource = enteredPrice
        ? { kind: "entered_with_delivery", name: null, url: null }
        : listed
          ? { kind: "day_price_list", name: listed.sourceName, url: listed.sourceUrl }
          : null;

      const contract =
        delivery && supplierId
          ? await this.prisma.supplierContract.findFirst({
              where: {
                organizationId: orgId,
                supplierId,
                status: "active",
                pricingBasis: "delivery_date",
                effectiveFrom: { lte: delivery.deliveryTimestamp },
                OR: [{ effectiveTo: null }, { effectiveTo: { gte: delivery.deliveryTimestamp } }],
              },
              orderBy: { effectiveFrom: "desc" },
            })
          : null;

      const result = checkFuelInvoiceLine({
        deliveredGallons: delivery ? receiptComparison((evidenceOf(delivery.customFields).receipt ?? null) as ReceiptMeasurement | null, line.invoicedQuantity.toString()).received : null,
        deliveryDayPrice,
        invoicedGallons: line.invoicedQuantity.toString(),
        invoicedUnitPrice: line.invoicedUnitPrice.toString(),
        tolerancePerGallon: contract ? contract.toleranceCentsPerGal.toString() : DEFAULT_TOLERANCE,
      });

      const dayPrices: DayPrice[] = [...prices.entries()].map(([date, v]) => ({ date, price: fixed4(v.notice.quotedUnitPrice.toString()) }));
      if (deliveryDate && enteredPrice) {
        const i = dayPrices.findIndex((p) => p.date === deliveryDate);
        if (i >= 0) dayPrices.splice(i, 1);
        dayPrices.push({ date: deliveryDate, price: enteredPrice });
      }
      const priceDateMatch =
        deliveryDate && dayPrices.length > 0
          ? findPriceDateMatch({ invoicedUnitPrice: line.invoicedUnitPrice.toString(), deliveryDate, dayPrices })
          : null;

      const status: FuelAuditStatus =
        result.outcome === "no_delivery"
          ? "needs_review"
          : result.outcome === "no_day_price"
            ? "awaiting_price"
            : result.outcome === "overcharged"
              ? contract
                ? "discrepancy_verified"
                : "flagged_unverified"
              : "matched";
      const over = result.outcome === "overcharged" ? result.totalDifference : ZERO;
      const explanation = explainCheck({
        grade: line.fuelGrade,
        outcome: result.outcome,
        result,
        deliveryDate,
        deliveryDayPrice,
        invoicedUnitPrice: line.invoicedUnitPrice.toString(),
        priceDateMatch,
      });

      const data = {
        locationId,
        fuelDeliveryId: delivery?.id ?? null,
        contractId: contract?.id ?? null,
        priceNoticeId: !enteredPrice && listed ? listed.id : null,
        status,
        expectedUnitPrice: deliveryDayPrice,
        quotedUnitPrice: enteredPrice,
        invoicedUnitPrice: line.invoicedUnitPrice.toString(),
        deliveredQuantity: delivery ? delivery.quantityGallons.toString() : null,
        invoicedQuantity: line.invoicedQuantity.toString(),
        quoteVarianceAmount: ZERO,
        priceVarianceAmount: result.priceDifferenceAmount,
        quantityVarianceAmount: result.gallonDifferenceAmount,
        feesVarianceAmount: ZERO,
        potentialExposureAmount: over,
        verifiedDiscrepancyAmount: contract ? over : ZERO,
        evidence: {
          invoiceLineId: line.id,
          grade: line.fuelGrade,
          outcome: result.outcome,
          ticket: delivery?.bolReference ?? null,
          invoiceNumber: invoice.invoiceNumber,
          deliveryDate,
          invoiceDate: invoice.invoiceDate.toISOString().slice(0, 10),
          dayPriceSource,
          priceDateMatch,
          pricePerGallonDifference: result.pricePerGallonDifference,
          gallonDifference: result.gallonDifference,
          totalDifference: result.totalDifference,
          contractCode: contract?.contractCode ?? null,
          explanation,
          basisNote: contract
            ? `Contract ${contract.contractCode} prices fuel on the delivery date.`
            : "Compared with the delivery-day price. The owner confirms before it counts as an overcharge.",
        } as Prisma.InputJsonValue,
      };

      const rec = prior
        ? await this.prisma.fuelReconciliation.update({ where: { id: prior.id }, data })
        : await this.prisma.fuelReconciliation.create({
            data: { organizationId: orgId, supplierInvoiceId: invoice.id, ...data },
          });
      statuses.push(status);

      const openTask = await this.prisma.taskItem.findFirst({
        where: { organizationId: orgId, targetType: "fuel_reconciliation", targetId: rec.id, status: { in: ["open", "in_progress"] } },
      });
      // Differences are displayed in the board. Do not generate urgent tasks.
      if (openTask) await this.prisma.taskItem.update({ where: { id: openTask.id }, data: { status: "resolved" } });

    }

    const worst: FuelAuditStatus = (
      ["discrepancy_verified", "flagged_unverified", "disputed", "credit_requested", "awaiting_price", "needs_review", "resolved", "credit_received", "matched"] as FuelAuditStatus[]
    ).find((s) => statuses.includes(s)) ?? "needs_review";
    await this.prisma.supplierInvoice.update({ where: { id: invoice.id }, data: { status: worst } });
    return worst;
  }

  async saveReceipt(principal: AuthenticatedPrincipal, id: string, input: ReceiptMeasurement) {
    const row = await this.prisma.fuelDelivery.findFirst({ where: { id, organizationId: principal.organizationId! } });
    if (!row) throw new NotFoundException("Delivery not found");
    this.assertLocation(principal, row.locationId);
    receiptComparison(input, null);
    if (input.confirmed && (input.basis === "unknown" || !input.source.trim())) throw new BadRequestException("Confirm the volume basis and source");
    const updated = await this.prisma.fuelDelivery.update({
      where: { id }, data: { customFields: { ...evidenceOf(row.customFields), receipt: { ...input, recordedBy: principal.userId, recordedAt: new Date().toISOString() } } as Prisma.InputJsonValue },
    });
    await this.audit.record({ organizationId: principal.organizationId!, actorUserId: principal.userId, action: "fuel.receipt.corrected", targetType: "fuel_delivery", targetId: id, correlationId: principal.correlationId, metadata: { before: evidenceOf(row.customFields).receipt ?? null, after: input } });
    const allocations = await this.prisma.deliveryInvoiceAllocation.findMany({where:{organizationId:principal.organizationId!,fuelDeliveryId:id},include:{invoiceLine:true}});
    for (const invoiceId of new Set(allocations.map(a=>a.invoiceLine.supplierInvoiceId))) await this.runChecks(principal,invoiceId);
    return updated;
  }

  async getInvoice(principal: AuthenticatedPrincipal, invoiceId: string) {
    const orgId = principal.organizationId!;
    const invoice = await this.prisma.supplierInvoice.findFirst({
      where: { id: invoiceId, organizationId: orgId },
      include: {
        supplier: { select: { id: true, name: true } },
        location: { select: { id: true, code: true, name: true } },
        lines: { include: { allocations: { include: { fuelDelivery: true } } } },
        reconciliations: true,
      },
    });
    if (!invoice) throw new NotFoundException({ code: ERROR_CODES.RESOURCE_NOT_FOUND, message: "Invoice not found" });
    if (invoice.locationId) this.assertLocation(principal, invoice.locationId);
    return {
      id: invoice.id,
      invoiceNumber: invoice.invoiceNumber,
      invoiceDate: invoice.invoiceDate.toISOString().slice(0, 10),
      dueDate: invoice.dueDate ? invoice.dueDate.toISOString().slice(0, 10) : null,
      total: invoice.invoiceTotal.toString(),
      status: invoice.status,
      supplier: invoice.supplier,
      location: invoice.location,
      lines: invoice.lines.map((line) => {
        const rec = invoice.reconciliations.find((r) => evidenceOf(r.evidence).invoiceLineId === line.id) ?? null;
        const ev = rec ? evidenceOf(rec.evidence) : {};
        const delivery = line.allocations[0]?.fuelDelivery ?? null;
        return {
          id: line.id,
          grade: line.fuelGrade,
          gallons: line.invoicedQuantity.toString(),
          unitPrice: line.invoicedUnitPrice.toString(),
          amount: line.lineSubtotal.toString(),
          delivery: delivery
            ? { id: delivery.id, ticket: delivery.bolReference, gallons: delivery.quantityGallons.toString(), deliveredAt: delivery.deliveryTimestamp.toISOString() }
            : null,
          check: rec
            ? {
                id: rec.id,
                status: rec.status,
                state: stateFor(rec.status, typeof ev.outcome === "string" ? ev.outcome : null),
                difference: typeof ev.totalDifference === "string" ? ev.totalDifference : ZERO,
                explanation: typeof ev.explanation === "string" ? ev.explanation : "",
              }
            : null,
        };
      }),
    };
  }

  // ---------------------------------------------------------------- the board

  async board(principal: AuthenticatedPrincipal, query: { locationId?: string; from?: string; to?: string }) {
    const orgId = principal.organizationId!;
    if (query.locationId) this.assertLocation(principal, query.locationId);
    const to = query.to && /^\d{4}-\d{2}-\d{2}$/.test(query.to) ? query.to : new Date().toISOString().slice(0, 10);
    const from = query.from && /^\d{4}-\d{2}-\d{2}$/.test(query.from) ? query.from : addDays(to, -60);
    const range = { gte: new Date(`${addDays(from, -1)}T12:00:00.000Z`), lte: new Date(`${addDays(to, 1)}T12:00:00.000Z`) };
    const scope = query.locationId ? { locationId: query.locationId } : this.locationScope(principal);

    const deliveries = await this.prisma.fuelDelivery.findMany({
      where: { organizationId: orgId, ...scope, deliveryTimestamp: range },
      include: {
        location: { select: { id: true, code: true, name: true, timezone: true } },
        supplier: { select: { id: true, name: true } },
        allocations: { include: { invoiceLine: { include: { invoice: { select: { id: true, invoiceNumber: true, invoiceDate: true } } } } } },
        reconciliations: { orderBy: { updatedAt: "desc" } },
      },
      orderBy: { deliveryTimestamp: "desc" },
      take: 1000,
    });

    const priceIds = deliveries.flatMap((d) => d.reconciliations.map((r) => r.priceNoticeId)).filter((x): x is string => Boolean(x));
    const notices = priceIds.length
      ? await this.prisma.priceNotice.findMany({ where: { organizationId: orgId, id: { in: priceIds } } })
      : [];

    const lineFrom = (
      d: (typeof deliveries)[number] | null,
      invoiceLine: { id: string; invoicedQuantity: Prisma.Decimal; invoicedUnitPrice: Prisma.Decimal; lineSubtotal: Prisma.Decimal; fuelGrade: string; invoice: { id: string; invoiceNumber: string; invoiceDate: Date } } | null,
      rec: { id: string; status: FuelAuditStatus; evidence: Prisma.JsonValue; expectedUnitPrice: Prisma.Decimal | null; priceNoticeId: string | null; recoveredCreditAmount: Prisma.Decimal; verifiedDiscrepancyAmount: Prisma.Decimal; potentialExposureAmount: Prisma.Decimal } | null,
    ) => {
      const ev = rec ? evidenceOf(rec.evidence) : {};
      const outcome = typeof ev.outcome === "string" ? ev.outcome : null;
      const notice = rec?.priceNoticeId ? notices.find((n) => n.id === rec.priceNoticeId) : undefined;
      const dayPrice = d?.quotedUnitPrice?.toString() ?? rec?.expectedUnitPrice?.toString() ?? null;
      const state: LineState = rec ? stateFor(rec.status, outcome) : invoiceLine ? "needs_review" : "waiting_for_invoice";
      return {
        deliveryId: d?.id ?? null,
        grade: d?.fuelGrade ?? invoiceLine?.fuelGrade ?? "",
        deliveredGallons: d?.quantityGallons.toString() ?? null,
        receipt: d ? evidenceOf(d.customFields).receipt ?? null : null,
        receiptComparison: receiptComparison(d ? (evidenceOf(d.customFields).receipt ?? null) as ReceiptMeasurement | null : null, invoiceLine?.invoicedQuantity.toString() ?? null),
        dayPrice,
        dayPriceSource: d?.quotedUnitPrice
          ? { kind: "entered_with_delivery", name: null, url: null }
          : notice
            ? { kind: "day_price_list", name: notice.sourceName, url: notice.sourceUrl }
            : null,
        invoice: invoiceLine
          ? {
              id: invoiceLine.invoice.id,
              number: invoiceLine.invoice.invoiceNumber,
              date: invoiceLine.invoice.invoiceDate.toISOString().slice(0, 10),
              lineId: invoiceLine.id,
              gallons: invoiceLine.invoicedQuantity.toString(),
              unitPrice: invoiceLine.invoicedUnitPrice.toString(),
              amount: invoiceLine.lineSubtotal.toString(),
            }
          : null,
        check: rec
          ? {
              id: rec.id,
              status: rec.status,
              outcome,
              difference: typeof ev.totalDifference === "string" ? ev.totalDifference : ZERO,
              pricePerGallonDifference: typeof ev.pricePerGallonDifference === "string" ? ev.pricePerGallonDifference : ZERO,
              gallonDifference: typeof ev.gallonDifference === "string" ? ev.gallonDifference : ZERO,
              priceDateMatch: (ev.priceDateMatch ?? null) as PriceDateMatch | null,
              explanation: typeof ev.explanation === "string" ? ev.explanation : "",
              possibleOvercharge: rec.potentialExposureAmount.toString(),
              confirmedOvercharge: rec.verifiedDiscrepancyAmount.toString(),
              recovered: rec.recoveredCreditAmount.toString(),
            }
          : null,
        state,
      };
    };
    type Line = ReturnType<typeof lineFrom>;

    const loads = new Map<
      string,
      {
        key: string;
        ticket: string | null;
        ticketDocumentId: string | null;
        location: { id: string; code: string; name: string };
        supplier: { id: string; name: string } | null;
        deliveredAt: string | null;
        deliveryDate: string | null;
        lines: Line[];
      }
    >();
    for (const d of deliveries) {
      const key = `${d.locationId}:${d.bolReference}`;
      const alloc = d.allocations[0] ?? null;
      const rec =
        d.reconciliations.find((r) => alloc && evidenceOf(r.evidence).invoiceLineId === alloc.invoiceLineId) ??
        d.reconciliations[0] ??
        null;
      const line = lineFrom(d, alloc?.invoiceLine ?? null, rec);
      const load = loads.get(key) ?? {
        key,
        ticket: d.bolReference,
        ticketDocumentId: null as string | null,
        location: { id: d.location.id, code: d.location.code, name: d.location.name },
        supplier: d.supplier,
        deliveredAt: d.deliveryTimestamp.toISOString(),
        deliveryDate: businessDate(d.deliveryTimestamp, d.location.timezone),
        lines: [],
      };
      const photo = evidenceOf(d.customFields).sourceDocumentId;
      if (!load.ticketDocumentId && typeof photo === "string") load.ticketDocumentId = photo;
      load.lines.push(line);
      loads.set(key, load);
    }

    // Invoice lines with no delivery logged.
    const loose = await this.prisma.invoiceLine.findMany({
      where: {
        organizationId: orgId,
        allocations: { none: {} },
        invoice: {
          invoiceDate: range,
          ...(query.locationId
            ? { locationId: query.locationId }
            : principal.allowedLocationIds === "ALL"
              ? {}
              : { locationId: { in: principal.allowedLocationIds } }),
        },
      },
      include: {
        invoice: {
          include: {
            location: { select: { id: true, code: true, name: true } },
            supplier: { select: { id: true, name: true } },
            reconciliations: true,
          },
        },
      },
      take: 500,
    });
    for (const il of loose) {
      if (!il.invoice.location) continue;
      const key = `invoice:${il.invoice.id}`;
      const rec = il.invoice.reconciliations.find((r) => evidenceOf(r.evidence).invoiceLineId === il.id) ?? null;
      const custom = evidenceOf(il.invoice.customFields);
      const load = loads.get(key) ?? {
        key,
        ticket: typeof custom.ticket === "string" ? custom.ticket : null,
        ticketDocumentId: null,
        location: il.invoice.location,
        supplier: il.invoice.supplier,
        deliveredAt: null,
        deliveryDate: typeof custom.deliveryDate === "string" ? custom.deliveryDate : null,
        lines: [],
      };
      load.lines.push(lineFrom(null, { ...il, invoice: il.invoice }, rec));
      loads.set(key, load);
    }

    const rows = [...loads.values()].map((l) => {
      const state = worstState(l.lines.map((x) => x.state));
      const possible = addAmounts(l.lines.filter((x) => x.state === "possible_overcharge").map((x) => x.check?.difference ?? ZERO));
      return {
        ...l,
        state,
        invoiceNumbers: [...new Set(l.lines.map((x) => x.invoice?.number).filter((x): x is string => Boolean(x)))],
        totalGallons: addAmounts(l.lines.map((x) => x.deliveredGallons)),
        possibleOvercharge: possible,
      };
    });
    rows.sort((a, b) => {
      const sa = STATE_ORDER.indexOf(a.state);
      const sb = STATE_ORDER.indexOf(b.state);
      const urgentA = sa <= STATE_ORDER.indexOf("needs_review") ? 0 : 1;
      const urgentB = sb <= STATE_ORDER.indexOf("needs_review") ? 0 : 1;
      if (urgentA !== urgentB) return urgentA - urgentB;
      return (b.deliveredAt ?? b.deliveryDate ?? "").localeCompare(a.deliveredAt ?? a.deliveryDate ?? "");
    });

    const allLines = rows.flatMap((r) => r.lines);
    return {
      from,
      to,
      summary: {
        loads: rows.length,
        waitingForInvoice: rows.filter((r) => r.lines.every((x) => x.state === "waiting_for_invoice")).length,
        possibleOverchargeCount: allLines.filter((x) => x.state === "possible_overcharge").length,
        possibleOverchargeAmount: addAmounts(allLines.filter((x) => x.state === "possible_overcharge").map((x) => x.check?.difference ?? ZERO)),
        confirmedOverchargeAmount: addAmounts(
          allLines
            .filter((x) => ["overcharge_confirmed", "disputed", "credit_requested"].includes(x.state))
            .map((x) => x.check?.confirmedOvercharge && x.check.confirmedOvercharge !== ZERO ? x.check.confirmedOvercharge : x.check?.possibleOvercharge ?? ZERO),
        ),
        recoveredAmount: addAmounts(allLines.map((x) => x.check?.recovered ?? ZERO)),
        needsDayPrice: allLines.filter((x) => x.state === "needs_day_price").length,
        noDelivery: allLines.filter((x) => x.state === "no_delivery").length,
        matches: allLines.filter((x) => x.state === "matches").length,
      },
      loads: rows,
    };
  }

  // --------------------------------------------------------------- day prices

  async listDayPrices(principal: AuthenticatedPrincipal, query: { from?: string; to?: string }) {
    const orgId = principal.organizationId!;
    const to = query.to && /^\d{4}-\d{2}-\d{2}$/.test(query.to) ? query.to : new Date().toISOString().slice(0, 10);
    const from = query.from && /^\d{4}-\d{2}-\d{2}$/.test(query.from) ? query.from : addDays(to, -45);
    const rows = await this.prisma.priceNotice.findMany({
      where: {
        organizationId: orgId,
        effectiveDate: { gte: new Date(`${from}T00:00:00.000Z`), lte: new Date(`${to}T23:59:59.999Z`) },
        ...(principal.allowedLocationIds === "ALL"
          ? {}
          : { OR: [{ locationId: null }, { locationId: { in: principal.allowedLocationIds } }] }),
      },
      include: {
        supplier: { select: { id: true, name: true } },
        location: { select: { id: true, code: true, name: true } },
        reconciliations: { select: { id: true }, take: 1 },
      },
      orderBy: [{ effectiveDate: "desc" }, { createdAt: "desc" }],
      take: 2000,
    });
    return {
      from,
      to,
      prices: rows.map((r) => ({
        id: r.id,
        date: noticeDate(r.effectiveDate),
        grade: normalizeFuelGrade(r.fuelGrade),
        price: r.quotedUnitPrice.toString(),
        supplier: r.supplier,
        location: r.location,
        sourceName: r.sourceName,
        sourceUrl: r.sourceUrl,
        note: r.notes,
        usedByCheck: r.reconciliations.length > 0,
        createdAt: r.createdAt.toISOString(),
      })),
    };
  }

  async addDayPrices(principal: AuthenticatedPrincipal, input: DayPriceInput) {
    const orgId = principal.organizationId!;
    if (!/^\d{4}-\d{2}-\d{2}$/.test(input.date)) {
      throw new BadRequestException({ code: ERROR_CODES.VALIDATION_FAILED, message: "Pick the date of the price" });
    }
    if (daysBetween(new Date().toISOString().slice(0, 10), input.date) > 1) {
      throw new BadRequestException({ code: ERROR_CODES.VALIDATION_FAILED, message: "The date is in the future" });
    }
    if (input.locationId) await this.getLocation(principal, input.locationId);
    const sourceUrl = input.sourceUrl?.trim() || null;
    if (sourceUrl && !/^https?:\/\//i.test(sourceUrl)) {
      throw new BadRequestException({ code: ERROR_CODES.VALIDATION_FAILED, message: "The link must start with http:// or https://" });
    }
    const entries = input.entries
      .map((e) => ({ grade: normalizeFuelGrade(e.grade), price: cleanAmount(e.price) }))
      .filter((e) => e.grade && e.price);
    if (entries.length === 0) {
      throw new BadRequestException({ code: ERROR_CODES.VALIDATION_FAILED, message: "Enter at least one grade and price" });
    }
    for (const e of entries) {
      if (parseDecimalScaled(e.price!, 6) <= 0n || parseDecimalScaled(e.price!, 6) > parseDecimalScaled("20", 6)) {
        throw new BadRequestException({ code: ERROR_CODES.VALIDATION_FAILED, message: `${e.grade}: the price per gallon looks wrong` });
      }
    }
    const supplier = await this.resolveSupplier(this.prisma, orgId, input.supplierId, input.supplierName);
    const created = [];
    for (const e of entries) {
      created.push(
        await this.prisma.priceNotice.create({
          data: {
            organizationId: orgId,
            supplierId: supplier?.id ?? null,
            locationId: input.locationId ?? null,
            effectiveDate: dateOnlyToInstant(input.date),
            fuelGrade: e.grade,
            quotedUnitPrice: e.price!,
            sourceName: input.sourceName?.trim().slice(0, 120) || null,
            sourceUrl: sourceUrl?.slice(0, 500) ?? null,
            notes: input.note?.trim().slice(0, 500) || null,
            createdByUserId: principal.userId,
          },
        }),
      );
    }
    await this.audit.record({
      organizationId: orgId,
      actorUserId: principal.userId,
      action: "fuel.day_price.added",
      targetType: "price_notice",
      targetId: created[0]!.id,
      correlationId: principal.correlationId,
      metadata: { date: input.date, grades: entries.map((e) => e.grade), sourceName: input.sourceName ?? null },
    });

    // Checks that were waiting for a price, or that can now name the day the invoice price came from.
    const waiting = await this.prisma.fuelReconciliation.findMany({
      where: {
        organizationId: orgId,
        status: { in: ["awaiting_price", "flagged_unverified", "matched"] },
        supplierInvoiceId: { not: null },
        updatedAt: { gte: new Date(Date.now() - 120 * 86_400_000) },
        ...(input.locationId ? { locationId: input.locationId } : {}),
      },
      select: { supplierInvoiceId: true, evidence: true },
      take: 500,
    });
    const invoiceIds = new Set<string>();
    for (const w of waiting) {
      const ev = evidenceOf(w.evidence);
      const d = typeof ev.deliveryDate === "string" ? ev.deliveryDate : null;
      if (!d || !entries.some((e) => sameFuelGrade(e.grade, typeof ev.grade === "string" ? ev.grade : ""))) continue;
      const gap = daysBetween(d, input.date);
      if (gap >= -3 && gap <= 14 && w.supplierInvoiceId) invoiceIds.add(w.supplierInvoiceId);
    }
    for (const id of [...invoiceIds].slice(0, 50)) await this.runChecks(principal, id);

    return { saved: created.length, recheckedInvoices: Math.min(invoiceIds.size, 50) };
  }

  async deleteDayPrice(principal: AuthenticatedPrincipal, id: string) {
    const orgId = principal.organizationId!;
    const row = await this.prisma.priceNotice.findFirst({ where: { id, organizationId: orgId }, include: { reconciliations: { select: { id: true }, take: 1 } } });
    if (!row) throw new NotFoundException({ code: ERROR_CODES.RESOURCE_NOT_FOUND, message: "Price not found" });
    if (row.locationId) this.assertLocation(principal, row.locationId);
    if (row.reconciliations.length > 0) {
      throw new ConflictException({
        code: ERROR_CODES.CONFLICT_VERSION_MISMATCH,
        message: "A fuel check used this price. Add the right price for the same day instead. The newest entry is used.",
      });
    }
    await this.prisma.priceNotice.delete({ where: { id: row.id } });
    await this.audit.record({
      organizationId: orgId,
      actorUserId: principal.userId,
      action: "fuel.day_price.deleted",
      targetType: "price_notice",
      targetId: row.id,
      correlationId: principal.correlationId,
      metadata: { date: noticeDate(row.effectiveDate), grade: row.fuelGrade, price: row.quotedUnitPrice.toString() },
    });
    return { deleted: true };
  }
}
