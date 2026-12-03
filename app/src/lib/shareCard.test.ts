import { describe, expect, it } from "vitest";
import { buildShareCardSvg } from "./shareCard";
import {
  bannerYear,
  buildShareCardModel,
  cnCompact,
  longestStreak,
  reportRange,
  rhythm,
  type ShareInputs,
  truncateUnits,
} from "./shareModel";
import { newSubscription, planSubscription, valueSubscription } from "./subscriptions";
import type { HeatCell, Summary } from "./types";

const range = reportRange("year", "2026-12-12");
const fixture = {
  range: { ...range, timeZone: "Asia/Shanghai" },
  totalTokens: 123600000000,
  costUsd: 123456,
  cacheHitRate: 0.94,
  sessionCount: 412,
  activeDays: 210,
  messageCount: 12345,
  byClient: [{ key: "claude", label: "SENTINEL_CLIENT_RAW", totalTokens: 120000000000 }],
  byModel: [{ key: "anthropic/claude-opus-4", label: "SENTINEL_MODEL_RAW", totalTokens: 120000000000 }],
  byDevice: [{ key: "SENTINEL_DEV", label: "SENTINEL_MAC" }],
  byProject: [{ key: "SENTINEL_PROJECT", label: "/Users/SENTINEL_HOME/work" }],
  caveats: [{ message: "SENTINEL_SESSION" }],
  accountEmail: "SENTINEL@test.invalid",
  displayName: "SENTINEL_USER",
  avatar: "/SENTINEL_AVATAR",
  sessionTitle: "SENTINEL_TITLE",
};
const sub = { ...newSubscription("claude-max-20x", "2026-12"), name: "超长会员名字".repeat(6) + "<>&¥$" };
const inputs: ShareInputs = {
  period: "year",
  range,
  summary: fixture as unknown as Summary,
  days: [],
  cells: [],
  deviceCount: 3,
  rows: [
    valueSubscription(
      planSubscription(sub, range, range.to, 7.2, ["claude-opus-4"], "all"),
      { costUsd: 4812, unpricedTokens: 0 },
      range.to,
      false,
    ),
  ],
  showRoi: true,
  showMoney: true,
};
const svg = (i: ShareInputs) => buildShareCardSvg(buildShareCardModel(i), { direction: "paper", dark: false });

describe("report numbers and privacy boundary", () => {
  it.each(
    [[8532, "8,532"], [85300, "8.53 万"], [853000, "85.3 万"], [85320000, "8,532 万"], [325000000, "3.25 亿"], [
      2360000000,
      "23.6 亿",
    ], [123600000000, "1,236 亿"]] as const,
  )("formats %i", (n, v) => expect(cnCompact(n)).toBe(v));
  it("bounds the January report to the entire previous year, Monday is week start", () => {
    expect(reportRange("year", "2027-01-20")).toEqual({ from: "2026-01-01", to: "2026-12-31" });
    expect(reportRange("week", "2026-12-13").from).toBe("2026-12-07");
    expect(bannerYear("2027-01-31")).toBe(2026);
    expect(bannerYear("2026-11-30")).toBeNull();
    expect(bannerYear("2027-02-01")).toBeNull();
  });
  it("counts consecutive active dates without joining a gap or double counting duplicates", () => {
    expect(longestStreak(["01", "01", "03", "04", "05", "07"].map((day) => ({ date: "2026-12-" + day, totalTokens: 1 })))).toBe(
      3,
    );
  });
  it("classifies hour/weekday activity by tokens with a 50-message threshold", () => {
    const cell = (hour: number, weekday: number, totalTokens = 1): HeatCell => ({
      hour,
      weekday,
      totalTokens,
      messageCount: 50,
    });
    expect(rhythm([cell(23, 6)], 49)).toBeNull();
    expect(rhythm([cell(23, 6)], 50)).toContain("夜猫子");
    expect(rhythm([cell(5, 5)], 50)).toContain("周末战士");
    expect(rhythm([cell(5, 4)], 50)).toContain("早鸟");
    expect(rhythm([cell(18, 4)], 50)).toContain("朝九晚五");
    expect(rhythm([cell(21, 4)], 50)).toContain("晚间冲刺");
  });
  it("projects fields before rendering and excludes raw labels, private fields and paths", () => {
    const image = svg(inputs);
    expect(image).toContain("1,236 亿");
    expect(image).toContain("$123,456");
    expect(image).toContain("回本 24.1 倍");
    expect(image).not.toMatch(/SENTINEL|foreignObject|<image|<script/);
    const privateSub = { ...inputs.rows[0]!, item: { ...sub, name: "/Users/SENTINEL_HOME/private" } };
    expect(svg({ ...inputs, rows: [privateSub] })).not.toContain("SENTINEL");
  });
  it("removes every currency sign and every ROI row independently", () => {
    const i = { ...inputs, rows: [{ ...inputs.rows[0]!, item: { ...sub, name: "¥ $ <A&B>" } }] };
    expect(svg({ ...i, showMoney: false })).not.toMatch(/[$¥￥]/);
    expect(svg({ ...i, showMoney: false })).toContain("&lt;A&amp;B&gt;");
    expect(svg({ ...i, showRoi: false })).not.toMatch(/回本|订阅花了|A&amp;B/);
    expect(svg({ ...i, period: "week" })).toContain("订阅按天折算");
    expect(svg({ ...i, period: "week", showMoney: false })).toContain("订阅费按天折算");
  });
  it("bounds mixed-script text, with an ellipsis only on truncation", () => {
    expect(truncateUnits("AI订阅", 6)).toBe("AI订阅");
    expect(truncateUnits("AI订阅册", 6)).toBe("AI订…");
  });
});
