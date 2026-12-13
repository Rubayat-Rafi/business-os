import { BadRequestException, Body, Controller, Delete, Get, Inject, Param, Post, Query } from "@nestjs/common";
import { ApiBearerAuth, ApiTags } from "@nestjs/swagger";
import { PERMISSIONS } from "@businessos/shared";
import { z } from "zod";
import type { AuthenticatedPrincipal } from "../common/auth.types.js";
import { CurrentPrincipal, RequirePermissions, RequireTenantScope } from "../common/decorators.js";
import { FuelFlowService } from "./fuel-flow.service.js";

const amount = z.union([z.string(), z.number()]).transform((v) => String(v).trim());
const optionalAmount = z.union([z.string(), z.number(), z.null()]).optional().transform((v) => (v === null || v === undefined ? null : String(v).trim() || null));
const optionalText = (max: number) => z.string().max(max).nullable().optional();

const logDeliverySchema = z.object({
  locationId: z.string().uuid(),
  supplierId: z.string().uuid().nullable().optional(),
  supplierName: optionalText(120),
  ticket: optionalText(80),
  deliveredAt: z.string().min(8),
  lines: z.array(z.object({ grade: z.string().min(1).max(40), gallons: amount, dayPrice: optionalAmount })).min(1).max(8),
  note: optionalText(500),
  sourceDocumentId: z.string().uuid().nullable().optional(),
});

const enterInvoiceSchema = z.object({
  locationId: z.string().uuid().nullable().optional(),
  supplierId: z.string().uuid().nullable().optional(),
  supplierName: optionalText(120),
  invoiceNumber: z.string().min(1).max(80),
  invoiceDate: z.string().min(8),
  dueDate: optionalText(40),
  ticket: optionalText(80),
  deliveryDate: optionalText(40),
  lines: z
    .array(
      z.object({
        grade: z.string().min(1).max(40),
        gallons: amount,
        unitPrice: amount,
        amount: optionalAmount,
        ticket: optionalText(80),
      }),
    )
    .min(1)
    .max(12),
  taxes: optionalAmount,
  freight: optionalAmount,
  fees: optionalAmount,
  discounts: optionalAmount,
  total: optionalAmount,
  sourceDocumentId: z.string().uuid().nullable().optional(),
  isCorrectionOfId: z.string().uuid().nullable().optional(),
});

const dayPriceSchema = z.object({
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  entries: z.array(z.object({ grade: z.string().min(1).max(40), price: amount })).min(1).max(8),
  supplierId: z.string().uuid().nullable().optional(),
  supplierName: optionalText(120),
  locationId: z.string().uuid().nullable().optional(),
  sourceName: optionalText(120),
  sourceUrl: optionalText(500),
  note: optionalText(500),
});

const linkSchema = z.object({ deliveryId: z.string().uuid().nullable() });

function parse<T>(schema: z.ZodType<T, z.ZodTypeDef, unknown>, body: unknown): T {
  const parsed = schema.safeParse(body);
  if (!parsed.success) {
    const first = parsed.error.issues[0];
    throw new BadRequestException({
      message: first ? `${first.path.join(".") || "Request"}: ${first.message}` : "Request is not valid",
      issues: parsed.error.flatten(),
    });
  }
  return parsed.data;
}

@ApiTags("Fuel: deliveries, invoices and price checks")
@ApiBearerAuth()
@RequireTenantScope()
@Controller("fuel")
export class FuelFlowController {
  constructor(@Inject(FuelFlowService) private readonly flow: FuelFlowService) {}

  @RequirePermissions(PERMISSIONS.FUEL_WRITE)
  @Post("loads/:id/receipt")
  saveReceipt(@CurrentPrincipal() principal: AuthenticatedPrincipal, @Param("id") id: string, @Body() body: unknown) {
    const quantity = z.string().regex(/^\d+(?:\.\d{1,4})?$/).nullable().optional();
    return this.flow.saveReceipt(principal, id, parse(z.object({
      method: z.enum(["tank", "direct", "supplier_only"]),
      basis: z.enum(["gross", "net", "unknown"]), confirmed: z.boolean(),
      before: quantity, after: quantity, sales: quantity, measured: quantity, bolGross: quantity, bolNet: quantity,
      source: z.string().min(1).max(500), notes: z.string().max(1000).optional(),
    }).superRefine((v, ctx) => {
      if (v.confirmed && (v.method === "supplier_only" || v.basis === "unknown" || (v.method === "direct" ? !v.measured : !v.before || !v.after || !v.sales))) ctx.addIssue({ code: z.ZodIssueCode.custom, message: "Complete the measurement and confirm comparable volume basis" });
    }), body));
  }

  @RequirePermissions(PERMISSIONS.FUEL_READ)
  @Get("board")
  board(
    @CurrentPrincipal() principal: AuthenticatedPrincipal,
    @Query("locationId") locationId?: string,
    @Query("from") from?: string,
    @Query("to") to?: string,
  ) {
    return this.flow.board(principal, { locationId, from, to });
  }

  @RequirePermissions(PERMISSIONS.FUEL_DELIVERY_LOG)
  @Post("loads")
  logDelivery(@CurrentPrincipal() principal: AuthenticatedPrincipal, @Body() body: unknown) {
    return this.flow.logDelivery(principal, parse(logDeliverySchema, body));
  }

  @RequirePermissions(PERMISSIONS.FUEL_WRITE)
  @Post("invoices/enter")
  enterInvoice(@CurrentPrincipal() principal: AuthenticatedPrincipal, @Body() body: unknown) {
    return this.flow.enterInvoice(principal, parse(enterInvoiceSchema, body));
  }

  @RequirePermissions(PERMISSIONS.FUEL_READ)
  @Get("invoices/:id/check")
  getInvoice(@CurrentPrincipal() principal: AuthenticatedPrincipal, @Param("id") id: string) {
    return this.flow.getInvoice(principal, id);
  }

  @RequirePermissions(PERMISSIONS.FUEL_WRITE)
  @Post("invoices/:id/recheck")
  async recheck(@CurrentPrincipal() principal: AuthenticatedPrincipal, @Param("id") id: string) {
    await this.flow.matchAndCheck(principal, id);
    return this.flow.getInvoice(principal, id);
  }

  @RequirePermissions(PERMISSIONS.FUEL_WRITE)
  @Post("invoices/:id/lines/:lineId/link")
  link(
    @CurrentPrincipal() principal: AuthenticatedPrincipal,
    @Param("id") id: string,
    @Param("lineId") lineId: string,
    @Body() body: unknown,
  ) {
    return this.flow.linkLine(principal, id, lineId, parse(linkSchema, body).deliveryId);
  }

  @RequirePermissions(PERMISSIONS.FUEL_READ)
  @Get("day-prices")
  listDayPrices(
    @CurrentPrincipal() principal: AuthenticatedPrincipal,
    @Query("from") from?: string,
    @Query("to") to?: string,
  ) {
    return this.flow.listDayPrices(principal, { from, to });
  }

  @RequirePermissions(PERMISSIONS.FUEL_WRITE)
  @Post("day-prices")
  addDayPrices(@CurrentPrincipal() principal: AuthenticatedPrincipal, @Body() body: unknown) {
    return this.flow.addDayPrices(principal, parse(dayPriceSchema, body));
  }

  @RequirePermissions(PERMISSIONS.FUEL_WRITE)
  @Delete("day-prices/:id")
  deleteDayPrice(@CurrentPrincipal() principal: AuthenticatedPrincipal, @Param("id") id: string) {
    return this.flow.deleteDayPrice(principal, id);
  }
}
