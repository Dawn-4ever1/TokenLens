import { currentLocale } from "../i18n/locale";
import { formatText } from "../i18n/zh-CN/format";
import { exact } from "../i18n/number";
export { exact };

/** K/M/B with about three significant digits; exact value belongs in a tooltip. */
export function compact(value: number): string {
  if (!Number.isFinite(value)) return "—";
  const abs = Math.abs(value);
  if (abs < 1e4) return exact(Math.round(value));
  const units: [number, string][] = [
    [1e3, "K"],
    [1e6, "M"],
    [1e9, "B"],
    [1e12, "T"],
  ];
  let index = abs >= 1e12 ? 3 : abs >= 1e9 ? 2 : abs >= 1e6 ? 1 : 0;
  for (;;) {
    const [divisor, suffix] = units[index]!;
    const scaled = abs / divisor;
    const digits = scaled >= 100 ? 0 : scaled >= 10 ? 1 : 2;
    const text = scaled.toFixed(digits);
    if (Number(text) >= 1000 && index < units.length - 1) {
      index += 1;
      continue;
    }
    const trimmed = text.includes(".") ? text.replace(/0+$/, "").replace(/\.$/, "") : text;
    return `${value < 0 ? "-" : ""}${trimmed}${suffix}`;
  }
}

export function percent(rate: number | null | undefined, digits = 1): string {
  if (rate === null || rate === undefined || !Number.isFinite(rate)) return "—";
  return `${(rate * 100).toFixed(digits)}%`;
}

export function share(part: number, whole: number): number | null {
  return whole > 0 && Number.isFinite(part) && Number.isFinite(whole) ? part / whole : null;
}

export function usd(value: number | null | undefined): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return "—";
  const sign = value < 0 ? "-" : "";
  const abs = Math.abs(value);
  if (abs > 0 && abs < 0.01) return `${sign}<$0.01`;
  if (abs >= 1000) return `${sign}$${compact(abs)}`;
  return `${sign}$${abs.toFixed(2)}`;
}

export function credits(value: number | null | undefined): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return "—";
  return Math.abs(value) >= 1000 ? compact(value) : value.toFixed(Math.abs(value) >= 100 ? 0 : 1);
}

export function toMs(value: string | number | null | undefined): number | null {
  if (value === null || value === undefined) return null;
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  const ms = Date.parse(value);
  return Number.isNaN(ms) ? null : ms;
}

export function relativeTime(value: string | number | null | undefined, now = Date.now(), timeZone?: string): string {
  const ms = toMs(value);
  if (ms === null) return formatText().never;
  const seconds = Math.max(0, Math.round((now - ms) / 1000));
  if (seconds < 60) return formatText().justNow;
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return formatText().minutesAgo({ minutes });
  const hours = Math.round(minutes / 60);
  if (hours < 48) return formatText().hoursAgo({ hours });
  const days = Math.round(hours / 24);
  if (days < 60) return formatText().daysAgo({ days });
  return dateTime(ms, timeZone, false, true);
}

const formatters = new Map<string, Intl.DateTimeFormat>();
function formatter(timeZone: string | undefined, withTime: boolean, withYear: boolean) {
  const key = `${currentLocale()}|${timeZone}|${withTime}|${withYear}`;
  let found = formatters.get(key);
  if (!found) {
    found = new Intl.DateTimeFormat(currentLocale(), {
      timeZone,
      year: withYear ? "numeric" : undefined,
      month: currentLocale() === "en" ? "short" : "2-digit",
      day: currentLocale() === "en" ? "numeric" : "2-digit",
      hour: withTime ? "2-digit" : undefined,
      minute: withTime ? "2-digit" : undefined,
      hourCycle: "h23",
    });
    formatters.set(key, found);
  }
  return found;
}

