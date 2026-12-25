import { quotaFormatText } from "../i18n/zh-CN/quotaFormat";
import type { QuotaWindow } from "./types";

const HOUR_MINUTES = 60;
const DAY_MINUTES = 24 * HOUR_MINUTES;
const WEEK_MINUTES = 7 * DAY_MINUTES;
const MINUTE_MS = 60_000;

type QuotaPace = "fast" | "onTrack" | "comfortable";
type QuotaForecast =
  | { kind: "stale" | "early" | "unused" }
  | { kind: "untilReset" | "due"; pace: QuotaPace }
  | { kind: "remaining"; pace: QuotaPace; remainingMs: number };

interface QuotaProgress {
  elapsed: number;
  forecast: QuotaForecast | null;
}

/** Extrapolate the average from window start to the last reading. The marker and
 * the forecast countdown use wall-clock time, never a projected used percentage. */
export function quotaProgress(window: QuotaWindow, updatedAt: string | null, now: number): QuotaProgress | null {
  const reset = Date.parse(window.resetsAt ?? "");
  const span = (window.minutes ?? 0) * MINUTE_MS;
  if (!Number.isFinite(reset) || !Number.isFinite(span) || span <= 0 || !Number.isFinite(now)) return null;
  const start = reset - span;
  if (now < start || now >= reset) return null;

  const reading = Date.parse(updatedAt ?? "");
  const elapsed = (now - start) / span;
  const result = (forecast: QuotaForecast | null) => ({ elapsed, forecast });
  const used = window.usedPercent / 100;
  if (!(reading >= start && reading <= now) || !(used >= 0 && used < 1)) return result(null);
  if (now - reading > Math.min(span / 10, 6 * HOUR_MINUTES * MINUTE_MS)) return result({ kind: "stale" });
  if (used === 0) return result({ kind: "unused" });

  const observedMs = reading - start;
  // Avoid projecting a full week from the first few minutes of rounded usage.
  if (observedMs < span / 20) return result({ kind: "early" });
  const projected = used / (observedMs / span);
  const pace = projected > 1 ? "fast" : projected < 0.8 ? "comfortable" : "onTrack";
  if (projected <= 1) return result({ kind: "untilReset", pace });

  const remainingMs = span / projected - (now - start);
  if (remainingMs <= 0) return result({ kind: "due", pace });
  return result({ kind: "remaining", pace, remainingMs });
}

/** A short, localized duration for a forecast before the next reset. */
export function forecastDuration(ms: number): string {
  const minutes = Math.floor(ms / MINUTE_MS);
  const text = quotaFormatText();
  if (minutes < 1) return text.underMinute;
  const days = Math.floor(minutes / DAY_MINUTES);
  const hours = Math.floor((minutes % DAY_MINUTES) / HOUR_MINUTES);
  if (days > 0) return text.forecastDays({ days, hours });
  return text.forecastHours({ hours, minutes: minutes % HOUR_MINUTES });
}

/** "5 小时", "本周", "本周 · Opus": the names the agents' own /usage screens use. */
export function windowLabel(window: Pick<QuotaWindow, "minutes" | "scope">): string {
  const { minutes } = window;
  // Model names stay as they are; this one is a word.
  const scope = window.scope === "Messages" ? quotaFormatText().messages : window.scope;
  let base: string;
  if (minutes === null) base = "";
  else if (minutes === WEEK_MINUTES) base = quotaFormatText().week;
  else if (minutes === DAY_MINUTES) base = quotaFormatText().today;
  else if (minutes % DAY_MINUTES === 0) base = quotaFormatText().days({ days: minutes / DAY_MINUTES });
  else if (minutes % HOUR_MINUTES === 0) base = quotaFormatText().hours({ hours: minutes / HOUR_MINUTES });
  else base = quotaFormatText().minutes({ minutes });
  if (base && scope) return `${base} · ${scope}`;
  return base || scope || quotaFormatText().other;
}

/** True once the window renewed after the agent's last reading. */
export function hasReset(window: Pick<QuotaWindow, "resetsAt">, now = Date.now()): boolean {
  if (!window.resetsAt) return false;
  const at = Date.parse(window.resetsAt);
  return Number.isFinite(at) && at <= now;
}

/** "2 小时 25 分后重置"; `null` without a reset time or once it has passed. */
export function resetCountdown(resetsAt: string | null, now = Date.now()): string | null {
  if (!resetsAt) return null;
  const at = Date.parse(resetsAt);
  if (!Number.isFinite(at) || at <= now) return null;
  const minutes = Math.max(1, Math.ceil((at - now) / 60_000));
  if (minutes < HOUR_MINUTES) return quotaFormatText().resetMinutes({ minutes });
  const days = Math.floor(minutes / DAY_MINUTES);
  const hours = Math.floor((minutes % DAY_MINUTES) / HOUR_MINUTES);
  if (days > 0) return hours > 0 ? quotaFormatText().resetDaysHours({ days, hours }) : quotaFormatText().resetDays({ days });
  const rest = minutes % HOUR_MINUTES;
  return rest > 0 ? quotaFormatText().resetHoursMinutes({ hours, minutes: rest }) : quotaFormatText().resetHours({ hours });
}

export type QuotaTone = "normal" | "warn" | "bad";

/** Darker from 80%, red once used up. */
export function quotaTone(usedPercent: number): QuotaTone {
  if (usedPercent >= 100) return "bad";
  if (usedPercent >= 80) return "warn";
  return "normal";
}

/** "已用 34%"; whole numbers, as the agents show them. */
export function usedText(usedPercent: number): string {
  if (usedPercent >= 100) return quotaFormatText().reached;
  return quotaFormatText().used({ percent: Math.round(Math.min(100, Math.max(0, usedPercent))) });
}
