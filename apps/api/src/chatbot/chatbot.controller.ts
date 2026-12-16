import {
  BadRequestException,
  Body,
  Controller,
  ForbiddenException,
  Get,
  Inject,
  Post,
} from "@nestjs/common";
import { ApiBearerAuth, ApiTags } from "@nestjs/swagger";
import { askOpenAIWithContext, openAIConfigured } from "@businessos/integrations";
import { businessDate, computeInventoryBalance, formatDecimalScaled, normalizeFuelGrade, parseDecimalScaled } from "@businessos/business-rules";
import { ERROR_CODES, PERMISSIONS, roleHasPermission, type Permission } from "@businessos/shared";
import type { Prisma } from "@prisma/client";
import { z } from "zod";
import { AuditService } from "../common/audit.service.js";
import type { AuthenticatedPrincipal } from "../common/auth.types.js";
import { CurrentPrincipal, RequirePermissions, RequireTenantScope } from "../common/decorators.js";
import { formatMoney, formatPrice } from "../fuel/fuel-flow.service.js";
import { PrismaService } from "../prisma/prisma.service.js";
import { addDays, gallons, plural, readRange, readStore, readTopics, shortDate, TZ, type DateRange, type Topic } from "./chatbot-reading.js";

const chatbotQuerySchema = z.object({
  question: z.string().trim().min(1).max(4000),
  targetOrganizationId: z.string().uuid().optional(),
  locationId: z.string().uuid().optional(),
});

interface ChatbotCitation {
  recordType: string;
  recordId: string;
  summary: string;
}

/** One line of an answer that opens a screen when clicked. */
interface ChatItem {
  text: string;
  tab: "overview" | "review" | "vault" | "fuel" | "inventory" | "ocr" | "workforce";
  recordId?: string;
  tone?: "alert" | "warn" | "ok";
}

interface Section {
  heading: string;
  lines: string[];
  items: ChatItem[];
  citations: ChatbotCitation[];
  suggestions: string[];
}

const TOPIC_PERMISSION: Record<Topic, Permission | null> = {
  overcharge: PERMISSIONS.FUEL_READ,
  waiting: PERMISSIONS.FUEL_READ,
  deliveries: PERMISSIONS.FUEL_READ,
  dayPrices: PERMISSIONS.FUEL_READ,
  bills: PERMISSIONS.DOCUMENT_READ,
  stock: PERMISSIONS.INVENTORY_READ,
  inbox: PERMISSIONS.DOCUMENT_READ,
  ocr: PERMISSIONS.DOCUMENT_READ,
  staff: PERMISSIONS.WORKFORCE_READ_ALL,
  overview: null,
  help: null,
};

/**
 * Requests to change money, prices, people or settings. The assistant only reads.
 * A question about such a change ("which invoices did I approve?") is still answered.
 */
const ACTION_REQUEST =
  /\b(please\s+)?(approve|post|pay|delete|remove|terminate|fire|transfer|send|wire|refund|dispute|change|modify|update|set|cancel|void)\s+(the\s+|this\s+|that\s+|all\s+|an?\s+)?(delivery|deliveries|invoice|invoices|funds|money|payment|price|prices|employee|config|field|bill|shift|record|credit)\b|\btransfer\s+funds\b|\bcreate\s+(a\s+)?field\b/i;

@ApiTags("Assistant (read-only)")
@ApiBearerAuth()
@RequireTenantScope()
@Controller("chatbot")
export class ChatbotController {
  constructor(
    @Inject(PrismaService) private readonly prisma: PrismaService,
    @Inject(AuditService) private readonly audit: AuditService,
  ) {}

  @RequirePermissions(PERMISSIONS.ORG_READ)
  @Get("status")
  status() {
    return {
      openAIConfigured: openAIConfigured(),
      model: process.env.OPENAI_CHAT_MODEL?.trim() || process.env.DOCUMENT_EXTRACTION_MODEL?.trim() || "gpt-5.4-mini",
    };
  }