export function dateTime(
  value: string | number | null | undefined,
  timeZone?: string,
  withTime = true,
  withYear = false,
): string {
  const ms = toMs(value);
  if (ms === null) return "—";
  return formatter(timeZone, withTime, withYear).format(ms).replace(/\//g, "-");
}

export function duration(ms: number | null | undefined): string {
  if (ms === null || ms === undefined || !Number.isFinite(ms)) return "—";
  const clamped = Math.max(0, ms);
  if (clamped < 1000) return formatText().milliseconds({ milliseconds: Math.round(clamped) });
  const seconds = Math.round(clamped / 1000);
  if (seconds < 60) return formatText().seconds({ seconds });
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return seconds % 60 ? formatText().minutesSeconds({ minutes, seconds: seconds % 60 }) : formatText().minutes({ minutes });
  const hours = Math.floor(minutes / 60);
  return minutes % 60 ? formatText().hoursMinutes({ hours, minutes: minutes % 60 }) : formatText().hours({ hours });
}

/** Formats short latencies like TTFT: ms under 1 s, tenths of a second under 10 s, then `duration`. */
export function latency(ms: number | null | undefined): string {
  if (ms === null || ms === undefined || !Number.isFinite(ms) || ms < 0) return "—";
  if (ms < 999.5) return formatText().milliseconds({ milliseconds: Math.round(ms) });
  if (ms < 9_950) {
    const seconds = Math.round(ms / 100) / 10;
    return formatText().seconds({ seconds });
  }
  return duration(ms);
}

export function tpsNumber(value: number | null | undefined): string {
  if (value === null || value === undefined || !Number.isFinite(value) || value < 0) return "—";
  if (value === 0) return "0";
  if (value < 0.1) return "<0.1";
  if (value < 99.95) return value.toFixed(1);
  const rounded = Math.round(value);
  return rounded >= 10_000 ? compact(rounded) : exact(rounded);
}

export function tokensPerSecond(value: number | null | undefined): string {
  const num = tpsNumber(value);
  return num === "—" ? num : `${num} tok/s`;
}

export function shortId(id: string, length = 8): string {
  return id.length > length + 2 ? `${id.slice(0, length)}…` : id;
}

function weekdays() {
  return [formatText().sunday, formatText().monday, formatText().tuesday, formatText().wednesday, formatText().thursday, formatText().friday, formatText().saturday];
}

/** "YYYY-MM-DD" → "周一".."周日" (empty string if malformed). */
export function weekdayLabel(date: string): string {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return "";
  const [y, m, d] = date.split("-").map(Number);
  const dt = new Date(Date.UTC(y!, m! - 1, d!));
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== m! - 1 || dt.getUTCDate() !== d) return "";
  return weekdays()[dt.getUTCDay()] ?? "";
}

/** "YYYY-MM-DD" → "11/10". */
export function shortDayLabel(date: string): string {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return date;
  const [, m, d] = date.split("-");
  return currentLocale() === "en" ? dayLabel(date) : `${Number(m)}/${Number(d)}`;
}

/** "YYYY-MM-DD" → "11月10日" (or with year). */
export function dayLabel(date: string, withYear = false): string {
  const [y, m, d] = date.split("-");
  if (!m || !d) return date;
  const core = formatText().dayMonth({ month: Number(m), day: Number(d) });
  return withYear ? formatText().yearDay({ year: y, date: core }) : core;
}

export function bucketLabel(bucket: string, kind: "hour" | "day" | "week" | "month", shortWeek = false): string {
  switch (kind) {
    case "hour":
      return formatText().hourBucket({ date: dayLabel(bucket.slice(0, 10)), hour: bucket.slice(11, 13) });
    case "day":
      return dayLabel(bucket);
    case "week":
      return shortWeek ? dayLabel(bucket) : formatText().weekBucket({ start: dayLabel(bucket) });
    case "month": {
      const [y, m] = bucket.split("-");
      return formatText().monthBucket({ year: y, month: Number(m) });
    }
  }
}

export function escapeHtml(text: string): string {
  return text.replace(/[&<>"']/g, (ch) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[ch]!);
}
