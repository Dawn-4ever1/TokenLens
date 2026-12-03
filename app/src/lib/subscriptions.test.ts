import { describe, expect, it } from "vitest";
import { modelBrand } from "./labels";
import {
  EMPTY_STORE,
  newSubscription,
  planSubscription,
  projectionLabel,
  readStore,
  roiLabel,
  type Subscription,
  subscriptionRange,
  totals,
  validationError,
  valueSubscription,
} from "./subscriptions";

const today = "2026-12-03";
const item = { ...newSubscription("claude-max-20x", "2026-11"), id: "a" };
const models = ["claude-opus", "anthropic/sonnet", "gpt-5", "glm-4"];
const range = { from: "2026-12-01", to: today };
const plan = (s = item, span = range, day = today) => planSubscription(s, span, day, 7.2, models, "all");
const row = (value: number | null, s = item) => valueSubscription(plan(s), { costUsd: value, unpricedTokens: 5 }, today, true);
describe("local subscription records", () => {
  it("recovers only valid and distinct records, caps at twenty, and defaults a bad rate", () => {
    for (const v of [null, "broken", [], { version: 2, items: [item] }]) expect(readStore(v)).toEqual(EMPTY_STORE);
    const batch = Array.from({ length: 25 }, (_, i) => ({ ...item, id: String(i) }));
    const store = readStore({ version: 1, cnyPerUsd: 21, items: [null, {}, { ...item, price: 0 }, item, item, ...batch] });
    expect(store.cnyPerUsd).toBe(7.2);
    expect(store.items).toHaveLength(20);
    expect(store.items[0]).toEqual(item);
    expect(store.items[1]!.id).toBe("0");
  });
  it("requires an actual domestic price and validates month order, name and limits", () => {
    const domestic = newSubscription("minimax", "2026-12");
    expect(validationError(domestic)).toContain("价格");
    for (
      const patch of [{ name: " " }, { name: "字".repeat(41) }, { price: 100001 }, { price: NaN }, { startMonth: "2026-13" }, {
        endMonth: "2020-09",
      }, { clients: ["a,b"] }]
    ) {
      expect(validationError({ ...item, ...patch })).not.toBeNull();
    }
    expect(modelBrand("abab-v1").label).toBe("MiniMax");
    expect(modelBrand("doubao-pro").label).toBe("字节豆包");
  });
});
describe("calendar fees and scoped API value", () => {
  it("resolves last month across a year, this year and all subscriptions", () => {
    expect(subscriptionRange("last", "2027-01-03", [])).toEqual({ from: "2026-12-01", to: "2026-12-31" });
    expect(subscriptionRange("year", today, [])).toEqual({ from: "2026-01-01", to: today });
    expect(subscriptionRange("all", today, [item, { ...item, startMonth: "2024-09" }])).toEqual({
      from: "2024-09-01",
      to: today,
    });
  });
  it("charges the whole touched month, even for a mid-month range or an ended plan", () => {
    expect(plan(item, { from: "2026-11-19", to: today }).fee).toBe(400);
    const ended = { ...item, endMonth: "2026-11" };
    expect(plan(ended, { from: "2026-11-19", to: today })).toMatchObject({
      fee: 200,
      span: { from: "2026-11-19", to: "2026-11-30" },
    });
    expect(plan(ended)).toMatchObject({ fee: 0, span: null, query: null });
  });
  it("prorates a week card by days, including a week that crosses a month", () => {
    const week = (from: string) => planSubscription(item, { from, to: today }, today, 7.2, models, "all", true).fee;
    expect(week("2026-12-01")).toBeCloseTo(200 * 3 / 31);
    expect(week("2026-11-30")).toBeCloseTo(200 / 30 + 200 * 3 / 31);
  });
  it("apportions annual CNY fees and counts calendar months across years", () => {
    const s: Subscription = { ...item, startMonth: "2025-12", cycle: "year", currency: "CNY", price: 864 };
    const span = { from: "2025-12-31", to: "2026-01-01" };
    expect(plan(s, span).fee).toBe(20);
    expect(planSubscription(s, span, today, 9, [], "current").fee).toBe(16);
  });
  it("only sends the intersection of client and matching vendor ids; unmatched vendors are zero without a request", () => {
    expect(plan().query).toEqual({ ...range, deviceScope: "all", clients: "claude", models: "claude-opus,anthropic/sonnet" });
    const unmatched = plan({ ...item, vendors: ["MiniMax"] });
    expect(unmatched.query).toBeNull();
    expect(valueSubscription(unmatched, null, today, true).value).toBe(0);
    expect(plan({ ...item, vendors: [], clients: [] }).query).toMatchObject({ clients: undefined, models: undefined });
  });
  it("projects only month-to-date after at least three elapsed days", () => {
    expect(row(30).projected).toBe(310);
    expect(valueSubscription(plan(), { costUsd: 30, unpricedTokens: 0 }, today, false).projected).toBeNull();
    const early = "2026-12-02";
    expect(
      valueSubscription(plan(item, { ...range, to: early }, early), { costUsd: 30, unpricedTokens: 0 }, early, true).projected,
    ).toBeNull();
  });
  it("excludes unknown prices and inactive dates from both numerator and denominator", () => {
    const t = totals([row(240), row(null), row(100, { ...item, endMonth: "2026-11" })]);
    expect(t).toMatchObject({ value: 240, fee: 200, ratio: 1.2 });
    expect(row(240).unpriced).toBe(5);
    expect(roiLabel(0.642)).toBe("已回本 64%");
    expect(roiLabel(t.ratio!)).toBe("回本 1.2 倍");
    expect(projectionLabel(0.5)).toBe("按目前速度，月底约回本 50%");
    expect(projectionLabel(2.34)).toBe("按目前速度，月底约回本 2.3 倍");
  });
  it("warns only for overlapping dates, clients and vendors; empty sets are wildcards", () => {
    expect(totals([row(1), row(2, { ...item, name: "B", clients: [], vendors: [] })]).overlaps).toHaveLength(1);
    expect(totals([row(1), row(2, { ...item, clients: ["codex"] }), row(2, { ...item, vendors: ["Qwen"] })]).overlaps).toEqual(
      [],
    );
    expect(totals([row(1), { ...row(1), span: { from: "2026-10-01", to: "2026-10-31" } }]).overlaps).toEqual([]);
  });
});

describe("large historical filter lists", () => {
  it("uses one scoped summary and sums only selected slices including unpriced tokens", async () => {
    const { readScopedValue } = await import("./scopedValue");
    const models = Array.from({ length: 51 }, (_, i) => "claude-" + i).join(",");
    let calls = 0;
    const result = await readScopedValue({ clients: "claude", models }, async (q) => {
      calls++;
      expect(q).toEqual({ clients: "claude", models: undefined });
      return {
        byModel: [{ key: "claude-0", costUsd: 2, unpricedTokens: 1 }, { key: "claude-3", costUsd: null, unpricedTokens: 7 }, {
          key: "other",
          costUsd: 900,
          unpricedTokens: 999,
        }],
      } as import("./types").Summary;
    });
    expect(calls).toBe(1);
    expect(result).toEqual({ costUsd: 2, unpricedTokens: 8 });
  });
});