  @RequirePermissions(PERMISSIONS.ORG_READ)
  @Post("query")
  async query(@CurrentPrincipal() principal: AuthenticatedPrincipal, @Body() body: unknown) {
    const parsed = chatbotQuerySchema.safeParse(body);
    if (!parsed.success) throw new BadRequestException(parsed.error.flatten());

    const orgId = principal.organizationId!;
    const q = parsed.data.question;
    const qLower = q.toLowerCase();

    if (parsed.data.targetOrganizationId && parsed.data.targetOrganizationId !== orgId) {
      throw new ForbiddenException({ code: ERROR_CODES.FORBIDDEN_TENANT_SCOPE, message: "The assistant only reads your own company's records" });
    }
    const otherOrgs = await this.prisma.organization.findMany({ where: { id: { not: orgId } }, select: { id: true, slug: true, name: true } });
    if (otherOrgs.some((o) => qLower.includes(o.id.toLowerCase()) || qLower.includes(o.slug.toLowerCase()) || qLower.includes(o.name.toLowerCase()))) {
      throw new ForbiddenException({ code: ERROR_CODES.FORBIDDEN_TENANT_SCOPE, message: "The assistant only reads your own company's records" });
    }

    const provider = { name: "BusinessOS records", isMock: false };
    if (ACTION_REQUEST.test(q)) {
      return {
        readOnly: true,
        refusedMutation: true,
        organizationId: orgId,
        answer:
          "I can only read your records. I cannot approve, pay, change prices or edit people. Open the record and use its buttons, so a person confirms the change.",
        items: [] as ChatItem[],
        suggestions: ["What needs my attention today?", "Show possible fuel overcharges"],
        citations: [] as ChatbotCitation[],
        provider,
      };
    }

    const startedAt = Date.now();
    const today = businessDate(new Date(), TZ);
    const allLocations = await this.prisma.location.findMany({
      where: {
        organizationId: orgId,
        ...(principal.allowedLocationIds === "ALL" ? {} : { id: { in: principal.allowedLocationIds } }),
      },
      select: { id: true, code: true, name: true, timezone: true },
      orderBy: { code: "asc" },
    });
    const pickedStore = parsed.data.locationId
      ? (allLocations.find((l) => l.id === parsed.data.locationId) ?? null)
      : readStore(q, allLocations);
    const scopeIds = pickedStore ? [pickedStore.id] : allLocations.map((l) => l.id);
    const range = readRange(q, today);
    const can = (p: Permission | null) => p === null || principal.isPlatformAdmin || Boolean(principal.role && roleHasPermission(principal.role, p));

    let topics = readTopics(q);
    const blocked = topics.filter((t) => !can(TOPIC_PERMISSION[t]));
    topics = topics.filter((t) => can(TOPIC_PERMISSION[t]));
    if (topics.length === 0) topics = ["help"];

    const ctx: Ctx = { orgId, principal, scopeIds, range, today, locations: allLocations, store: pickedStore };
    const sections: Section[] = [];
    for (const topic of topics.slice(0, 4)) {
      const section = await this.answer(topic, ctx, can);
      if (section) sections.push(section);
    }

    const scopeNote = pickedStore ? `${pickedStore.code} ${pickedStore.name}` : null;
    const rangeMatters = range && topics.some((t) => t !== "overview" && t !== "help");
    const intro = [scopeNote ? `For ${scopeNote}` : null, rangeMatters ? `${scopeNote ? "" : "For "}${range.label}` : null].filter(Boolean).join(", ");
    const parts: string[] = [];
    if (intro) parts.push(`${intro}:`);
    for (const s of sections) {
      parts.push(sections.length > 1 ? `${s.heading}\n${s.lines.join("\n")}` : s.lines.join("\n"));
    }
    if (blocked.length > 0) parts.push("Some of this is outside what your role can see.");
    const baseAnswer = parts.join("\n\n").trim() || "I did not find anything for that. Try asking about fuel, bills, stock, Receipts & OCR, Inbox or staff.";

    const items = sections.flatMap((s) => s.items).slice(0, 25);
    const citations = sections.flatMap((s) => s.citations);
    const suggestions = [...new Set(sections.flatMap((s) => s.suggestions))].slice(0, 4);

    let finalAnswer = baseAnswer;
    let finalProvider = provider;
    let usedProviderName = "businessos-records";
    let usedModelName = "rules-v2";
    let inputTokens = Math.ceil(q.length / 4);
    let outputTokens = Math.ceil(baseAnswer.length / 4);
    let latencyMs = Math.max(1, Date.now() - startedAt);

    if (openAIConfigured() && blocked.length === 0 && !topics.includes("help")) {
      const aiReply = await askOpenAIWithContext({
        question: q,
        scopeNote: intro || null,
        contextJson: JSON.stringify(
          sections.map((s) => ({ heading: s.heading, lines: s.lines, items: s.items.slice(0, 8) })),
        ).slice(0, 14_000),
      });
      if (aiReply) {
        finalAnswer = aiReply.text;
        finalProvider = { name: `ChatGPT (${aiReply.usage.model})`, isMock: false };
        usedProviderName = aiReply.usage.provider;
        usedModelName = aiReply.usage.model;
        inputTokens = aiReply.usage.inputTokens;
        outputTokens = aiReply.usage.outputTokens;
        latencyMs = aiReply.usage.latencyMs;
      }
    }

    await this.prisma.modelUsage.create({
      data: {
        organizationId: orgId,
        providerName: usedProviderName,
        modelName: usedModelName,
        operation: "chatbot_query",
        inputTokens,
        outputTokens,
        latencyMs,
        isMock: false,
      },
    });
    await this.audit.record({
      organizationId: orgId,
      actorUserId: principal.userId,
      action: "chatbot.queried",
      targetType: "organization",
      targetId: orgId,
      correlationId: principal.correlationId,
      metadata: {
        topics,
        citationCount: citations.length,
        storeCode: pickedStore?.code ?? null,
        range: range ? `${range.from}..${range.to}` : null,
        providerName: usedProviderName,
      },
    });

    return {
      readOnly: true,
      refusedMutation: false,
      organizationId: orgId,
      answer: finalAnswer,
      items,
      suggestions,
      citations,
      provider: finalProvider,
    };
  }

