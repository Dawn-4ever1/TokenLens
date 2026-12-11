import { calendarText } from "../i18n/zh-CN/calendar";
import { addDays, daysBetween, weekStart } from "./range";

export const MIN_DATE = "2000-01-01";

export interface YearMonth {
  year: number;
  /** 1-based calendar month (1..12). */
  month: number;
}

export const MIN_MONTH: YearMonth = { year: 2000, month: 1 };

export interface RangeShortcut {
  id: "7d" | "30d" | "90d" | "last_month" | "ytd";
  label: string;
  from: string;
  to: string;
}

export const WEEKDAYS: readonly { short: string; full: string }[] = [
  { get short() { return calendarText().monShort; }, get full() { return calendarText().monday; } },
  { get short() { return calendarText().tueShort; }, get full() { return calendarText().tuesday; } },
  { get short() { return calendarText().wedShort; }, get full() { return calendarText().wednesday; } },
  { get short() { return calendarText().thuShort; }, get full() { return calendarText().thursday; } },
  { get short() { return calendarText().friShort; }, get full() { return calendarText().friday; } },
  { get short() { return calendarText().satShort; }, get full() { return calendarText().saturday; } },
  { get short() { return calendarText().sunShort; }, get full() { return calendarText().sunday; } },
];

export function parseDate(date: string): { year: number; month: number; day: number } {
  const [year, month, day] = date.split("-").map(Number);
  return { year: year!, month: month!, day: day! };
}

export function formatIsoDate(year: number, month: number, day: number): string {
  return `${String(year).padStart(4, "0")}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
}

export function monthOf(date: string): YearMonth {
  const { year, month } = parseDate(date);
  return { year, month };
}

export function compareMonths(a: YearMonth, b: YearMonth): number {
  return (a.year - b.year) * 12 + (a.month - b.month);
}

export function daysInMonth(year: number, month: number): number {
  return new Date(Date.UTC(year, month, 0)).getUTCDate();
}

export function shiftMonth(ym: YearMonth, delta: number): YearMonth {
  const total = ym.year * 12 + (ym.month - 1) + delta;
  return {
    year: Math.floor(total / 12),
    month: (((total % 12) + 12) % 12) + 1,
  };
}

export function clampMonth(ym: YearMonth, min: YearMonth, max: YearMonth): YearMonth {
  if (compareMonths(ym, min) < 0) return min;
  if (compareMonths(ym, max) > 0) return max;
  return ym;
}

export function clampDate(date: string, min: string, max: string): string {
  if (date < min) return min;
  if (date > max) return max;
  return date;
}

/** Shifts a YYYY-MM-DD date by whole calendar months, clamping the day to the target month length. */
export function shiftDateByMonths(date: string, delta: number): string {
  const { year, month, day } = parseDate(date);
  const target = shiftMonth({ year, month }, delta);
  const maxDay = daysInMonth(target.year, target.month);
  return formatIsoDate(target.year, target.month, Math.min(day, maxDay));
}

/** Monday-first 6×7 month grid (always 42 cells). Cells outside the month are null. */
export function monthGrid(year: number, month: number): (string | null)[] {
  const firstWeekday = new Date(Date.UTC(year, month - 1, 1)).getUTCDay();
  const leading = (firstWeekday + 6) % 7;
  const totalDays = daysInMonth(year, month);
  const cells: (string | null)[] = new Array<string | null>(42).fill(null);
  for (let day = 1; day <= totalDays; day += 1) {
    cells[leading + day - 1] = formatIsoDate(year, month, day);
  }
  return cells;
}

export function rangeShortcuts(today: string): RangeShortcut[] {
  const clampedToday = today < MIN_DATE ? MIN_DATE : today;
  const { year, month } = parseDate(clampedToday);
  const recent = (days: number) => ({
    from: clampDate(addDays(clampedToday, -(days - 1)), MIN_DATE, clampedToday),
    to: clampedToday,
  });
  const prev = shiftMonth({ year, month }, -1);
  const lastMonth =
    compareMonths(prev, MIN_MONTH) < 0
      ? { from: MIN_DATE, to: MIN_DATE }
      : {
          from: formatIsoDate(prev.year, prev.month, 1),
          to: clampDate(formatIsoDate(prev.year, prev.month, daysInMonth(prev.year, prev.month)), MIN_DATE, clampedToday),
        };
  return [
    { id: "7d", label: calendarText().recentWeek, ...recent(7) },
    { id: "30d", label: calendarText().recentMonth, ...recent(30) },
    { id: "90d", label: calendarText().recentQuarter, ...recent(90) },
    { id: "last_month", label: calendarText().lastMonth, ...lastMonth },
    { id: "ytd", label: calendarText().thisYear, from: clampDate(formatIsoDate(year, 1, 1), MIN_DATE, clampedToday), to: clampedToday },
  ];
}

export function inclusiveDays(from: string, to: string): number {
  const [start, end] = from <= to ? [from, to] : [to, from];
  return daysBetween(start, end) + 1;
}

export function formatMonthTitle(ym: YearMonth): string {
  return calendarText().monthTitle({ year: ym.year, month: ym.month });
}

export function formatFullDate(date: string): string {
  const { year, month, day } = parseDate(date);
  return calendarText().fullDate({ year, month, day });
}

export function formatShortDate(date: string): string {
  const { month, day } = parseDate(date);
  return calendarText().shortDate({ month, day });
}

export function formatDate(date: string, includeYear: boolean): string {
  return includeYear ? formatFullDate(date) : formatShortDate(date);
}

export function formatRange(from: string, to: string, today: string): string {
  const todayYear = parseDate(today).year;
  const fromYear = parseDate(from).year;
  const toYear = parseDate(to).year;
  const includeYear = fromYear !== todayYear || toYear !== todayYear || fromYear !== toYear;
  if (from === to) return formatDate(from, includeYear);
  return `${formatDate(from, includeYear)} – ${formatDate(to, includeYear)}`;
}

/** Sunday of the Monday-first calendar week containing `date`. */
export function weekEnd(date: string): string {
  return addDays(weekStart(date), 6);
}

/** Roving tabindex fallback for a visible month: committed end, else today, else 1st of month. */
export function defaultTabStop(ym: YearMonth, committedTo: string | undefined, today: string): string {
  if (committedTo && committedTo >= MIN_DATE && committedTo <= today && compareMonths(monthOf(committedTo), ym) === 0) {
    return committedTo;
  }
  if (today >= MIN_DATE && compareMonths(monthOf(today), ym) === 0) {
    return today;
  }
  return formatIsoDate(ym.year, ym.month, 1);
}
