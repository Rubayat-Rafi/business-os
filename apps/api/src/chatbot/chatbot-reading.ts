import { parseDate } from "@businessos/integrations";

/**
 * Reads a question typed in plain words: which topics it asks about, which store and which dates.
 * The assistant answers only from records, so these rules decide what it looks up.
 */

export type Topic = "overcharge" | "waiting" | "deliveries" | "dayPrices" | "bills" | "stock" | "inbox" | "ocr" | "staff" | "overview" | "help";

export const TZ = "America/Chicago";

export function addDays(date: string, days: number): string {
  const d = new Date(`${date}T12:00:00.000Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

export function shortDate(date: string): string {
  return new Date(`${date}T12:00:00.000Z`).toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" });
}

export function gallons(value: string | number): string {
  return Number(value).toLocaleString("en-US", { maximumFractionDigits: 0 });
}

export function plural(n: number, one: string, many = `${one}s`): string {
  return `${n.toLocaleString("en-US")} ${n === 1 ? one : many}`;
}

export interface DateRange {
  from: string;
  to: string;
  label: string;
}

/** A date with no year is this year, or last year when that date has not come yet. */
function withYear(month: string, day: string, today: string): string | null {
  const parsed = parseDate(`${month}/${day}/${today.slice(0, 4)}`);
  if (!parsed) return null;
  return parsed.value > today ? `${Number(today.slice(0, 4)) - 1}${parsed.value.slice(4)}` : parsed.value;
}

const MONTH_NUMBER: Record<string, string> = {
  jan: "1", feb: "2", mar: "3", apr: "4", may: "5", jun: "6", jul: "7", aug: "8", sep: "9", sept: "9", oct: "10", nov: "11", dec: "12",
};

/** Reads a date or a period from the question. Dates are store dates in Central time. */
export function readRange(q: string, today: string): DateRange | null {
  const lower = q.toLowerCase();
  const weekday = new Date(`${today}T12:00:00.000Z`).getUTCDay();
  const monday = addDays(today, -((weekday + 6) % 7));
  if (/\btoday\b|\bthis morning\b|\btonight\b|\bso far today\b/.test(lower)) return { from: today, to: today, label: "today" };
  if (/\byesterday\b|\blast night\b/.test(lower)) {
    const y = addDays(today, -1);
    return { from: y, to: y, label: "yesterday" };
  }
  if (/\bthis week\b|\bthe week\b/.test(lower)) return { from: monday, to: today, label: "this week" };
  if (/\blast week\b|\bprevious week\b/.test(lower)) return { from: addDays(monday, -7), to: addDays(monday, -1), label: "last week" };
  if (/\bthis month\b.*\blast month\b|\blast month\b.*\bthis month\b/.test(lower)) {
    const lastEnd = addDays(`${today.slice(0, 8)}01`, -1);
    return { from: `${lastEnd.slice(0, 8)}01`, to: today, label: "this month and last month" };
  }
  if (/\bthis month\b/.test(lower)) return { from: `${today.slice(0, 8)}01`, to: today, label: "this month" };
  if (/\blast month\b|\bprevious month\b/.test(lower)) {
    const lastEnd = addDays(`${today.slice(0, 8)}01`, -1);
    return { from: `${lastEnd.slice(0, 8)}01`, to: lastEnd, label: "last month" };
  }
  const lastN = lower.match(/\b(?:last|past|previous)\s+(\d{1,3})\s+days?\b/);
  if (lastN) {
    const n = Math.max(1, Math.min(365, Number(lastN[1])));
    return { from: addDays(today, -(n - 1)), to: today, label: `the last ${n} days` };
  }
  const daysAgo = lower.match(/\b(\d{1,2})\s+days?\s+ago\b/);
  if (daysAgo) {
    const d = addDays(today, -Number(daysAgo[1]));
    return { from: d, to: d, label: shortDate(d) };
  }
  const explicit = parseDate(q);
  if (explicit) return { from: explicit.value, to: explicit.value, label: shortDate(explicit.value) };
  const monthDay = lower.match(/\b(jan|feb|mar|apr|may|jun|jul|aug|sept|sep|oct|nov|dec)[a-z]*\.?\s+(\d{1,2})(?:st|nd|rd|th)?\b/);
  if (monthDay) {
    const value = withYear(MONTH_NUMBER[monthDay[1]!]!, monthDay[2]!, today);
    if (value) return { from: value, to: value, label: shortDate(value) };
  }
  const slashDay = lower.match(/\b(\d{1,2})\/(\d{1,2})\b(?!\/)/);
  if (slashDay) {
    const value = withYear(slashDay[1]!, slashDay[2]!, today);
    if (value) return { from: value, to: value, label: shortDate(value) };
  }
  return null;
}

interface StoreLike {
  id: string;
  code: string;
  name: string;
}

const NOT_A_PLACE = new Set([
  "fuel", "mart", "store", "station", "center", "plaza", "express", "quick", "corner", "stop", "diesel", "liquor",
  "spirits", "deli", "travel", "fleet", "food", "shop", "star", "mike", "the",
]);

/** Finds a store named in the question: "#3", "store 03", "SM-03" or the place in its name ("Canal"). */
export function readStore<T extends StoreLike>(q: string, locations: T[]): T | null {
  const lower = q.toLowerCase();
  for (const loc of locations) {
    if (new RegExp(`\\b${loc.code.toLowerCase().replace(/[^a-z0-9]/g, "[^a-z0-9]?")}\\b`).test(lower)) return loc;
  }
  const num = lower.match(/(?:#|\bstore\s*(?:number|no\.?)?\s*#?\s*|\bsite\s*#?\s*|\blocation\s*#?\s*|\bnumber\s+)0*(\d{1,3})\b/);
  if (num) {
    const n = Number(num[1]);
    const found = locations.find((loc) => {
      const inName = loc.name.match(/#\s*0*(\d{1,3})\b/);
      const inCode = loc.code.match(/0*(\d{1,3})$/);
      return (inName && Number(inName[1]) === n) || (inCode && Number(inCode[1]) === n);
    });
    if (found) return found;
  }
  for (const loc of locations) {
    const place = loc.name
      .replace(/^.*#\s*\d+\s*[,:]?\s*/, "")
      .toLowerCase()
      .split(/[^a-z0-9]+/)
      .find((w) => w.length > 3 && !NOT_A_PLACE.has(w));
    if (place && new RegExp(`\\b${place}\\b`).test(lower)) return loc;
  }
  return null;
}

const OVERCHARGE =
  /overcharg|over-charg|over-?bill|mismatch|discrepanc|\bdifferen|wrong (price|amount|rate)|\bcharg\w*\s+(me|us|mike)?\s*(more|extra|too much|higher|the wrong)|\bbill\w*\s+(me|us)?\s*(more|higher|too much)|paid (too much|more|extra)|more than (the )?(delivery|day|agreed|right|correct|quoted)|higher (than|price|rate)|\bt\s*\+\s*\d|\bcredits?\b|\bdisput|\brecover|\bmatch(es|ed|ing)?\b|price checks?|invoice checks?|\bflag(s|ged)?\b|\bripp?ed off\b|\bsame price\b/;

const WAITING =
  /\bawait\w*|\bwaiting\b|\bno invoices?\b|not (been |yet )?(invoiced|billed)|missing (an |the )?invoices?|without (an |a )?(invoice|bill)|\bunbilled\b|\buninvoiced\b|haven'?t (been )?(billed|invoiced)|has ?n[o']t (been )?(billed|invoiced)|invoices? (has ?n[o']t|did ?n[o']t|not) (come|arrived|shown)|no bill yet|still open/;

/** Picks the topics a question asks about. Several can match. */
export function readTopics(q: string): Topic[] {
  const lower = q.toLowerCase();
  const topics: Topic[] = [];
  const has = (re: RegExp) => re.test(lower);
  if (has(/\b(help|what can you do|how do (i|you) use|what do you know|what can i ask)\b/)) topics.push("help");
  if (has(OVERCHARGE)) topics.push("overcharge");
  if (has(WAITING)) topics.push("waiting");
  if (
    has(/\b(deliver(y|ies|ed)|gallons?|loads?|tickets?|bol|fuel|diesel|regular|premium|unleaded|gas|drops?|dropped|tanker|truck)\b|how much (fuel|gas|diesel)/) &&
    !topics.includes("waiting") &&
    !topics.includes("overcharge")
  ) {
    topics.push("deliveries");
  }
  if (has(/\b(day price|price (on|for|of|was|that day)|what was the (price|rate)|rack|posted price|prices?|rate on|cost per gallon|per gallon)\b/) && !topics.includes("overcharge")) {
    topics.push("dayPrices");
    const i = topics.indexOf("deliveries");
    if (i >= 0 && !has(/\b(deliver(y|ies|ed)|gallons?|loads?|tickets?)\b/)) topics.splice(i, 1);
  }
  if (has(/\b(bills?|due|renew\w*|expir\w*|licen[cs]es?|permits?|insurance|polic(y|ies)|tax(es)?|utility|utilities|electric\w*|water|rent|lease|overdue|pay (this|next) week)\b/)) topics.push("bills");
  if (has(/\b(stock|inventory|low on|running low|reorder|out of|run(ning)? out|products?|items?|cases?|sku|shelf|shelves|sold out)\b/)) topics.push("stock");
  if (has(/\b(ocr|receipts?|scanned|scan(s|ning)?)\b/)) topics.push("ocr");
  if (has(/\b(inbox|review|upload(ed|s)?|documents?|files?|paperwork|pending)\b/)) topics.push("inbox");
  if (has(/\b(staff|employees?|cashiers?|who is (working|on)|who'?s (working|on)|on duty|clock(ed)? ?(in|out)|shifts?|working now|hours|schedule|late)\b/)) topics.push("staff");
  if (topics.length === 0 || has(/\b(attention|summary|overview|status|what needs|anything (wrong|new|i should know)|how are (we|things)|update me|brief|catch me up|what'?s (up|new|going on))\b/)) {
    topics.push("overview");
  }
  return [...new Set(topics)];
}