  private async answer(topic: Topic, ctx: Ctx, can: (p: Permission | null) => boolean): Promise<Section | null> {
    switch (topic) {
      case "overcharge":
        return this.overcharges(ctx);
      case "waiting":
        return this.waiting(ctx);
      case "deliveries":
        return this.deliveries(ctx);
      case "dayPrices":
        return this.dayPrices(ctx);
      case "bills":
        return this.bills(ctx);
      case "stock":
        return this.stock(ctx);
      case "inbox":
        return this.inbox(ctx);
      case "ocr":
        return this.ocr(ctx);
      case "staff":
        return this.staff(ctx);
      case "overview":
        return this.overview(ctx, can);
      case "help":
        return {
          heading: "What I can answer",
          lines: [
            "Ask in your own words. I read your records and never change them. For example:",
            "- Any fuel overcharges this week?",
            "- Which deliveries are still waiting for an invoice?",
            "- What was the diesel price on Dec 12?",
            "- What bills are due at store 3?",
            "- What is low on stock?",
            "- Who is working now?",
          ],
          items: [],
          citations: [],
          suggestions: ["What needs my attention today?", "Any fuel overcharges this week?"],
        };
    }
  }

  private deliveryWhere(ctx: Ctx): Prisma.FuelDeliveryWhereInput {
    return {
      organizationId: ctx.orgId,
      locationId: { in: ctx.scopeIds },
      ...(ctx.range
        ? { deliveryTimestamp: { gte: new Date(`${addDays(ctx.range.from, -1)}T12:00:00.000Z`), lte: new Date(`${addDays(ctx.range.to, 1)}T12:00:00.000Z`) } }
        : {}),
    };
  }

  private inRange(ctx: Ctx, instant: Date, timeZone: string): boolean {
    if (!ctx.range) return true;
    const d = businessDate(instant, timeZone);
    return d >= ctx.range.from && d <= ctx.range.to;
  }

  private locCode(ctx: Ctx, id: string | null): string {
    return ctx.locations.find((l) => l.id === id)?.code ?? "";
  }

