import { afterEach, describe, expect, it } from "vitest";
import { setLocale } from "../i18n/locale";
import { compact, credits, dayLabel, duration, exact, latency, percent, relativeTime, shortDayLabel, shortId, tokensPerSecond, tpsNumber, usd, weekdayLabel } from "./format";

afterEach(() => setLocale("zh-CN"));

describe("compact", () => {
  it("keeps small numbers exact", () => {
    expect(compact(0)).toBe("0");
    expect(compact(9_999)).toBe("9,999");
  });

  it("does not drop integer zeros", () => {
    expect(compact(190_000)).toBe("190K");
    expect(compact(580_000)).toBe("580K");
    expect(compact(100_000)).toBe("100K");
    expect(compact(8_000_000)).toBe("8M");
    expect(compact(20_000_000)).toBe("20M");
  });

  it("trims only fractional zeros", () => {
    expect(compact(12_000)).toBe("12K");
    expect(compact(12_340)).toBe("12.3K");
    expect(compact(1_500_000)).toBe("1.5M");
    expect(compact(1_234_567)).toBe("1.23M");
  });

  it("rolls over to the next unit after rounding", () => {
    expect(compact(999_600)).toBe("1M");
    expect(compact(999_999_999)).toBe("1B");
  });

  it("handles negatives", () => {
    expect(compact(-25_000)).toBe("-25K");
  });
});

