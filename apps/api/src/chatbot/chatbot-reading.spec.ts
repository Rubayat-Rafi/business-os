import { describe, expect, it } from "vitest";
import { readRange, readStore, readTopics } from "./chatbot-reading.js";

const stores = [
  { id: "1", code: "SM-01", name: "Star Mike #01 Airline Hwy Fuel & Mart" },
  { id: "3", code: "SM-03", name: "Star Mike #03 Veterans Memorial Express" },
  { id: "4", code: "SM-04", name: "Star Mike #04 Canal Street Liquor & Fuel" },
  { id: "7", code: "SM-07", name: "Star Mike #07 Causeway Diesel & Deli" },
];

describe("reading a typed question", () => {
  it("understands many ways to ask about fuel overcharges", () => {
    for (const q of [
      "Did any vendor charge me more than the delivery day price?",
      "any overcharges this week",
      "Were we billed more than we should have been for gas?",
      "show me fuel mismatches",
      "did they use the T+3 price again",
      "is there a difference between the invoice and the delivery?",
      "which invoices got flagged",
      "Did the invoice match what was delivered at store 3?",
      "how much credit is still owed to us",
    ]) {
      expect(readTopics(q), q).toContain("overcharge");
    }
  });

  it("understands questions about deliveries without an invoice", () => {
    for (const q of [
      "Which fuel deliveries are still awaiting invoices?",
      "loads that have not been billed yet",
      "which deliveries are missing an invoice",
      "the invoice hasn't come for Tuesday's drop",
    ]) {
      expect(readTopics(q), q).toContain("waiting");
    }
  });

  it("tells a day-price question from a delivery question", () => {
    expect(readTopics("What was the diesel price on Dec 12?")).toEqual(["dayPrices"]);
    expect(readTopics("How many gallons did we get yesterday?")).toContain("deliveries");
  });

  it("reads other topics and falls back to an overview", () => {
    expect(readTopics("What bills are due at Canal this week?")).toContain("bills");
    expect(readTopics("what are we running low on")).toContain("stock");
    expect(readTopics("who's working right now")).toContain("staff");
    expect(readTopics("anything in the inbox?")).toContain("inbox");
    expect(readTopics("good morning")).toEqual(["overview"]);
    expect(readTopics("What needs my attention today?")).toEqual(["overview"]);
  });

  it("finds the store by number, code or place name, and ignores fuel words", () => {
    expect(readStore("bills at store 3", stores)?.code).toBe("SM-03");
    expect(readStore("deliveries at #4", stores)?.code).toBe("SM-04");
    expect(readStore("SM-01 deliveries", stores)?.code).toBe("SM-01");
    expect(readStore("what is due at canal", stores)?.code).toBe("SM-04");
    expect(readStore("diesel price yesterday", stores)).toBeNull();
    expect(readStore("show everything", stores)).toBeNull();
  });

  it("reads dates and periods in store time", () => {
    const today = "2026-12-12"; // a Saturday
    expect(readRange("deliveries today", today)).toMatchObject({ from: today, to: today });
    expect(readRange("yesterday", today)).toMatchObject({ from: "2026-12-11", to: "2026-12-11" });
    expect(readRange("this week", today)).toMatchObject({ from: "2026-12-07", to: today });
    expect(readRange("last week", today)).toMatchObject({ from: "2026-11-30", to: "2026-12-06" });
    expect(readRange("last month", today)).toMatchObject({ from: "2026-11-01", to: "2026-11-30" });
    expect(readRange("this month or last month", today)).toMatchObject({ from: "2026-11-01", to: today });
    expect(readRange("past 10 days", today)).toMatchObject({ from: "2026-12-03", to: today });
    expect(readRange("price on Dec 9", today)).toMatchObject({ from: "2026-12-09" });
    expect(readRange("price on 12/9", today)).toMatchObject({ from: "2026-12-09" });
    expect(readRange("price on Dec 20", today)).toMatchObject({ from: "2025-12-20" });
    expect(readRange("3 days ago", today)).toMatchObject({ from: "2026-12-09" });
    expect(readRange("what needs attention", today)).toBeNull();
  });
});