  private async overcharges(ctx: Ctx): Promise<Section> {
    const recs = await this.prisma.fuelReconciliation.findMany({
      where: {
        organizationId: ctx.orgId,
        locationId: { in: ctx.scopeIds },
        status: { in: ["flagged_unverified", "discrepancy_verified", "disputed", "credit_requested", "credit_received"] },
      },
      include: { fuelDelivery: { include: { location: { select: { timezone: true } } } } },
      orderBy: { updatedAt: "desc" },
      take: 200,
    });
    const shown = recs.filter((r) => !r.fuelDelivery || this.inRange(ctx, r.fuelDelivery.deliveryTimestamp, r.fuelDelivery.location.timezone));
    const open = shown.filter((r) => r.status !== "credit_received");
    const possible = open.filter((r) => r.status === "flagged_unverified");
    const confirmed = open.filter((r) => r.status !== "flagged_unverified");
    const sum = (rows: typeof shown, pick: (r: (typeof shown)[number]) => string) => formatDecimalScaled(rows.reduce((t, r) => t + parseDecimalScaled(pick(r), 4), 0n), 4);
    const recovered = sum(shown.filter((r) => r.status === "credit_received"), (r) => r.recoveredCreditAmount.toString());

    const lines: string[] = [];
    if (open.length === 0) {
      lines.push("No fuel invoice is above the delivery-day price.");
    } else {
      if (possible.length) lines.push(`${plural(possible.length, "possible overcharge")}: ${formatMoney(sum(possible, (r) => r.potentialExposureAmount.toString()))}. Open each one and confirm it or mark it fine.`);
      if (confirmed.length) lines.push(`${plural(confirmed.length, "confirmed overcharge")} not yet credited: ${formatMoney(sum(confirmed, (r) => (r.verifiedDiscrepancyAmount.toString() !== "0" ? r.verifiedDiscrepancyAmount : r.potentialExposureAmount).toString()))}.`);
    }
    if (parseDecimalScaled(recovered, 4) > 0n) lines.push(`Credits received: ${formatMoney(recovered)}.`);

    const items: ChatItem[] = [];
    const citations: ChatbotCitation[] = [];
    for (const r of open.slice(0, 8)) {
      const ev = (r.evidence ?? {}) as Record<string, unknown>;
      const label = r.status === "flagged_unverified" ? "possible overcharge" : r.status === "discrepancy_verified" ? "confirmed overcharge" : r.status === "disputed" ? "disputed" : "credit requested";
      const text = `${this.locCode(ctx, r.locationId)}, ${ev.grade ?? "fuel"}, invoice ${ev.invoiceNumber ?? ""}: ${label} ${formatMoney(r.potentialExposureAmount.toString())}. ${typeof ev.explanation === "string" ? ev.explanation : ""}`.trim();
      lines.push(`- ${text}`);
      items.push({ text, tab: "fuel", recordId: r.id, tone: "alert" });
      citations.push({ recordType: "fuel_reconciliation", recordId: r.id, summary: text });
    }
    if (open.length > 8) lines.push(`And ${open.length - 8} more on the Fuel page.`);
    return { heading: "Fuel invoice checks", lines, items, citations, suggestions: ["Which deliveries are still waiting for an invoice?", "Show fuel deliveries this week"] };
  }

  private async waiting(ctx: Ctx): Promise<Section> {
    const rows = await this.prisma.fuelDelivery.findMany({
      where: { ...this.deliveryWhere(ctx), status: "awaiting_invoice" },
      include: { location: { select: { code: true, timezone: true } }, supplier: { select: { name: true } } },
      orderBy: { deliveryTimestamp: "asc" },
      take: 300,
    });
    const byTicket = new Map<string, typeof rows>();
    for (const r of rows) byTicket.set(`${r.locationId}:${r.bolReference}`, [...(byTicket.get(`${r.locationId}:${r.bolReference}`) ?? []), r]);
    const lines: string[] = [];
    const items: ChatItem[] = [];
    const citations: ChatbotCitation[] = [];
    if (byTicket.size === 0) {
      lines.push("Every logged delivery has an invoice.");
    } else {
      lines.push(`${plural(byTicket.size, "delivery", "deliveries")} still waiting for an invoice:`);
      for (const group of [...byTicket.values()].slice(0, 10)) {
        const first = group[0]!;
        const day = businessDate(first.deliveryTimestamp, first.location.timezone);
        const age = Math.round((Date.parse(`${ctx.today}T12:00:00Z`) - Date.parse(`${day}T12:00:00Z`)) / 86_400_000);
        const grades = group.map((g) => `${normalizeFuelGrade(g.fuelGrade)} ${gallons(g.quantityGallons.toString())} gal`).join(", ");
        const text = `Ticket ${first.bolReference} at ${first.location.code}${first.supplier ? ` from ${first.supplier.name}` : ""}, delivered ${shortDate(day)}${age > 0 ? ` (${plural(age, "day")} ago)` : ""}: ${grades}`;
        lines.push(`- ${text}`);
        items.push({ text, tab: "fuel", recordId: first.id, tone: age > 5 ? "warn" : undefined });
        for (const g of group) citations.push({ recordType: "fuel_delivery", recordId: g.id, summary: `${g.bolReference} ${g.fuelGrade} ${g.quantityGallons.toString()} gal` });
      }
      if (byTicket.size > 10) lines.push(`And ${byTicket.size - 10} more on the Fuel page.`);
    }
    return { heading: "Waiting for an invoice", lines, items, citations, suggestions: ["Any fuel overcharges this week?"] };
  }