describe("other formatters", () => {
  it("percent", () => {
    expect(percent(null)).toBe("—");
    expect(percent(0.9712)).toBe("97.1%");
    expect(percent(Number.NaN)).toBe("—");
  });

  it("usd", () => {
    expect(usd(null)).toBe("—");
    expect(usd(0.004)).toBe("<$0.01");
    expect(usd(0)).toBe("$0.00");
    expect(usd(12.345)).toBe("$12.35");
    expect(usd(2_500)).toBe("$2,500");
    expect(usd(25_000)).toBe("$25K");
  });

  it("duration drops zero parts", () => {
    expect(duration(null)).toBe("—");
    expect(duration(450)).toBe("450 毫秒");
    expect(duration(44_000)).toBe("44 秒");
    expect(duration(15 * 60_000)).toBe("15 分钟");
    expect(duration(15 * 60_000 + 3_000)).toBe("15 分 3 秒");
    expect(duration(72 * 3_600_000)).toBe("72 小时");
    expect(duration(90 * 60_000)).toBe("1 小时 30 分");
  });

  it("latency formats sub-second ms, tenths under 10s, and delegates longer values", () => {
    expect(latency(null)).toBe("—");
    expect(latency(undefined)).toBe("—");
    expect(latency(Number.NaN)).toBe("—");
    expect(latency(-5)).toBe("—");
    expect(latency(0)).toBe("0 毫秒");
    expect(latency(420)).toBe("420 毫秒");
    expect(latency(999.6)).toBe("1 秒");
    expect(latency(1_240)).toBe("1.2 秒");
    expect(latency(9_950)).toBe("10 秒");
    expect(latency(65_000)).toBe("1 分 5 秒");
    setLocale("en");
    expect(latency(420)).toBe("420 ms");
    expect(latency(1_450)).toBe("1.5 s");
    expect(latency(65_000)).toBe("1 min 5 s");
  });

  it("relativeTime", () => {
    const now = Date.parse("2026-11-11T12:00:00Z");
    expect(relativeTime(null, now)).toBe("从未");
    expect(relativeTime(now - 10_000, now)).toBe("刚刚");
    expect(relativeTime(now - 5 * 60_000, now)).toBe("5 分钟前");
    expect(relativeTime(now - 3 * 3_600_000, now)).toBe("3 小时前");
    expect(relativeTime(now - 3 * 86_400_000, now)).toBe("3 天前");
    expect(relativeTime(now + 60_000, now)).toBe("刚刚");
  });

  it("shortId, dayLabel, shortDayLabel and weekdayLabel", () => {
    expect(shortId("abc")).toBe("abc");
    expect(shortId("0123456789abcdef")).toBe("01234567…");
    expect(dayLabel("2026-11-03")).toBe("11月3日");
    expect(dayLabel("2026-11-03", true)).toBe("2026年11月3日");
    expect(shortDayLabel("2026-01-03")).toBe("1/3");
    expect(shortDayLabel("2026-11-24")).toBe("11/24");
    expect(shortDayLabel("bad")).toBe("bad");
    expect(weekdayLabel("2026-11-23")).toBe("周一");
    expect(weekdayLabel("2026-11-24")).toBe("周二");
    expect(weekdayLabel("2026-11-29")).toBe("周日");
    expect(weekdayLabel("2026-02-31")).toBe("");
    expect(weekdayLabel("not-a-date")).toBe("");
  });

  it("tpsNumber formats bare numbers reusing tokensPerSecond precision and validation", () => {
    expect(tpsNumber(null)).toBe("—");
    expect(tpsNumber(undefined)).toBe("—");
    expect(tpsNumber(Number.NaN)).toBe("—");
    expect(tpsNumber(Number.POSITIVE_INFINITY)).toBe("—");
    expect(tpsNumber(Number.NEGATIVE_INFINITY)).toBe("—");
    expect(tpsNumber(-1)).toBe("—");
    expect(tpsNumber(-0.01)).toBe("—");
    expect(tpsNumber(0)).toBe("0");
    expect(tpsNumber(-0)).toBe("0");
    expect(tpsNumber(0.04)).toBe("<0.1");
    expect(tpsNumber(0.099)).toBe("<0.1");
    expect(tpsNumber(0.1)).toBe("0.1");
    expect(tpsNumber(42.34)).toBe("42.3");
    expect(tpsNumber(99.94)).toBe("99.9");
    expect(tpsNumber(99.95)).toBe("100");
    expect(tpsNumber(124.6)).toBe("125");
    expect(tpsNumber(1_234.5)).toBe("1,235");
    expect(tpsNumber(9_999.4)).toBe("9,999");
    expect(tpsNumber(9_999.5)).toBe("10K");
    expect(tpsNumber(15_400)).toBe("15.4K");
  });

  it("tokensPerSecond formats zero, tiny, normal, integer rollover, compact, and invalid values", () => {
    expect(tokensPerSecond(null)).toBe("—");
    expect(tokensPerSecond(undefined)).toBe("—");
    expect(tokensPerSecond(Number.NaN)).toBe("—");
    expect(tokensPerSecond(Number.POSITIVE_INFINITY)).toBe("—");
    expect(tokensPerSecond(-1)).toBe("—");
    expect(tokensPerSecond(0)).toBe("0 tok/s");
    expect(tokensPerSecond(0.04)).toBe("<0.1 tok/s");
    expect(tokensPerSecond(0.099)).toBe("<0.1 tok/s");
    expect(tokensPerSecond(0.1)).toBe("0.1 tok/s");
    expect(tokensPerSecond(42.34)).toBe("42.3 tok/s");
    expect(tokensPerSecond(99.94)).toBe("99.9 tok/s");
    expect(tokensPerSecond(99.95)).toBe("100 tok/s");
    expect(tokensPerSecond(124.6)).toBe("125 tok/s");
    expect(tokensPerSecond(1_234.5)).toBe("1,235 tok/s");
    expect(tokensPerSecond(9_999.4)).toBe("9,999 tok/s");
    expect(tokensPerSecond(9_999.5)).toBe("10K tok/s");
    expect(tokensPerSecond(15_400)).toBe("15.4K tok/s");
  });

  it("handles non-finite numbers, negative usd, and old dates safely", () => {
    expect(compact(Number.NaN)).toBe("—");
    expect(compact(Number.POSITIVE_INFINITY)).toBe("—");
    expect(exact(Number.NaN)).toBe("—");
    expect(usd(Number.POSITIVE_INFINITY)).toBe("—");
    expect(usd(-5)).toBe("-$5.00");
    expect(usd(-0.004)).toBe("-<$0.01");
    expect(credits(Number.NaN)).toBe("—");
    expect(duration(Number.NaN)).toBe("—");
    expect(duration(-50)).toBe("0 毫秒");
    const now = Date.parse("2026-11-11T12:00:00Z");
    expect(relativeTime(now - 90 * 86_400_000, now, "UTC")).toMatch(/^2026-/);
  });
});
