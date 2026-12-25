import { describe, expect, it } from "vitest";
import { mockQuotas } from "./mock";
import { forecastDuration, hasReset, quotaProgress, quotaTone, resetCountdown, usedText, windowLabel } from "./quota";
import type { QuotaWindow } from "./types";

const now = Date.parse("2026-11-27T09:00:00Z");
const later = (minutes: number) => new Date(now + minutes * 60_000).toISOString();

describe("windowLabel", () => {
  it("names the windows the way the agents do", () => {
    expect(windowLabel({ minutes: 300, scope: null })).toBe("5 小时");
    expect(windowLabel({ minutes: 10080, scope: null })).toBe("本周");
    expect(windowLabel({ minutes: 10080, scope: "Fable" })).toBe("本周 · Fable");
    expect(windowLabel({ minutes: 1440, scope: null })).toBe("今天");
    expect(windowLabel({ minutes: 4320, scope: null })).toBe("3 天");
    expect(windowLabel({ minutes: 90, scope: null })).toBe("90 分钟");
  });

  it("falls back to the scope or a neutral name without a length", () => {
    expect(windowLabel({ minutes: null, scope: "Fable" })).toBe("Fable");
    expect(windowLabel({ minutes: null, scope: "Messages" })).toBe("消息条数");
    expect(windowLabel({ minutes: null, scope: null })).toBe("其他额度");
  });
});

describe("resetCountdown", () => {
  it("counts down in minutes, hours and days", () => {
    expect(resetCountdown(later(0.2), now)).toBe("1 分钟后重置");
    expect(resetCountdown(later(45), now)).toBe("45 分钟后重置");
    expect(resetCountdown(later(145), now)).toBe("2 小时 25 分后重置");
    expect(resetCountdown(later(180), now)).toBe("3 小时后重置");
    expect(resetCountdown(later(5 * 1440 + 20 * 60), now)).toBe("5 天 20 小时后重置");
    expect(resetCountdown(later(2 * 1440), now)).toBe("2 天后重置");
  });

  it("says nothing once the window has renewed or without a time", () => {
    expect(resetCountdown(later(-1), now)).toBeNull();
    expect(resetCountdown(null, now)).toBeNull();
    expect(resetCountdown("not a time", now)).toBeNull();
    expect(hasReset({ resetsAt: later(-1) }, now)).toBe(true);
    expect(hasReset({ resetsAt: later(1) }, now)).toBe(false);
    expect(hasReset({ resetsAt: null }, now)).toBe(false);
  });
});

describe("quota levels", () => {
  it("warns from 80% and marks a used-up window", () => {
    expect(quotaTone(79.9)).toBe("normal");
    expect(quotaTone(80)).toBe("warn");
    expect(quotaTone(100)).toBe("bad");
    expect(usedText(3.4)).toBe("已用 3%");
    expect(usedText(99.6)).toBe("已用 100%");
    expect(usedText(100)).toBe("已用完");
  });
});

describe("quota window progress and forecast", () => {
  // A five-hour window started 120 minutes ago and resets 180 minutes from now.
  const window: QuotaWindow = { minutes: 300, scope: null, usedPercent: 50, resetsAt: later(180) };
  const min = 60_000;

  it("uses the reading time for the average and wall time for the marker and countdown", () => {
    // 50% used after 100 minutes: exhaustion at minute 200, 80 minutes from now.
    expect(quotaProgress(window, later(-20), now)).toEqual({
      elapsed: 0.4,
      forecast: { kind: "remaining", pace: "fast", remainingMs: 80 * min },
    });
    expect(quotaProgress(window, later(-20), now + 5 * min)?.forecast)
      .toEqual({ kind: "remaining", pace: "fast", remainingMs: 75 * min });
  });

  it("uses the stated pace bands and can predict lasting until reset", () => {
    expect(quotaProgress({ ...window, usedPercent: 40 }, later(0), now)?.forecast)
      .toEqual({ kind: "untilReset", pace: "onTrack" });
    expect(quotaProgress({ ...window, usedPercent: 25 }, later(0), now)?.forecast)
      .toEqual({ kind: "untilReset", pace: "comfortable" });
    expect(quotaProgress({ ...window, usedPercent: 41 }, later(0), now)?.forecast)
      .toMatchObject({ kind: "remaining", pace: "fast" });
    expect(quotaProgress({ ...window, usedPercent: 95 }, later(-25), now)?.forecast)
      .toEqual({ kind: "due", pace: "fast" });
  });

  it("keeps the marker but skips projection for stale, missing, out-of-window, future and spent readings", () => {
    expect(quotaProgress(window, later(-31), now)).toEqual({ elapsed: 0.4, forecast: { kind: "stale" } });
    for (const updatedAt of [null, "bad-date", later(-121), later(1)]) {
      expect(quotaProgress(window, updatedAt, now)).toEqual({ elapsed: 0.4, forecast: null });
    }
    for (const usedPercent of [100, -1, NaN]) {
      expect(quotaProgress({ ...window, usedPercent }, later(0), now)?.forecast).toBeNull();
    }
    const week = { ...window, minutes: 10080 };
    expect(quotaProgress(week, later(-61), now)?.forecast?.kind).toBe("untilReset");
    expect(quotaProgress(week, later(-361), now)?.forecast).toEqual({ kind: "stale" });
  });

  it("does not project a week from the first ten minutes of rounded usage", () => {
    const week = { ...window, minutes: 10080, usedPercent: 1, resetsAt: later(10070) };
    expect(quotaProgress(week, later(0), now)?.forecast).toEqual({ kind: "early" });
    expect(quotaProgress(week, later(494), now + 494 * min)?.forecast)
      .toEqual({ kind: "untilReset", pace: "comfortable" });
  });

  it("has no marker for missing, invalid or inactive windows", () => {
    for (const resetsAt of [null, "bad-date", later(0), later(-1), later(310)]) {
      expect(quotaProgress({ ...window, resetsAt }, later(0), now)).toBeNull();
    }
    for (const minutes of [null, 0, -1, Infinity]) {
      expect(quotaProgress({ ...window, minutes }, later(0), now)).toBeNull();
    }
  });

  it("does not extrapolate from zero usage or from the first few minutes", () => {
    expect(quotaProgress({ ...window, usedPercent: 0 }, later(0), now)?.forecast).toEqual({ kind: "unused" });
    expect(quotaProgress({ ...window, resetsAt: later(299) }, later(0), now)?.forecast).toEqual({ kind: "early" });
  });

  it("formats short and long forecasts without rounding up to the next minute", () => {
    expect(forecastDuration(59_999)).toBe("不到 1 分钟");
    expect(forecastDuration(30 * min)).toBe("30 分钟");
    expect(forecastDuration(75 * min)).toBe("1 小时 15 分");
    expect(forecastDuration(25 * 60 * min)).toBe("1 天 1 小时");
  });
});

describe("mock quotas", () => {
  it("cover the empty, alert, reset and unreadable cases", () => {
    expect(mockQuotas("none", now).subscriptions).toEqual([]);
    const normal = mockQuotas(null, now);
    expect(normal.subscriptions.map((s) => s.client)).toEqual(["claude", "codex"]);
    const alert = mockQuotas("alert", now).subscriptions;
    expect(alert[0]!.windows[0]!.usedPercent).toBe(100);
    expect(hasReset(mockQuotas("reset", now).subscriptions[0]!.windows[0]!, now)).toBe(true);
    expect(mockQuotas("unreadable", now).subscriptions[1]!.status).toBe("unreadable");
  });
});