  private async deliveries(ctx: Ctx): Promise<Section> {
    const range = ctx.range ?? { from: addDays(ctx.today, -6), to: ctx.today, label: "the last 7 days" };
    const rows = await this.prisma.fuelDelivery.findMany({
      where: { ...this.deliveryWhere({ ...ctx, range }) },
      include: { location: { select: { code: true, timezone: true } } },
      take: 2000,
    });
    const shown = rows.filter((r) => this.inRange({ ...ctx, range }, r.deliveryTimestamp, r.location.timezone));
    const tickets = new Set(shown.map((r) => `${r.locationId}:${r.bolReference}`));
    const byGrade = new Map<string, number>();
    const byStore = new Map<string, number>();
    for (const r of shown) {
      const g = normalizeFuelGrade(r.fuelGrade);
      byGrade.set(g, (byGrade.get(g) ?? 0) + Number(r.quantityGallons.toString()));
      byStore.set(r.location.code, (byStore.get(r.location.code) ?? 0) + Number(r.quantityGallons.toString()));
    }
    const total = [...byGrade.values()].reduce((a, b) => a + b, 0);
    const lines: string[] = [];
    if (tickets.size === 0) {
      lines.push(`No fuel deliveries logged for ${range.label}.`);
    } else {
      lines.push(`${plural(tickets.size, "delivery", "deliveries")} in ${range.label}, ${gallons(total)} gallons in total.`);
      lines.push(`By grade: ${[...byGrade.entries()].sort((a, b) => b[1] - a[1]).map(([g, n]) => `${g} ${gallons(n)}`).join(", ")}.`);
      if (!ctx.store && byStore.size > 1) {
        lines.push(`By store: ${[...byStore.entries()].sort((a, b) => b[1] - a[1]).slice(0, 10).map(([s, n]) => `${s} ${gallons(n)}`).join(", ")}.`);
      }
    }
    return {
      heading: "Fuel deliveries",
      lines,
      items: tickets.size ? [{ text: "Open the Fuel page", tab: "fuel" }] : [],
      citations: shown.slice(0, 20).map((r) => ({ recordType: "fuel_delivery", recordId: r.id, summary: `${r.bolReference} ${r.fuelGrade} ${r.quantityGallons.toString()} gal` })),
      suggestions: ["Which deliveries are still waiting for an invoice?", "Any fuel overcharges this week?"],
    };
  }

