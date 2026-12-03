import { modelBrand } from "./labels";
import { addDays, daysBetween, type DeviceScope, isValidDate, type Query } from "./range";
import type { Summary } from "./types";

export type Currency = "USD" | "CNY";
export type Cycle = "month" | "year";
export interface Subscription {
  id: string;
  preset: string;
  name: string;
  price: number;
  currency: Currency;
  cycle: Cycle;
  startMonth: string;
  endMonth?: string;
  clients: string[];
  vendors: string[];
  quotaClient?: "claude" | "codex";
}
export interface SubscriptionStore {
  version: 1;
  cnyPerUsd: number;
  items: Subscription[];
}
export const STORE_KEY = "tokenlens.subscriptions.v1";
export const EMPTY_STORE: SubscriptionStore = { version: 1, cnyPerUsd: 7.2, items: [] };
export const MAX_SUBSCRIPTIONS = 20;
export const validRate = (n: unknown): n is number => typeof n === "number" && n >= 1 && n <= 20;

type Preset = Pick<Subscription, "preset" | "name" | "currency" | "clients" | "vendors" | "quotaClient"> & { price?: number };
function preset(
  key: string,
  name: string,
  price: number | undefined,
  clients: string[],
  vendors: string[] = [],
  quotaClient?: Subscription["quotaClient"],
): Preset {
  return {
    preset: key,
    name,
    price,
    clients,
    vendors,
    quotaClient,
    currency: price === undefined && key !== "custom" ? "CNY" : "USD",
  };
}
const google = ["gemini", "antigravity", "antigravity-cli", "antigravity-extension"];
export const PRESETS = [
  preset("claude-pro", "Claude Pro", 20, ["claude"], ["Anthropic"], "claude"),
  preset("claude-max-5x", "Claude Max 5x", 100, ["claude"], ["Anthropic"], "claude"),
  preset("claude-max-20x", "Claude Max 20x", 200, ["claude"], ["Anthropic"], "claude"),
  preset("chatgpt-plus", "ChatGPT Plus", 20, ["codex"], ["OpenAI"], "codex"),
  preset("chatgpt-pro", "ChatGPT Pro", 200, ["codex"], ["OpenAI"], "codex"),
  preset("google-ai-pro", "Google AI Pro", 19.99, google),
  preset("google-ai-ultra", "Google AI Ultra", 249.99, google),
  preset("cursor-pro", "Cursor Pro", 20, ["cursor"]),
  preset("cursor-ultra", "Cursor Ultra", 200, ["cursor"]),
  preset("copilot-pro", "GitHub Copilot Pro", 10, ["copilot"]),
  preset("copilot-pro-plus", "GitHub Copilot Pro+", 39, ["copilot"]),
  preset("glm-coding", "智谱 GLM Coding Plan", undefined, [], ["智谱"]),
  preset("kimi", "Kimi 会员", undefined, [], ["Moonshot"]),
  preset("minimax", "MiniMax Coding Plan", undefined, [], ["MiniMax"]),
  preset("bailian", "阿里云百炼 Coding Plan", undefined, [], ["Qwen"]),
  preset("ark", "火山方舟 Coding Plan", undefined, [], ["字节豆包"]),
  preset("custom", "自定义", undefined, []),
];
export function newSubscription(key: string, month: string): Subscription {
  const p = PRESETS.find((item) => item.preset === key)!;
  return {
    ...p,
    id: crypto.randomUUID(),
    price: p.price ?? 0,
    name: key === "custom" ? "" : p.name,
    cycle: "month",
    startMonth: month,
  };
}
const validMonth = (s: unknown): s is string => typeof s === "string" && isValidDate(s + "-01");
const stringList = (v: unknown): v is string[] =>
  Array.isArray(v) && v.every((s) => typeof s === "string" && s.length > 0 && !s.includes(","));
export function validationError(s: Partial<Subscription>): string | null {
  if (typeof s.name !== "string" || !s.name.trim() || [...s.name.trim()].length > 40) return "名称需填写 1–40 个字。";
  if (typeof s.price !== "number" || !(s.price > 0 && s.price <= 100000)) return "请填写大于 0 且不超过 100,000 的价格。";
  if (!validMonth(s.startMonth) || (s.endMonth !== undefined && (!validMonth(s.endMonth) || s.endMonth < s.startMonth))) {
    return "结束月份不能早于开始月份。";
  }
  if (
    !(s.currency === "USD" || s.currency === "CNY") || !(s.cycle === "year" || s.cycle === "month") ||
    !stringList(s.clients) || !stringList(s.vendors) || !s.id || typeof s.id !== "string" ||
    !PRESETS.some((p) => p.preset === s.preset) ||
    !(s.quotaClient === undefined || s.quotaClient === "claude" || s.quotaClient === "codex")
  ) return "订阅格式无效。";
  return null;
}
export function readStore(value: unknown): SubscriptionStore {
  const s = value as Partial<SubscriptionStore> | null;
  if (s?.version !== 1 || !Array.isArray(s.items)) return EMPTY_STORE;
  const items: Subscription[] = [];
  for (const item of s.items) {
    if (item && !validationError(item) && !items.some((i) => i.id === item.id)) items.push(item);
    if (items.length === MAX_SUBSCRIPTIONS) break;
  }
  return { version: 1, items, cnyPerUsd: validRate(s.cnyPerUsd) ? s.cnyPerUsd : EMPTY_STORE.cnyPerUsd };
}

