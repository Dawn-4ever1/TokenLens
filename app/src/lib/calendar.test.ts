import { describe, expect, it } from "vitest";
import {
  MIN_MONTH,
  clampMonth,
  defaultTabStop,
  formatDateZh,
  formatFullDateZh,
  formatMonthTitleZh,
  formatRangeZh,
  inclusiveDays,
  monthGrid,
  rangeShortcuts,
  shiftDateByMonths,
  shiftMonth,
} from "./calendar";

describe("monthGrid", () => {
  it("builds a Monday-first 42-cell grid for a month starting on Monday", () => {
    // 2026-06-01 is a Monday; June has 30 days.
    const grid = monthGrid(2026, 6);
    expect(grid).toHaveLength(42);
    expect(grid[0]).toBe("2026-06-01");
    expect(grid[29]).toBe("2026-06-30");
    expect(grid.slice(30)).toEqual(new Array(12).fill(null));
  });

  it("builds a Monday-first 42-cell grid for a month starting on Sunday", () => {
    // 2026-11-01 is a Sunday; November has 30 days.
    const grid = monthGrid(2026, 11);
    expect(grid).toHaveLength(42);
    expect(grid.slice(0, 6)).toEqual([null, null, null, null, null, null]);
    expect(grid[6]).toBe("2026-11-01");
    expect(grid[7]).toBe("2026-11-02");
    expect(grid[35]).toBe("2026-11-30");
    expect(grid.slice(36)).toEqual([null, null, null, null, null, null]);
  });

  it("handles February in a leap year (2028) with 29 days and 42 cells", () => {
    // 2028-02-01 is a Tuesday; Feb 2028 has 29 days.
    const grid = monthGrid(2028, 2);
    expect(grid).toHaveLength(42);
    expect(grid[0]).toBeNull();
    expect(grid[1]).toBe("2028-02-01");
    expect(grid[29]).toBe("2028-02-29");
    expect(grid[30]).toBeNull();
    expect(grid.filter(Boolean)).toHaveLength(29);
  });
});

describe("month navigation helpers", () => {
  it("shifts and clamps months across year boundaries", () => {
    expect(shiftMonth({ year: 2026, month: 1 }, -1)).toEqual({ year: 2025, month: 12 });
    expect(shiftMonth({ year: 2026, month: 12 }, 1)).toEqual({ year: 2027, month: 1 });
    expect(clampMonth({ year: 1999, month: 12 }, MIN_MONTH, { year: 2026, month: 11 })).toEqual(MIN_MONTH);
    expect(clampMonth({ year: 2026, month: 12 }, MIN_MONTH, { year: 2026, month: 11 })).toEqual({ year: 2026, month: 11 });
  });

  it("clamps day when shifting dates by whole months", () => {
    expect(shiftDateByMonths("2026-03-31", -1)).toBe("2026-02-28");
    expect(shiftDateByMonths("2028-03-31", -1)).toBe("2028-02-29");
    expect(shiftDateByMonths("2026-01-31", 1)).toBe("2026-02-28");
  });
});

describe("rangeShortcuts", () => {
  it("computes the five shortcut ranges for 2026-11-24", () => {
    expect(rangeShortcuts("2026-11-24")).toEqual([
      { id: "7d", label: "最近 7 天", from: "2026-11-18", to: "2026-11-24" },
      { id: "30d", label: "最近 30 天", from: "2026-10-26", to: "2026-11-24" },
      { id: "90d", label: "最近 90 天", from: "2026-08-27", to: "2026-11-24" },
      { id: "last_month", label: "上个月", from: "2026-10-01", to: "2026-10-31" },
      { id: "ytd", label: "今年", from: "2026-01-01", to: "2026-11-24" },
    ]);
  });

  it("wraps 上个月 into December of the previous year when today is in January", () => {
    const lastMonth = rangeShortcuts("2026-01-15").find((item) => item.id === "last_month");
    expect(lastMonth).toEqual({ id: "last_month", label: "上个月", from: "2025-12-01", to: "2025-12-31" });
  });

  it("clamps 最近 90 天 start to 2000-01-01 near the minimum date", () => {
    const ninety = rangeShortcuts("2000-02-15").find((item) => item.id === "90d");
    expect(ninety).toEqual({ id: "90d", label: "最近 90 天", from: "2000-01-01", to: "2000-02-15" });
  });
});

describe("Chinese date formatting and inclusive day count", () => {
  it("formats month titles and single dates with or without year", () => {
    expect(formatMonthTitleZh({ year: 2026, month: 11 })).toBe("2026年11月");
    expect(formatFullDateZh("2026-11-03")).toBe("2026年11月3日");
    expect(formatDateZh("2026-11-03", false)).toBe("11月3日");
    expect(formatDateZh("2026-11-03", true)).toBe("2026年11月3日");
  });

  it("omits years when both ends are in today's year and includes both otherwise", () => {
    expect(formatRangeZh("2026-11-11", "2026-11-25", "2026-11-24")).toBe("11月11日 – 11月25日");
    expect(formatRangeZh("2025-12-28", "2026-01-03", "2026-11-24")).toBe("2025年12月28日 – 2026年1月3日");
    expect(formatRangeZh("2025-11-01", "2025-11-10", "2026-11-24")).toBe("2025年11月1日 – 2025年11月10日");
    expect(formatRangeZh("2026-11-14", "2026-11-14", "2026-11-24")).toBe("11月14日");
    expect(formatRangeZh("2025-11-14", "2025-11-14", "2026-11-24")).toBe("2025年11月14日");
  });

  it("counts inclusive calendar days", () => {
    expect(inclusiveDays("2026-11-11", "2026-11-11")).toBe(1);
    expect(inclusiveDays("2026-11-11", "2026-11-25")).toBe(15);
    expect(inclusiveDays("2026-11-05", "2026-11-20")).toBe(16);
    expect(inclusiveDays("2026-09-01", "2026-11-24")).toBe(85);
  });

  it("picks the roving tabindex fallback in priority order", () => {
    expect(defaultTabStop({ year: 2026, month: 11 }, "2026-11-12", "2026-11-24")).toBe("2026-11-12");
    expect(defaultTabStop({ year: 2026, month: 11 }, "2026-10-12", "2026-11-24")).toBe("2026-11-24");
    expect(defaultTabStop({ year: 2026, month: 10 }, "2026-11-12", "2026-11-24")).toBe("2026-10-01");
  });
});