  private async dayPrices(ctx: Ctx): Promise<Section> {
    const range = ctx.range ?? { from: ctx.today, to: ctx.today, label: "today" };
    const rows = await this.prisma.priceNotice.findMany({
      where: {
        organizationId: ctx.orgId,
        effectiveDate: { gte: new Date(`${range.from}T00:00:00.000Z`), lte: new Date(`${range.to}T23:59:59.999Z`) },
        OR: [{ locationId: null }, { locationId: { in: ctx.scopeIds } }],
      },
      include: { supplier: { select: { name: true } }, location: { select: { code: true } } },
      orderBy: [{ effectiveDate: "asc" }, { createdAt: "desc" }],
      take: 200,
    });
    const lines: string[] = [];
    if (rows.length === 0) {
      lines.push(`No day price is saved for ${range.label}. Add it on Fuel, under Day prices, so invoices for that day can be checked.`);
    } else {
      const seen = new Set<string>();
      for (const r of rows) {
        const date = r.effectiveDate.toISOString().slice(0, 10);
        const key = `${date}:${normalizeFuelGrade(r.fuelGrade)}:${r.supplierId ?? ""}:${r.locationId ?? ""}`;
        if (seen.has(key)) continue;
        seen.add(key);
        const who = [r.supplier?.name, r.location?.code].filter(Boolean).join(", ");
        lines.push(`- ${shortDate(date)}, ${normalizeFuelGrade(r.fuelGrade)}: ${formatPrice(r.quotedUnitPrice.toString())} a gallon${who ? ` (${who})` : ""}${r.sourceName ? `, from ${r.sourceName}` : ""}`);
      }
    }
    return {
      heading: "Day prices",
      lines,
      items: [{ text: "Open Day prices", tab: "fuel" }],
      citations: rows.slice(0, 20).map((r) => ({ recordType: "price_notice", recordId: r.id, summary: `${r.fuelGrade} ${r.quotedUnitPrice.toString()}` })),
      suggestions: ["Any fuel overcharges this week?"],
    };
  }

  private async bills(ctx: Ctx): Promise<Section> {
    const horizon = ctx.range ? ctx.range.to : addDays(ctx.today, 30);
    const rows = await this.prisma.obligation.findMany({
      where: {
        organizationId: ctx.orgId,
        status: { in: ["draft", "upcoming", "due", "overdue"] },
        ...(ctx.store ? { locationId: ctx.store.id } : { OR: [{ locationId: null }, { locationId: { in: ctx.scopeIds } }] }),
      },
      orderBy: [{ dueDate: "asc" }, { expiryDate: "asc" }],
      take: 300,
    });
    const dated = rows
      .map((o) => ({ o, date: (o.dueDate ?? o.expiryDate)?.toISOString().slice(0, 10) ?? null }))
      .filter((x) => x.o.status === "overdue" || !x.date || x.date <= horizon)
      .filter((x) => !ctx.range || x.o.status === "overdue" || !x.date || x.date >= ctx.range.from)
      .sort((a, b) => (a.date ?? "9999").localeCompare(b.date ?? "9999"));
    const overdue = dated.filter((x) => x.o.status === "overdue" || (x.date && x.date < ctx.today));
    const lines: string[] = [];
    const items: ChatItem[] = [];
    if (dated.length === 0) {
      lines.push(`Nothing is due or expiring ${ctx.range ? `in ${ctx.range.label}` : "in the next 30 days"}.`);
    } else {
      lines.push(`${plural(dated.length, "bill or renewal", "bills and renewals")} ${ctx.range ? `in ${ctx.range.label}` : "in the next 30 days"}${overdue.length ? `, ${overdue.length} overdue` : ""}:`);
      for (const { o, date } of dated.slice(0, 10)) {
        const when = !date ? "no date yet" : date < ctx.today ? `was due ${shortDate(date)}` : o.expiryDate && !o.dueDate ? `expires ${shortDate(date)}` : `due ${shortDate(date)}`;
        const text = `${o.title}${o.locationId ? ` (${this.locCode(ctx, o.locationId)})` : ""}: ${when}${o.amount ? `, ${formatMoney(o.amount.toString())}` : ""}`;
        lines.push(`- ${text}`);
        items.push({ text, tab: "vault", recordId: o.id, tone: date && date < ctx.today ? "alert" : undefined });
      }
      if (dated.length > 10) lines.push(`And ${dated.length - 10} more under Bills & Renewals.`);
    }
    return {
      heading: "Bills and renewals",
      lines,
      items,
      citations: dated.slice(0, 20).map(({ o }) => ({ recordType: "obligation", recordId: o.id, summary: o.title })),
      suggestions: ["What needs my attention today?"],
    };
  }