export interface Span {
  from: string;
  to: string;
}
export type Period = "month" | "last" | "year" | "all";
export function monthEnd(month: string): string {
  const [y, m] = month.slice(0, 7).split("-").map(Number);
  return new Date(Date.UTC(y!, m!, 0)).toISOString().slice(0, 10);
}
export function subscriptionRange(period: Period, today: string, items: Subscription[]): Span {
  const first = today.slice(0, 7) + "-01";
  if (period === "last") {
    const to = addDays(first, -1);
    return { from: to.slice(0, 7) + "-01", to };
  }
  if (period === "all") {
    return {
      from: items.reduce((earliest, s) => s.startMonth < earliest ? s.startMonth : earliest, first.slice(0, 7)) + "-01",
      to: today,
    };
  }
  return { from: period === "year" ? today.slice(0, 4) + "-01-01" : first, to: today };
}
const monthIndex = (date: string) => Number(date.slice(0, 4)) * 12 + Number(date.slice(5, 7));
/** Whole months covered by from..to, counting a partial month by its days (week share cards). */
export function proratedMonths(from: string, to: string): number {
  let n = 0;
  for (let m = from.slice(0, 7); m <= to.slice(0, 7); m = addDays(monthEnd(m), 1).slice(0, 7)) {
    const start = m + "-01" < from ? from : m + "-01";
    const end = monthEnd(m) > to ? to : monthEnd(m);
    n += (daysBetween(start, end) + 1) / Number(monthEnd(m).slice(8));
  }
  return n;
}
export interface Plan {
  item: Subscription;
  span: Span | null;
  fee: number;
  query: Query | null;
}
export function planSubscription(
  item: Subscription,
  range: Span,
  today: string,
  rate: number,
  models: string[],
  deviceScope: DeviceScope,
  byDay = false,
): Plan {
  const from = [range.from, item.startMonth + "-01"].sort()[1]!;
  const to = [range.to, today, item.endMonth ? monthEnd(item.endMonth) : today].sort()[0]!;
  if (from > to) return { item, span: null, fee: 0, query: null };
  const months = byDay ? proratedMonths(from, to) : monthIndex(to) - monthIndex(from) + 1;
  const fee = months * item.price / (item.cycle === "year" ? 12 : 1) / (item.currency === "CNY" ? rate : 1);
  const matching = item.vendors.length ? models.filter((id) => item.vendors.includes(modelBrand(id).label)) : [];
  const query = item.vendors.length && !matching.length ? null : {
    from,
    to,
    deviceScope,
    clients: item.clients.join(",") || undefined,
    models: matching.join(",") || undefined,
  };
  return { item, span: { from, to }, fee, query };
}
export interface Valuation extends Plan {
  value: number | null;
  unpriced: number;
  projected: number | null;
}
export function valueSubscription(
  plan: Plan,
  summary: Pick<Summary, "costUsd" | "unpricedTokens"> | null,
  today: string,
  currentMonth: boolean,
): Valuation {
  const value = summary ? summary.costUsd : (plan.span && !plan.query ? 0 : null);
  const elapsed = plan.span ? daysBetween(plan.span.from, today) + 1 : 0;
  const projected = currentMonth && plan.span?.to === today && elapsed >= 3 && value !== null
    ? value * (daysBetween(plan.span.from, monthEnd(today)) + 1) / elapsed
    : null;
  return { ...plan, value, unpriced: summary?.unpricedTokens ?? 0, projected };
}
const intersects = (a: string[], b: string[]) => !a.length || !b.length || a.some((key) => b.includes(key));
export function totals(rows: Valuation[]) {
  const active = rows.filter((r) => r.span);
  const priced = active.filter((r) => r.value !== null);
  const fee = priced.reduce((n, r) => n + r.fee, 0);
  const value = priced.reduce((n, r) => n + r.value!, 0);
  const projected = priced.length && priced.every((r) => r.projected !== null)
    ? priced.reduce((n, r) => n + r.projected!, 0) / fee
    : null;
  const overlaps: string[] = [];
  active.forEach((a, i) =>
    active.slice(i + 1).forEach((b) => {
      if (
        a.span!.from <= b.span!.to && b.span!.from <= a.span!.to && intersects(a.item.clients, b.item.clients) &&
        intersects(a.item.vendors, b.item.vendors)
      ) {
        overlaps.push(`「${a.item.name}」和「${b.item.name}」的统计范围有重叠，合计可能重复计算`);
      }
    })
  );
  return { fee, value, projected, overlaps, priced, ratio: fee > 0 ? value / fee : null };
}
export function roiLabel(ratio: number): string {
  return ratio >= 1 ? `回本 ${ratio.toFixed(1)} 倍` : `已回本 ${Math.round(ratio * 100)}%`;
}
export function projectionLabel(ratio: number): string {
  return `按目前速度，月底约回本 ${ratio >= 1 ? ratio.toFixed(1) + " 倍" : Math.round(ratio * 100) + "%"}`;
}
export function money(n: number): string {
  const digits = n >= 100 ? 0 : 2;
  return "$" + n.toLocaleString("en-US", { minimumFractionDigits: digits, maximumFractionDigits: digits });
}
