import { clientColor, clientLabel, modelBrand, modelLabel } from "./labels";
import { addDays, weekStart } from "./range";
import { money, roiLabel, type Span, totals, type Valuation } from "./subscriptions";
import type { HeatCell, HeatDay, Slice, Summary } from "./types";

export type ReportPeriod = "week" | "month" | "year";
export const reportTitle = { week: "周报", month: "月报", year: "年度报告" };
export function bannerYear(today: string): number | null {
  const month = today.slice(5, 7);
  return month === "12" ? +today.slice(0, 4) : month === "01" ? +today.slice(0, 4) - 1 : null;
}
export function reportRange(period: ReportPeriod, today: string): Span {
  const year = bannerYear(today) ?? Number(today.slice(0, 4));
  switch (period) {
    case "year":
      return { from: year + "-01-01", to: today.startsWith(String(year)) ? today : year + "-12-31" };
    case "month":
      return { from: today.slice(0, 7) + "-01", to: today };
    case "week":
      return { from: weekStart(today), to: today };
  }
}
export function cnCompact(n: number): string {
  if (n < 10000) return Math.round(n).toLocaleString("en-US");
  const yi = n >= 1e8;
  const v = n / (yi ? 1e8 : 1e4);
  const digits = v < 10 ? 2 : v < 100 ? 1 : 0;
  return v.toLocaleString("en-US", { minimumFractionDigits: digits, maximumFractionDigits: digits }) + (yi ? " 亿" : " 万");
}
export function truncateUnits(text: string, limit: number): string {
  const chars = [...text];
  const units = (c: string) =>
    /[\u1100-\u11ff\u2e80-\ua4cf\uac00-\ud7a3\uf900-\ufaff\uff01-\uff60\u{10000}-\u{10ffff}]/u.test(c) ? 2 : 1;
  if (chars.reduce((n, c) => n + units(c), 0) <= limit) return text;
  let used = 0, result = "";
  for (const c of chars) {
    used += units(c);
    if (used > limit - 2) break;
    result += c;
  }
  return result + "…";
}
export function longestStreak(days: Pick<HeatDay, "date" | "totalTokens">[]): number {
  const dates = [...new Set(days.filter((d) => d.totalTokens > 0).map((d) => d.date))].sort();
  let longest = 0, run = 0;
  dates.forEach((d, i) => {
    run = i && addDays(dates[i - 1]!, 1) === d ? run + 1 : 1;
    longest = Math.max(longest, run);
  });
  return longest;
}
export function rhythm(cells: HeatCell[], messages: number): string | null {
  if (messages < 50) return null;
  const hours = Array<number>(24).fill(0);
  let total = 0, night = 0, weekend = 0;
  for (const { hour, weekday, totalTokens: n } of cells) {
    hours[hour] = (hours[hour] ?? 0) + n;
    total += n;
    if (hour >= 22 || hour <= 4) night += n;
    if (weekday >= 5) weekend += n; // dashboard.rs counts Monday as zero.
  }
  if (!total) return null;
  const peak = hours.indexOf(Math.max(...hours));
  const persona = night / total >= 0.30
    ? "夜猫子"
    : weekend / total >= 0.35
    ? "周末战士"
    : peak >= 5 && peak <= 8
    ? "早鸟"
    : peak >= 9 && peak <= 18
    ? "朝九晚五"
    : "晚间冲刺";
  return `${persona} · 最常在 ${peak} 点写代码`;
}

// Labels are user-controlled. Never print a path, email or control sequence even in a name.
function publicName(value: string, fallback: string, showMoney: boolean) {
  if (!value || /[/\\@\u0000-\u001f\u007f]/.test(value)) return fallback;
  return (showMoney ? value : value.replace(/[$¥￥]/g, "")).trim() || fallback;
}
export interface ShareInputs {
  period: ReportPeriod;
  range: Span;
  summary: Summary;
  days: HeatDay[];
  cells: HeatCell[];
  rows: Valuation[];
  deviceCount: number;
  showMoney: boolean;
  showRoi: boolean;
}
export function buildShareCardModel(
  { period, range, summary: s, days, cells, rows, deviceCount, showMoney, showRoi }: ShareInputs,
) {
  function rank(items: Slice[], isTool: boolean) {
    return items.filter((v) => v.totalTokens > 0).sort((a, b) => b.totalTokens - a.totalTokens).slice(0, isTool ? 4 : 3).map(
      ({ key, totalTokens }) => {
        // Provider/model is a valid model ID. Absolute paths and arbitrary nested paths aren't.
        const label = isTool ? clientLabel(key) : /^(?:[\w.-]+\/)?[^/\\:]+$/.test(key) ? modelLabel(key) : "";
        return {
          name: publicName(label, isTool ? "其他工具" : "其他模型", showMoney),
          color: isTool ? clientColor(key) : modelBrand(key).color,
          fraction: s.totalTokens ? totalTokens / s.totalTokens : 0,
        };
      },
    );
  }
  const total = totals(rows);
  const roi = showRoi && total.ratio !== null
    ? {
      label: roiLabel(total.ratio),
      cost: showMoney
        ? `订阅${period === "week" ? "按天折算" : "花了"} ${money(total.fee)}，用出了 ${money(total.value)} 的 API 价值`
        : period === "week"
        ? "订阅费按天折算"
        : null,
      items: total.priced.slice(0, 3).map((r) => ({
        name: publicName(r.item.name, "我的订阅", showMoney),
        label: roiLabel(r.value! / r.fee),
      })),
    }
    : null;
  const dayLabel = (day: string) => `${+day.slice(5, 7)}.${+day.slice(8)}`;
  const periodLabel = period === "week"
    ? dayLabel(range.from) + " – " + dayLabel(range.to)
    : period === "month"
    ? `${range.from.slice(0, 4)} 年 ${+range.from.slice(5, 7)} 月`
    : range.from.slice(0, 4) + " 年度";
  const hit = "缓存命中 " + (s.cacheHitRate === null ? "—" : Math.round(s.cacheHitRate * 100) + "%");
  const bounded = days.filter((d) => d.date >= range.from && d.date <= range.to);
  return {
    period,
    periodLabel,
    from: range.from,
    title: "我的 AI 编程" + reportTitle[period],
    tokens: cnCompact(s.totalTokens),
    detail: showMoney && s.costUsd !== null
      ? `按 API 价约 ${money(s.costUsd)} · ${hit}`
      : `${hit} · ${s.sessionCount.toLocaleString("en-US")} 个会话`,
    roi,
    active: s.activeDays,
    streak: longestStreak(bounded),
    sessions: s.sessionCount,
    toolCount: s.byClient.length,
    tools: rank(s.byClient, true),
    models: rank(s.byModel, false),
    deviceCount,
    activity: bounded.map(({ date, totalTokens }) => ({ date, totalTokens })),
    rhythm: rhythm(cells, s.messageCount),
  };
}
export type ShareModel = ReturnType<typeof buildShareCardModel>;