  private async stock(ctx: Ctx): Promise<Section> {
    const [rules, movements, snapshots] = await Promise.all([
      this.prisma.reorderRule.findMany({
        where: { organizationId: ctx.orgId, locationId: { in: ctx.scopeIds } },
        include: { product: { select: { name: true, sku: true } }, location: { select: { code: true, inventoryAuthorityMode: true } } },
      }),
      this.prisma.inventoryMovement.findMany({
        where: { organizationId: ctx.orgId, locationId: { in: ctx.scopeIds } },
        select: { locationId: true, productId: true, quantityDeltaEaches: true, movementType: true, occurredAtUtc: true },
      }),
      this.prisma.externalStockSnapshot.findMany({
        where: { organizationId: ctx.orgId, locationId: { in: ctx.scopeIds } },
        orderBy: { asOfUtc: "desc" },
      }),
    ]);
    const low: Array<{ text: string; productId: string }> = [];
    for (const rule of rules) {
      const moves = movements.filter((m) => m.locationId === rule.locationId && m.productId === rule.productId);
      const onHand =
        rule.location.inventoryAuthorityMode === "external_authority"
          ? (snapshots.find((s) => s.locationId === rule.locationId && s.productId === rule.productId)?.quantityEaches.toString() ?? "0")
          : computeInventoryBalance(moves.map((m) => m.quantityDeltaEaches.toString()));
      if (parseDecimalScaled(onHand, 4) > parseDecimalScaled(rule.minThresholdEaches.toString(), 4)) continue;
      const lastIn = moves.filter((m) => m.movementType === "confirmed_receipt").sort((a, b) => b.occurredAtUtc.getTime() - a.occurredAtUtc.getTime())[0];
      low.push({
        productId: rule.productId,
        text: `${rule.product.name} at ${rule.location.code}: ${gallons(onHand)} left, reorder at ${gallons(rule.minThresholdEaches.toString())}${lastIn ? `, last received ${shortDate(businessDate(lastIn.occurredAtUtc, TZ))}` : ""}`,
      });
    }
    const lines = low.length === 0 ? ["Nothing is at or below its reorder level."] : [`${plural(low.length, "product")} at or below the reorder level:`, ...low.slice(0, 10).map((l) => `- ${l.text}`)];
    if (low.length > 10) lines.push(`And ${low.length - 10} more on the Inventory page.`);
    return {
      heading: "Low stock",
      lines,
      items: low.slice(0, 10).map((l) => ({ text: l.text, tab: "inventory" as const, tone: "warn" as const })),
      citations: low.slice(0, 20).map((l) => ({ recordType: "product", recordId: l.productId, summary: l.text })),
      suggestions: ["What needs my attention today?"],
    };
  }

  private async inbox(ctx: Ctx): Promise<Section> {
    const tasks = await this.prisma.reviewTask.findMany({
      where: {
        organizationId: ctx.orgId,
        status: "pending_review",
        ...(ctx.principal.allowedLocationIds === "ALL"
          ? {}
          : { documentVersion: { document: { documentLocations: { some: { locationId: { in: ctx.scopeIds } } } } } }),
      },
      include: { documentVersion: { select: { fileName: true, createdAt: true } } },
      orderBy: { createdAt: "asc" },
      take: 100,
    });
    const word: Record<string, string> = { fuel_delivery: "fuel delivery", fuel_invoice: "fuel invoice", inventory_receipt: "stock receipt", document: "document" };
    const lines =
      tasks.length === 0
        ? ["Inbox is empty. Every upload has been checked."]
        : [
            `${plural(tasks.length, "upload")} waiting for a check in Inbox:`,
            ...tasks.slice(0, 8).map((t) => `- ${t.documentVersion.fileName} (${word[t.targetModuleKey] ?? "document"}, uploaded ${shortDate(businessDate(t.documentVersion.createdAt, TZ))})`),
          ];
    return {
      heading: "Inbox",
      lines,
      items: tasks.slice(0, 8).map((t) => ({ text: t.documentVersion.fileName, tab: "review" as const, recordId: t.id })),
      citations: tasks.slice(0, 20).map((t) => ({ recordType: "review_task", recordId: t.id, summary: t.documentVersion.fileName })),
      suggestions: ["What needs my attention today?"],
    };
  }

