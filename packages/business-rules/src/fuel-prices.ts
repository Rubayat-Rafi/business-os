import { formatDecimalScaled, multiplyScaled, parseDecimalScaled } from "./decimal.js";

/**
 * Fuel grade names differ between tickets, invoices and price sheets
 * ("Regular 87", "UNL", "ULSD", "#2 Diesel"). Comparisons use one name per grade.
 */
const GRADE_PATTERNS: Array<{ grade: string; pattern: RegExp }> = [
  { grade: "Diesel", pattern: /\b(diesel|ulsd|dsl|d2|#2|no\.?\s*2|clear\s+diesel|dyed\s+diesel)\b/i },
  { grade: "Premium", pattern: /\b(premium|prem|super|supreme|v-?power|9[1-4])\b/i },
  { grade: "Midgrade", pattern: /\b(mid\s*-?\s*grade|midgrade|mid|plus|special|8[89]|90)\b/i },
  { grade: "E85", pattern: /\be-?85\b|\bflex\s*fuel\b/i },
  { grade: "Kerosene", pattern: /\bkerosene|k-?1\b/i },
  { grade: "Regular", pattern: /\b(regular|reg|unleaded|unl|ulr|rul|gasoline|gas|e-?10|8[67])\b/i },
];

export const STANDARD_FUEL_GRADES = ["Regular", "Midgrade", "Premium", "Diesel", "E85", "Kerosene"] as const;

/** Returns the standard grade name, or the trimmed input when the grade is not recognized. */
export function normalizeFuelGrade(value: string | null | undefined): string {
  const text = (value ?? "").trim();
  if (/non[ -]?ethanol|ethanol[ -]?free|\be[ -]?0\b/i.test(text)) return /prem|9[1-4]/i.test(text) ? "Premium non-ethanol" : "Regular non-ethanol";
  if (/dyed/i.test(text) && /diesel|dsl/i.test(text)) return "Dyed diesel";
  if (!text) return "";
  for (const { grade, pattern } of GRADE_PATTERNS) {
    if (pattern.test(text)) return grade;
  }
  return text.replace(/\s+/g, " ").replace(/^./, (c) => c.toUpperCase());
}

export function sameFuelGrade(a: string | null | undefined, b: string | null | undefined): boolean {
  return normalizeFuelGrade(a).toLowerCase() === normalizeFuelGrade(b).toLowerCase();
}

/** The calendar date (yyyy-mm-dd) of an instant in the store's time zone. */
export function businessDate(instant: Date, timeZone: string): string {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: timeZone || "UTC",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(instant);
  const get = (type: string) => parts.find((p) => p.type === type)?.value ?? "";
  return `${get("year")}-${get("month")}-${get("day")}`;
}

/** Whole days from date a to date b, both yyyy-mm-dd. */
export function daysBetween(a: string, b: string): number {
  const ms = Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`);
  return Math.round(ms / 86_400_000);
}

export interface DayPrice {
  date: string;
  price: string;
}

export interface PriceDateMatch {
  date: string;
  daysFromDelivery: number;
  price: string;
}

/**
 * Finds the day whose posted price equals the price on the invoice.
 * When the delivery day itself matches, that day wins. Otherwise the closest
 * matching day is returned, and later days win ties because suppliers that
 * re-price an invoice use a date after delivery. Returns null when no day matches.
 */
export function findPriceDateMatch(input: {
  invoicedUnitPrice: string;
  deliveryDate: string;
  dayPrices: DayPrice[];
  tolerancePerGallon?: string;
}): PriceDateMatch | null {
  const scale = 6;
  const target = parseDecimalScaled(input.invoicedUnitPrice, scale);
  const tolerance = parseDecimalScaled(input.tolerancePerGallon ?? "0.0005", scale);
  const matches = input.dayPrices
    .filter((dp) => {
      const diff = parseDecimalScaled(dp.price, scale) - target;
      return (diff < 0n ? -diff : diff) <= tolerance;
    })
    .map((dp) => ({ date: dp.date, price: dp.price, daysFromDelivery: daysBetween(input.deliveryDate, dp.date) }));
  if (matches.length === 0) return null;
  matches.sort((x, y) => {
    const dx = Math.abs(x.daysFromDelivery);
    const dy = Math.abs(y.daysFromDelivery);
    if (dx !== dy) return dx - dy;
    return y.daysFromDelivery - x.daysFromDelivery;
  });
  return matches[0] ?? null;
}

export interface FuelLineCheckInput {
  deliveredGallons: string | null;
  deliveryDayPrice: string | null;
  invoicedGallons: string;
  invoicedUnitPrice: string;
  tolerancePerGallon?: string;
}

export interface FuelLineCheckResult {
  outcome: "no_delivery" | "no_day_price" | "matches" | "overcharged" | "undercharged";
  pricePerGallonDifference: string;
  priceDifferenceAmount: string;
  gallonDifference: string;
  gallonDifferenceAmount: string;
  totalDifference: string;
}

/**
 * Compares one invoice line with the delivery it pays for.
 * Price difference = (billed price - delivery-day price) x billed gallons.
 * Gallon difference = (billed gallons - delivered gallons) x delivery-day price.
 * The two parts add up to the full subtotal difference, so nothing is counted twice.
 */
export function checkFuelInvoiceLine(input: FuelLineCheckInput): FuelLineCheckResult {
  const scale = 6;
  const display = (n: bigint) => formatDecimalScaled(n, 6).replace(/(\.\d{4})00$/, "$1");
  const zero = "0.0000";
  const empty = {
    pricePerGallonDifference: zero,
    priceDifferenceAmount: zero,
    gallonDifference: zero,
    gallonDifferenceAmount: zero,
    totalDifference: zero,
  };
  if (!input.deliveredGallons) return { outcome: "no_delivery", ...empty };
  if (!input.deliveryDayPrice) return { outcome: "no_day_price", ...empty, gallonDifference: display(parseDecimalScaled(input.invoicedGallons, scale) - parseDecimalScaled(input.deliveredGallons, scale)) };

  const dayPrice = parseDecimalScaled(input.deliveryDayPrice, scale);
  const billedPrice = parseDecimalScaled(input.invoicedUnitPrice, scale);
  const billedGallons = parseDecimalScaled(input.invoicedGallons, scale);
  const deliveredGallons = parseDecimalScaled(input.deliveredGallons, scale);
  const tolerance = parseDecimalScaled(input.tolerancePerGallon ?? "0.0050", scale);

  const perGallon = billedPrice - dayPrice;
  const priceAmount = multiplyScaled(perGallon, billedGallons, scale);
  const gallonDiff = billedGallons - deliveredGallons;
  const gallonAmount = multiplyScaled(gallonDiff, dayPrice, scale);
  const total = priceAmount + gallonAmount;
  const allowed = multiplyScaled(tolerance, billedGallons, scale);
  const absTotal = total < 0n ? -total : total;

  const outcome = absTotal <= allowed ? "matches" : total > 0n ? "overcharged" : "undercharged";
  return {
    outcome,
    pricePerGallonDifference: display(perGallon),
    priceDifferenceAmount: display(priceAmount),
    gallonDifference: display(gallonDiff),
    gallonDifferenceAmount: display(gallonAmount),
    totalDifference: display(total),
  };
}
