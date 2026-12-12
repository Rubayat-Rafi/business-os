import { describe, expect, it } from "vitest";
import {
  businessDate,
  checkFuelInvoiceLine,
  daysBetween,
  findPriceDateMatch,
  normalizeFuelGrade,
  sameFuelGrade,
} from "./fuel-prices.js";

describe("normalizeFuelGrade", () => {
  it("maps the names used on tickets, invoices and price sheets to one grade", () => {
    expect(normalizeFuelGrade("Regular 87")).toBe("Regular");
    expect(normalizeFuelGrade("UNL")).toBe("Regular");
    expect(normalizeFuelGrade("unleaded")).toBe("Regular");
    expect(normalizeFuelGrade("Unleaded Plus 89")).toBe("Midgrade");
    expect(normalizeFuelGrade("Premium Unleaded 93")).toBe("Premium");
    expect(normalizeFuelGrade("ULSD")).toBe("Diesel");
    expect(normalizeFuelGrade("#2 Diesel")).toBe("Diesel");
    expect(normalizeFuelGrade("")).toBe("");
    expect(sameFuelGrade("regular", "Regular 87")).toBe(true);
    expect(sameFuelGrade("diesel", "Regular")).toBe(false);
  });
});

describe("businessDate and daysBetween", () => {
  it("uses the store's calendar day, not the UTC day", () => {
    // 11:30 pm in New Orleans on Dec 12 is already Dec 13 in UTC.
    const late = new Date("2026-12-13T05:30:00Z");
    expect(businessDate(late, "America/Chicago")).toBe("2026-12-12");
    expect(businessDate(late, "UTC")).toBe("2026-12-13");
    expect(daysBetween("2026-12-12", "2026-12-15")).toBe(3);
    expect(daysBetween("2026-12-15", "2026-12-12")).toBe(-3);
  });
});

describe("findPriceDateMatch", () => {
  const dayPrices = [
    { date: "2026-12-12", price: "2.5000" },
    { date: "2026-12-13", price: "2.6100" },
    { date: "2026-12-14", price: "2.8400" },
    { date: "2026-12-15", price: "3.0000" },
  ];

  it("names the later day whose price the invoice used", () => {
    const match = findPriceDateMatch({ invoicedUnitPrice: "3.00", deliveryDate: "2026-12-12", dayPrices });
    expect(match).toEqual({ date: "2026-12-15", daysFromDelivery: 3, price: "3.0000" });
  });

  it("prefers the delivery day when its price matches", () => {
    const match = findPriceDateMatch({
      invoicedUnitPrice: "2.50",
      deliveryDate: "2026-12-12",
      dayPrices: [...dayPrices, { date: "2026-12-20", price: "2.5000" }],
    });
    expect(match?.daysFromDelivery).toBe(0);
  });

  it("returns null when no recorded day has the billed price", () => {
    expect(findPriceDateMatch({ invoicedUnitPrice: "3.10", deliveryDate: "2026-12-12", dayPrices })).toBeNull();
  });
});

describe("checkFuelInvoiceLine", () => {
  it("finds the overcharge when the invoice uses a later day's price", () => {
    const result = checkFuelInvoiceLine({
      deliveredGallons: "2000",
      deliveryDayPrice: "2.50",
      invoicedGallons: "2000",
      invoicedUnitPrice: "3.00",
    });
    expect(result.outcome).toBe("overcharged");
    expect(result.pricePerGallonDifference).toBe("0.5000");
    expect(result.priceDifferenceAmount).toBe("1000.0000");
    expect(result.gallonDifferenceAmount).toBe("0.0000");
    expect(result.totalDifference).toBe("1000.0000");
  });

  it("splits price and gallon differences so they add up to the subtotal gap", () => {
    // Expected 2000 x 2.50 = 5000. Billed 2050 x 2.60 = 5330. Gap 330.
    const result = checkFuelInvoiceLine({
      deliveredGallons: "2000",
      deliveryDayPrice: "2.50",
      invoicedGallons: "2050",
      invoicedUnitPrice: "2.60",
    });
    expect(result.priceDifferenceAmount).toBe("205.0000");
    expect(result.gallonDifferenceAmount).toBe("125.0000");
    expect(result.totalDifference).toBe("330.0000");
  });

  it("treats differences inside the tolerance as a match", () => {
    const result = checkFuelInvoiceLine({
      deliveredGallons: "2000",
      deliveryDayPrice: "2.5000",
      invoicedGallons: "2000",
      invoicedUnitPrice: "2.5020",
    });
    expect(result.outcome).toBe("matches");
  });

  it("does not invent a result when the delivery or day price is missing", () => {
    expect(
      checkFuelInvoiceLine({ deliveredGallons: null, deliveryDayPrice: "2.5", invoicedGallons: "1", invoicedUnitPrice: "3" }).outcome,
    ).toBe("no_delivery");
    expect(
      checkFuelInvoiceLine({ deliveredGallons: "1", deliveryDayPrice: null, invoicedGallons: "1", invoicedUnitPrice: "3" }).outcome,
    ).toBe("no_day_price");
  });
});