  private async ocr(ctx: Ctx): Promise<Section> {
    const pending = await this.prisma.ocrRecord.findMany({
      where: {
        organizationId: ctx.orgId,
        status: "pending_review",
        ...(ctx.store ? { locationId: ctx.store.id } : {}),
      },
      orderBy: { createdAt: "desc" },
      take: 25,
      select: { id: true, fileName: true, vendor: true, total: true, documentDate: true },
    });
    const lines =
      pending.length === 0
        ? ["Receipts & OCR has no unposted scans right now."]
        : [
            `${plural(pending.length, "scanned receipt")} waiting for review in Receipts & OCR:`,
            ...pending.slice(0, 8).map((r) => `- ${r.vendor || r.fileName}${r.total ? ` (${formatMoney(r.total.toString())})` : ""}${r.documentDate ? ` · ${r.documentDate}` : ""}`),
          ];
    return {
      heading: "Receipts & OCR",
      lines,
      items: pending.slice(0, 8).map((r) => ({ text: r.vendor ? `${r.vendor} (${r.fileName})` : r.fileName, tab: "ocr" as const, recordId: r.id })),
      citations: pending.slice(0, 20).map((r) => ({ recordType: "ocr_record", recordId: r.id, summary: r.fileName })),
      suggestions: ["What needs my attention today?"],
    };
  }

  private async staff(ctx: Ctx): Promise<Section> {
    const events = await this.prisma.attendanceEvent.findMany({
      where: { organizationId: ctx.orgId, locationId: { in: ctx.scopeIds }, eventTimeUtc: { gte: new Date(Date.now() - 36 * 3_600_000) } },
      include: { employee: { select: { fullName: true } }, location: { select: { code: true } } },
      orderBy: { eventTimeUtc: "desc" },
      take: 2000,
    });
    const latest = new Map<string, (typeof events)[number]>();
    for (const e of events) if (!latest.has(e.employeeId)) latest.set(e.employeeId, e);
    const on = [...latest.values()].filter((e) => e.eventType !== "clock_out");
    const time = (d: Date) => d.toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit", timeZone: TZ });
    const lines =
      on.length === 0
        ? ["Nobody is clocked in right now."]
        : [
            `${plural(on.length, "person", "people")} clocked in now:`,
            ...on.slice(0, 15).map((e) => `- ${e.employee.fullName} at ${e.location.code}${e.eventType === "break_start" ? ", on break" : ""}, since ${time(e.eventTimeUtc)}`),
          ];
    return {
      heading: "Staff on duty",
      lines,
      items: on.length ? [{ text: "Open Workforce", tab: "workforce" }] : [],
      citations: on.slice(0, 20).map((e) => ({ recordType: "attendance_event", recordId: e.id, summary: e.employee.fullName })),
      suggestions: ["What needs my attention today?"],
    };
  }

  private async overview(fullCtx: Ctx, can: (p: Permission | null) => boolean): Promise<Section> {
    // "What needs attention today" means everything still open, not only what happened today.
    const ctx: Ctx = { ...fullCtx, range: null };
    const lines: string[] = [];
    const items: ChatItem[] = [];
    const citations: ChatbotCitation[] = [];
    const add = (s: Section, max: number) => {
      lines.push(...s.lines.slice(0, max));
      items.push(...s.items.slice(0, 3));
      citations.push(...s.citations);
    };
    if (can(PERMISSIONS.FUEL_READ)) {
      add(await this.overcharges(ctx), 3);
      add(await this.waiting(ctx), 4);
    }
    if (can(PERMISSIONS.DOCUMENT_READ)) {
      add(await this.bills({ ...ctx, range: null }), 4);
      const inbox = await this.inbox(ctx);
      lines.push(inbox.lines[0]!);
      items.push(...inbox.items.slice(0, 1));
      citations.push(...inbox.citations);
    }
    if (can(PERMISSIONS.INVENTORY_READ)) add(await this.stock(ctx), 3);
    if (lines.length === 0) lines.push("Ask me about your shifts or hours.");
    return {
      heading: "Today",
      lines,
      items,
      citations,
      suggestions: ["Any fuel overcharges this week?", "What bills are due this week?", "What is low on stock?"],
    };
  }
}

interface Ctx {
  orgId: string;
  principal: AuthenticatedPrincipal;
  scopeIds: string[];
  range: DateRange | null;
  today: string;
  locations: Array<{ id: string; code: string; name: string; timezone: string }>;
  store: { id: string; code: string; name: string } | null;
}
