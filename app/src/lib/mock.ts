// Browser-only development backend with synthetic data. Never loaded in the
// Tauri app (api.ts only imports it when not running inside Tauri, in dev).
import type {
  AppStatus, Breakdown, Caveat, DeviceStatus, Devices, FilterOptions, Health, Heatmap, HookClient, HookClientStatus,
  Leaderboard, LeaderboardPeriod, LeaderboardProfile, LeaderboardSource, LeaderboardToolKey, LeaderboardToolTokens,
  Measures, PetGrowthInfo, PetGrowthRules, PetLiveStatus, PetNotificationPermission, PetNotificationStatus,
  PetNotificationTestResult, PetPublicLiveTask, PetSettings, PetSize, PetSnapshot, PetState, PetTaskDecision,
  Point, Precision, SessionDetail, SessionPage, SessionSummary, SessionTurn, SystemNotificationMode,
  Quotas, Slice, Subagent, T3LiveStatus, Timeseries, UpdateStatus,
} from "./types";
import { ApiError } from "./types";
import { addDays, todayIn, weekStart } from "./range";
import { summarizeSessionSpeed } from "./speed";

const TZ = "Asia/Shanghai";
const OFFSET_MS = 8 * 3_600_000;
const HOUR = 3_600_000;
const DAY = 24 * HOUR;

interface Ev {
  ts: number;
  device: string;
  client: string;
  model: string;
  session: string;
  root: string;
  sub: boolean;
  turnStart: boolean;
  input: number;
  output: number;
  cr: number;
  cw: number;
  reasoning: number;
  cost: number | null;
  credits: number | null;
  precision: Precision;
  title?: string;
  project?: string;
  noTtft?: boolean;
  toolMs?: number;
}

function rng(seed: number) {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// English-only user data for UI copy scans, independent of the active UI language.
const englishFixture = typeof location !== "undefined" && new URLSearchParams(location.search).has("english-fixture");
const DEVICES = [
  { id: "dev_mock_mbp", name: "MacBook Pro", platform: "macos", form: "laptop", weight: 0.45, seen: 2 * 60_000 },
  { id: "dev_mock_mini", name: "Mac mini", platform: "macos", form: "desktop", weight: 0.3, seen: 7 * 60_000 },
  { id: "dev_mock_win", name: englishFixture ? "Windows desktop" : "Windows 台式机", platform: "windows", form: "desktop", weight: 0.2, seen: 5 * HOUR },
  { id: "dev_mock_old", name: englishFixture ? "Old laptop" : "旧笔记本", platform: "windows", form: "laptop", weight: 0.05, seen: 5 * DAY },
];

const CLIENTS: { id: string; weight: number; models: string[]; priced: boolean; precision: Precision }[] = [
  { id: "claude", weight: 0.38, models: ["claude-sonnet-4-5-20250929", "claude-opus-4-1-20250805", "claude-haiku-4-5-20251001"], priced: true, precision: "measured" },
  { id: "codex", weight: 0.24, models: ["gpt-5-codex", "gpt-5"], priced: true, precision: "measured" },
  { id: "qoder-intl", weight: 0.16, models: ["qoder-auto", "qoder-performance"], priced: false, precision: "estimated" },
  { id: "dsh", weight: 0.09, models: ["deepseek-v3.2"], priced: false, precision: "measured" },
  { id: "zcode", weight: 0.08, models: ["glm-4.6"], priced: false, precision: "measured" },
  { id: "openclaw", weight: 0.05, models: ["kimi-k2-0905"], priced: false, precision: "measured" },
];

const PROJECTS = ["prj_a1f3", "prj_7c2e", "prj_d940", undefined, undefined];

function pick<T extends { weight: number }>(items: T[], r: number): T {
  let acc = 0;
  for (const item of items) {
    acc += item.weight;
    if (r <= acc) return item;
  }
  return items[items.length - 1]!;
}

let cache: { events: Ev[]; now: number } | null = null;

function rawEvents(): Ev[] {
  const now = Date.now();
  if (cache && now - cache.now < 60_000) return cache.events;
  const out: Ev[] = [];
  const today = Math.floor((now + OFFSET_MS) / DAY) * DAY - OFFSET_MS;
  let n = 0;
  for (let day = 150; day >= 0; day--) {
    const rand = rng(20261110 + day * 7919);
    const start = today - day * DAY;
    const weekday = new Date(start + OFFSET_MS).getUTCDay();
    const busy = weekday === 0 || weekday === 6 ? 0.45 : 1;
    const growth = 0.55 + (150 - day) / 220;
    const spike = day === 23 || day === 61 ? 3 : 1;
    const sessions = Math.round((2 + rand() * 4) * busy * growth * spike);
    for (let s = 0; s < sessions; s++) {
      const device = pick(DEVICES, rand());
      const client = pick(CLIENTS, rand());
      const hour = [10, 11, 14, 15, 16, 17, 20, 21, 22, 23][Math.floor(rand() * 10)]!;
      let ts = start + hour * HOUR + Math.floor(rand() * HOUR);
      if (ts > now - 5 * 60_000) continue;
      if (device.id === "dev_mock_old" && ts > now - 5 * DAY) continue;
      if (device.id === "dev_mock_win" && ts > now - 5 * HOUR) continue;
      const root = `${client.id === "codex" ? "rollout" : "sess"}-${(n++).toString(36).padStart(6, "0")}`;
      const project = PROJECTS[Math.floor(rand() * PROJECTS.length)];
      const model = client.models[Math.floor(rand() * client.models.length)]!;
      const turns = 1 + Math.floor(rand() * rand() * 22);
      const streams: { session: string; sub: boolean }[] = [{ session: root, sub: false }];
      if ((client.id === "claude" || client.id === "dsh") && rand() < 0.3) {
        for (let k = 0; k < 1 + Math.floor(rand() * 3); k++) streams.push({ session: `${root}-agent-${k}`, sub: true });
      }
      for (let t = 0; t < turns; t++) {
        const stream = t > 1 && rand() < 0.25 ? streams[Math.floor(rand() * streams.length)]! : streams[0]!;
        const messages = 1 + Math.floor(rand() * 5);
        for (let m = 0; m < messages; m++) {
          ts += 4_000 + Math.floor(rand() * 40_000);
          if (ts > now) break;
          const cr = Math.floor((15_000 + rand() * 120_000) * (1 + t / 12));
          const cw = rand() < 0.4 ? Math.floor(rand() * 9_000) : 0;
          const input = Math.floor(80 + rand() * 2_500);
          const output = Math.floor(150 + rand() * 3_200);
          const reasoning = client.id === "codex" || (client.id === "dsh" && rand() < 0.4) ? Math.floor(rand() * 1_800) : 0;
          const tokens = input + output + cr + cw + reasoning;
          out.push({
            ts, device: device.id, client: client.id, model, session: stream.session, root, sub: stream.sub,
            turnStart: m === 0, input, output, cr, cw, reasoning,
            cost: client.priced ? (input * 3 + output * 15 + cr * 0.3 + cw * 3.75 + reasoning * 15) / 1e6 : null,
            credits: client.precision === "estimated" ? Math.round(tokens / 9_000 * 10) / 10 : null,
            precision: client.precision,
            title: t === 0 && m === 0 ? `${client.id} ${englishFixture ? "sample session" : "示例会话"} ${root}` : undefined,
            project,
          });
        }
        ts += 30_000 + Math.floor(rand() * 8 * 60_000);
      }
    }
  }
  if (params.has("usage-insights")) {
    const root = "sess-usage-insights";
    out.push(...[
      { ago: 4, cr: 8192, cw: 1024, cost: 0.031, sub: false, toolMs: 2_800 },
      { ago: 3, cr: 4096, cw: 2048, cost: 0.021, sub: true, toolMs: 1_500 },
      { ago: 2, cr: 4096, cw: 2048, cost: 0.032, sub: false, toolMs: 1_900 },
    ].map(({ ago, cr, cw, cost, sub, toolMs }, index): Ev => ({
      ts: now - ago * 60_000,
      device: "dev_mock_mbp",
      client: "dsh",
      model: "deepseek-v3.2",
      session: sub ? `${root}-worker` : root,
      root,
      sub,
      turnStart: true,
      input: 256,
      output: 512,
      cr,
      cw,
      reasoning: 0,
      cost: sub && params.get("usage-insights") === "unpriced" ? null : cost,
      credits: null,
      precision: "measured",
      title: index === 0 ? (englishFixture ? "Usage insights demo" : "用量洞察示例") : undefined,
      toolMs,
    })));
  }
  if (params.has("tps-fixture")) {
    out.push(
      {
        ts: now - 3 * 60_000,
        device: "dev_mock_mbp",
        client: "dsh",
        model: "deepseek/deepseek-r1-extended-thinking-preview-long-variant",
        session: "sess-tps-long-model",
        root: "sess-tps-long-model",
        sub: false,
        turnStart: true,
        input: 2_000,
        output: 1_800,
        cr: 55_000_000,
        cw: 0,
        reasoning: 400,
        cost: 16.5,
        credits: null,
        precision: "measured",
        title: englishFixture ? "Long model name speed fixture" : "超长模型名速度示例",
        toolMs: 3_200,
      },
      {
        ts: now - 2 * 60_000,
        device: "dev_mock_mbp",
        client: "dsh",
        model: "deepseek-zero-output-probe",
        session: "sess-tps-zero",
        root: "sess-tps-zero",
        sub: false,
        turnStart: true,
        input: 2_000,
        output: 0,
        cr: 60_000_000,
        cw: 0,
        reasoning: 0,
        cost: 18,
        credits: null,
        precision: "measured",
        title: englishFixture ? "Zero output speed fixture" : "零输出实测示例",
      },
      {
        ts: now - 1 * 60_000,
        device: "dev_mock_mbp",
        client: "dsh",
        model: "deepseek-v3.2",
        session: "sess-tps-no-ttft",
        root: "sess-tps-no-ttft",
        sub: false,
        turnStart: true,
        input: 1_200,
        output: 900,
        cr: 24_000,
        cw: 0,
        reasoning: 0,
        cost: 0.04,
        credits: null,
        precision: "measured",
        title: englishFixture ? "Missing TTFT speed fixture" : "缺首段计时示例",
        noTtft: true,
        toolMs: 2_600,
      },
    );
  }
  out.sort((a, b) => a.ts - b.ts);
  cache = { events: out, now };
  return out;
}

/** The local store contains this computer only; server views share the tenant's devices. */
function events(): Ev[] {
  const all = rawEvents();
  // The local store always remains intact. While signed out it is the only
  // readable source; after reconnecting, current cloud membership controls
  // visibility just as it does for the device list and filter options.
  if (state.mode === "local") return all.filter((event) => event.device === "dev_mock_mbp");
  return all.filter((event) => event.device === "dev_mock_mbp" || !revoked.has(event.device));
}

const localDate = (ts: number) => new Date(ts + OFFSET_MS).toISOString().slice(0, 10);
const iso = (ts: number) => new Date(ts).toISOString().replace(/\.\d{3}Z$/, "Z");
const total = (e: Ev) => e.input + e.output + e.cr + e.cw + e.reasoning;
const list = (raw?: string) => (raw ? raw.split(",").filter(Boolean) : []);

function precisionOf(items: Ev[]): Precision {
  const set = new Set(items.map((e) => e.precision));
  if (set.size === 0) return "unknown";
  if (set.size === 1) return [...set][0]!;
  return "mixed";
}

function breakdown(items: Ev[]): Breakdown {
  const b = { totalTokens: 0, inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, reasoningTokens: 0 };
  for (const e of items) {
    b.inputTokens += e.input;
    b.outputTokens += e.output;
    b.cacheReadTokens += e.cr;
    b.cacheWriteTokens += e.cw;
    b.reasoningTokens += e.reasoning;
  }
  b.totalTokens = b.inputTokens + b.outputTokens + b.cacheReadTokens + b.cacheWriteTokens + b.reasoningTokens;
  return b;
}

function measures(items: Ev[]): Measures {
  const b = breakdown(items);
  const priced = items.filter((e) => e.cost !== null);
  const credited = items.filter((e) => e.credits !== null);
  const denominator = b.inputTokens + b.cacheReadTokens + b.cacheWriteTokens;
  return {
    ...b,
    costUsd: priced.length ? priced.reduce((sum, e) => sum + e.cost!, 0) : null,
    unpricedTokens: items.filter((e) => e.cost === null && e.credits === null).reduce((sum, e) => sum + total(e), 0),
    credits: credited.length ? credited.reduce((sum, e) => sum + e.credits!, 0) : null,
    messageCount: items.length,
    cacheHitRate: denominator ? b.cacheReadTokens / denominator : null,
    precision: precisionOf(items),
  };
}

function point(items: Ev[]): Point {
  const m = measures(items);
  return { ...breakdown(items), costUsd: m.costUsd ?? 0, unpricedTokens: m.unpricedTokens, messageCount: m.messageCount };
}

type Q = Record<string, string>;

function span(all: Ev[], q: Q) {
  const today = todayIn(TZ);
  const from = q.from ?? (all.length ? localDate(all[0]!.ts) : today);
  const lastDay = all.length ? localDate(all[all.length - 1]!.ts) : today;
  const to = q.to ?? (lastDay > today ? lastDay : today);
  if (from > to) throw new ApiError("bad_request", 400);
  return { from, to, timeZone: TZ };
}

function filtered(q: Q, ignoreRange = false) {
  const devices = list(q.devices);
  const clients = list(q.clients);
  const models = list(q.models);
  const projects = list(q.projects);
  const base = events().filter(
    (e) =>
      (!devices.length || devices.includes(e.device)) &&
      (q.deviceScope !== "current" || e.device === state.deviceId) &&
      (q.deviceScope !== "other" || e.device !== state.deviceId) &&
      (!clients.length || clients.includes(e.client)) &&
      (!models.length || models.includes(e.model)) &&
      (!projects.length || projects.includes(e.project ?? "__none__")),
  );
  const range = span(base, q);
  const items = ignoreRange ? base : base.filter((e) => {
    const d = localDate(e.ts);
    return d >= range.from && d <= range.to;
  });
  return { items, range };
}

function groupKey(e: Ev, by: string): string {
  switch (by) {
    case "client": return e.client;
    case "model": return e.model;
    case "device": return e.device;
    case "project": return e.project ?? "__none__";
    default: return "total";
  }
}

function labelOf(key: string, by: string): string {
  if (by === "device") return renamed.get(key) ?? DEVICES.find((d) => d.id === key)?.name ?? key;
  if (by === "project" && key === "__none__") return "未标记项目";
  if (key === "__other__") return "其他";
  return key;
}

function slices(items: Ev[], by: string): Slice[] {
  const groups = new Map<string, Ev[]>();
  for (const e of items) {
    const key = groupKey(e, by);
    let group = groups.get(key);
    if (!group) groups.set(key, (group = []));
    group.push(e);
  }
  return [...groups.entries()]
    .map(([key, group]) => ({ key, label: labelOf(key, by), ...measures(group) }))
    .sort((a, b) => b.totalTokens - a.totalTokens);
}

function caveats(items: Ev[], devices: DeviceStatus[] = []): Caveat[] {
  const out: Caveat[] = [];
  const m = measures(items);
  if (items.some((e) => e.precision === "estimated")) {
    out.push({ code: "estimated_qoder", severity: "info", message: "Qoder 的 token 由 credits × 校准汇率折算，不是官方计数" });
  }
  if (items.some((e) => e.precision === "unknown")) {
    out.push({ code: "unknown_precision", severity: "info", message: "部分 token 来自未核查的工具，可能含按字数估算" });
  }
  if (m.costUsd !== null) {
    out.push({ code: "estimated_cost", severity: "info", message: `成本按 ${todayIn(TZ)} 的公开价格估算，是 API 等价金额，不是账单` });
  }
  if (m.unpricedTokens > 0) {
    out.push({ code: "unpriced_tokens", severity: "warning", message: `${m.unpricedTokens.toLocaleString("en-US")} tokens 没有价格，成本偏低` });
  }
  for (const d of devices) {
    if (d.connection === "long_offline") {
      out.push({ code: "device_long_offline", severity: "warning", deviceId: d.deviceId, message: `${d.displayName} 已超过 3 天没有上线，请确认它的采集端是否还在自启动` });
    }
  }
  return out;
}

function bucketOf(ts: number, bucket: string): string {
  const local = new Date(ts + OFFSET_MS);
  const date = local.toISOString().slice(0, 10);
  switch (bucket) {
    case "hour": return `${date}T${local.toISOString().slice(11, 13)}:00`;
    case "week": {
      const weekday = (local.getUTCDay() + 6) % 7;
      return addDays(date, -weekday);
    }
    case "month": return date.slice(0, 7);
    default: return date;
  }
}

function bucketList(from: string, to: string, bucket: string): string[] {
  const out: string[] = [];
  if (bucket === "hour") {
    for (let d = from; d <= to; d = addDays(d, 1)) for (let h = 0; h < 24; h++) out.push(`${d}T${String(h).padStart(2, "0")}:00`);
    return out;
  }
  const seen = new Set<string>();
  for (let d = from; d <= to; d = addDays(d, 1)) {
    const key = bucketOf(Date.parse(`${d}T12:00:00Z`) - OFFSET_MS + 0, bucket);
    if (!seen.has(key)) {
      seen.add(key);
      out.push(key);
    }
  }
  return out;
}

function timeseries(q: Q): Timeseries {
  const { items, range } = filtered(q);
  const bucket = q.bucket ?? "day";
  const groupBy = q.groupBy ?? "none";
  const limit = Number(q.limit ?? 8);
  const buckets = bucketList(range.from, range.to, bucket);
  if (buckets.length > 5000 || (bucket === "hour" && buckets.length > 2000)) throw new ApiError("bad_request", 400);
  const ranked = slices(items, groupBy);
  const keep = new Set(ranked.slice(0, limit).map((s) => s.key));
  const groups = new Map<string, Ev[]>();
  for (const e of items) {
    const raw = groupKey(e, groupBy);
    const key = keep.has(raw) ? raw : "__other__";
    let group = groups.get(key);
    if (!group) groups.set(key, (group = []));
    group.push(e);
  }
  const order = [...ranked.slice(0, limit).map((s) => s.key), ...(groups.has("__other__") ? ["__other__"] : [])];
  return {
    range,
    bucket: bucket as Timeseries["bucket"],
    groupBy: groupBy as Timeseries["groupBy"],
    buckets,
    series: order.map((key) => {
      const group = groups.get(key) ?? [];
      const byBucket = new Map<string, Ev[]>();
      for (const e of group) {
        const b = bucketOf(e.ts, bucket);
        let list = byBucket.get(b);
        if (!list) byBucket.set(b, (list = []));
        list.push(e);
      }
      return {
        key,
        label: groupBy === "none" ? "全部" : labelOf(key, groupBy),
        ...measures(group),
        points: buckets.map((b) => point(byBucket.get(b) ?? [])),
      };
    }),
    generatedAt: iso(Date.now()),
  };
}

function heatmap(q: Q): Heatmap {
  const { items, range } = filtered(q);
  if (q.kind === "hour_weekday") {
    const cells = Array.from({ length: 168 }, (_, i) => ({ weekday: Math.floor(i / 24), hour: i % 24, totalTokens: 0, messageCount: 0 }));
    for (const e of items) {
      const local = new Date(e.ts + OFFSET_MS);
      const cell = cells[((local.getUTCDay() + 6) % 7) * 24 + local.getUTCHours()]!;
      cell.totalTokens += total(e);
      cell.messageCount += 1;
    }
    return { range, kind: "hour_weekday", cells, maxTotalTokens: Math.max(0, ...cells.map((c) => c.totalTokens)), generatedAt: iso(Date.now()) };
  }
  const byDay = new Map<string, Ev[]>();
  for (const e of items) {
    const d = localDate(e.ts);
    let list = byDay.get(d);
    if (!list) byDay.set(d, (list = []));
    list.push(e);
  }
  const days = [];
  for (let d = range.from; d <= range.to; d = addDays(d, 1)) {
    const p = point(byDay.get(d) ?? []);
    days.push({ date: d, totalTokens: p.totalTokens, costUsd: p.costUsd, messageCount: p.messageCount });
  }
  return { range, kind: "calendar", days, maxTotalTokens: Math.max(0, ...days.map((d) => d.totalTokens)), generatedAt: iso(Date.now()) };
}

const SEP = "\u001f";
const encodeKey = (device: string, client: string, root: string) =>
  btoa(unescape(encodeURIComponent([device, client, root].join(SEP)))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");

function sessionGroups(items: Ev[]) {
  const groups = new Map<string, Ev[]>();
  for (const e of items) {
    const key = encodeKey(e.device, e.client, e.root);
    let group = groups.get(key);
    if (!group) groups.set(key, (group = []));
    group.push(e);
  }
  return groups;
}

function summarize(key: string, group: Ev[]): SessionSummary {
  const first = group[0]!;
  const parent = group.filter((e) => !e.sub);
  return {
    sessionKey: key,
    sessionId: first.root,
    title: first.title,
    deviceId: first.device,
    deviceName: renamed.get(first.device) ?? DEVICES.find((d) => d.id === first.device)?.name ?? first.device,
    client: first.client,
    models: [...new Set(group.map((e) => e.model))],
    projectLabel: first.project,
    startedAt: iso(group[0]!.ts),
    lastUsedAt: iso(group[group.length - 1]!.ts),
    turnCount: Math.max(1, parent.filter((e) => e.turnStart).length),
    subagentCount: new Set(group.filter((e) => e.sub).map((e) => e.session)).size,
    ...measures(group),
  };
}

function sessions(q: Q): SessionPage {
  const { items, range } = filtered(q);
  let rows = [...sessionGroups(items).entries()].map(([key, group]) => summarize(key, group));
  const needle = q.q?.trim().toLowerCase();
  if (needle) {
    rows = rows.filter((s) =>
      (s.title ?? "").toLowerCase().includes(needle) || s.sessionId.toLowerCase().includes(needle) || s.models.some((m) => m.toLowerCase().includes(needle)) || (s.projectLabel ?? "").toLowerCase().includes(needle),
    );
  }
  const sort = q.sort ?? "recent";
  rows.sort((a, b) =>
    sort === "tokens" ? b.totalTokens - a.totalTokens
      : sort === "cost" ? (b.costUsd ?? -1) - (a.costUsd ?? -1)
        : sort === "turns" ? b.turnCount - a.turnCount
          : b.lastUsedAt.localeCompare(a.lastUsedAt),
  );
  const offset = Number(q.cursor ?? 0);
  const limit = Number(q.limit ?? 50);
  const wholeGroups = sessionGroups(events());
  const page = rows.slice(offset, offset + limit).map((row) => {
    const whole = wholeGroups.get(row.sessionKey);
    if (!whole) return row;
    const turns = buildSessionTurns(turnsByStream(whole));
    const decodeTps = mockSessionDecodeTps(turns);
    const legacyTps = mockLegacySessionOutputTps(whole);
    return {
      ...row,
      ...(decodeTps !== undefined ? { decodeTps } : {}),
      ...(legacyTps !== undefined ? { outputTps: legacyTps } : {}),
    };
  });
  return {
    range,
    sessions: page,
    total: rows.length,
    nextCursor: offset + limit < rows.length ? String(offset + limit) : undefined,
    generatedAt: iso(Date.now()),
  };
}

interface EventTiming {
  durationMs: number;
  decodeMs?: number;
  decodeTokens?: number;
  ttftMs?: number;
  toolMs?: number;
}

function syntheticEventTiming(e: Ev, speedScenario: string | null, legacyInsights: boolean): EventTiming {
  if (e.client === "dsh" && e.precision === "measured") {
    const ttftMs = 420 + ((Math.floor(e.ts / 1000) * 31 + e.input * 3) % 1_780);
    const decodeTokens = e.output + e.reasoning;
    const rate = 38 + ((Math.floor(e.ts / 1000) + e.output * 7 + (e.sub ? 29 : 0)) % 48);
    const decodeMs = decodeTokens === 0 ? 2_400 : Math.max(900, Math.round((decodeTokens * 1000) / rate));
    const durationMs = ttftMs + decodeMs;
    const toolMs = e.toolMs !== undefined
      ? e.toolMs
      : ((Math.floor(e.ts / 1000) + e.output) % 3 !== 0 ? 1_200 + ((Math.floor(e.ts / 1000) * 17 + e.output) % 6_800) : undefined);
    if (legacyInsights || speedScenario === "legacy") {
      return { durationMs };
    }
    if (e.noTtft || speedScenario === "no-ttft") {
      return { durationMs, ...(toolMs !== undefined ? { toolMs } : {}) };
    }
    return {
      durationMs,
      decodeMs,
      decodeTokens,
      ttftMs,
      ...(toolMs !== undefined ? { toolMs } : {}),
    };
  }
  const rate = 24 + ((Math.floor(e.ts / 1000) + e.output * 7) % 55);
  return { durationMs: Math.max(1_200, Math.round((e.output * 1000) / rate)) };
}

function isLegacySpeedServer(): boolean {
  return params.has("legacy-insights") || params.get("session-speed") === "legacy";
}

function turnsByStream(group: Ev[]): Map<string, Ev[][]> {
  const streams = new Map<string, Ev[][]>();
  for (const e of group) {
    let stream = streams.get(e.session);
    if (!stream) streams.set(e.session, (stream = []));
    if (e.turnStart || stream.length === 0) stream.push([]);
    stream[stream.length - 1]!.push(e);
  }
  return streams;
}

function hasPartialSyntheticDuration(mainIndex: number): boolean {
  return mainIndex > 0 && mainIndex % 6 === 5;
}

function timedEventsForTurn(turnEvents: Ev[], partial: boolean): Ev[] {
  if (!partial) return turnEvents;
  return turnEvents.length > 1 ? turnEvents.slice(0, -1) : [];
}

function mockModelDecodeTps(items: Ev[]): Map<string, number> {
  const speedScenario = params.get("session-speed");
  const legacyInsights = params.has("legacy-insights");
  if (legacyInsights || speedScenario === "legacy" || speedScenario === "no-ttft") return new Map();
  const accum = new Map<string, { tokens: number; decodeMs: number }>();
  for (const group of sessionGroups(items).values()) {
    const streams = turnsByStream(group);
    const all: { events: Ev[]; sub: boolean }[] = [];
    for (const list of streams.values()) for (const t of list) all.push({ events: t, sub: t[0]!.sub });
    all.sort((a, b) => a.events[0]!.ts - b.events[0]!.ts);
    let mainIndex = 0;
    for (const t of all) {
      const currentMainIndex = t.sub ? -1 : mainIndex++;
      const partial = speedScenario === null && !t.sub && hasPartialSyntheticDuration(currentMainIndex);
      for (const e of timedEventsForTurn(t.events, partial)) {
        const timing = syntheticEventTiming(e, speedScenario, legacyInsights);
        if (timing.decodeMs === undefined || timing.decodeTokens === undefined) continue;
        const slot = accum.get(e.model) ?? { tokens: 0, decodeMs: 0 };
        slot.tokens += timing.decodeTokens;
        slot.decodeMs += timing.decodeMs;
        accum.set(e.model, slot);
      }
    }
  }
  return new Map(
    [...accum]
      .filter(([, { decodeMs }]) => decodeMs > 0)
      .map(([model, { tokens, decodeMs }]) => [model, (tokens * 1000) / decodeMs]),
  );
}

/** Legacy pre-decode outputTps emitted only when simulating old servers, to prove the UI ignores it. */
function mockLegacyModelOutputTps(items: Ev[]): Map<string, number> {
  if (!isLegacySpeedServer()) return new Map();
  const accum = new Map<string, { output: number; durationMs: number }>();
  for (const e of items) {
    if (e.precision !== "measured") continue;
    const timing = syntheticEventTiming(e, "legacy", true);
    const slot = accum.get(e.model) ?? { output: 0, durationMs: 0 };
    slot.output += e.output;
    slot.durationMs += timing.durationMs;
    accum.set(e.model, slot);
  }
  return new Map(
    [...accum]
      .filter(([, { durationMs }]) => durationMs > 0)
      .map(([model, { output, durationMs }]) => [model, (output * 1000) / durationMs]),
  );
}

function mockLegacySessionOutputTps(group: Ev[]): number | undefined {
  if (!isLegacySpeedServer()) return undefined;
  let output = 0;
  let durationMs = 0;
  for (const e of group) {
    if (e.sub || e.precision !== "measured") continue;
    output += e.output;
    durationMs += syntheticEventTiming(e, "legacy", true).durationMs;
  }
  return durationMs > 0 ? (output * 1000) / durationMs : undefined;
}

function buildSessionTurns(streams: Map<string, Ev[][]>): SessionTurn[] {
  const speedScenario = params.get("session-speed");
  const legacyInsights = params.has("legacy-insights");
  const turns: SessionTurn[] = [];
  const all: { events: Ev[]; sub: boolean; session: string }[] = [];
  for (const [session, list] of streams) for (const t of list) all.push({ events: t, sub: t[0]!.sub, session });
  all.sort((a, b) => a.events[0]!.ts - b.events[0]!.ts);
  let mainIndex = 0;
  all.forEach((t, index) => {
    const first = t.events[0]!.ts;
    const last = t.events[t.events.length - 1]!.ts;
    const m = measures(t.events);
    const currentMainIndex = t.sub ? -1 : mainIndex++;
    const partialDefault = speedScenario === null && !t.sub && hasPartialSyntheticDuration(currentMainIndex);
    const durationComplete =
      speedScenario === "legacy"
        ? undefined
        : speedScenario === "incomplete"
          ? false
          : !partialDefault;
    const timedEvents = timedEventsForTurn(t.events, partialDefault);
    let durationMs = 0;
    let decodeMs = 0;
    let decodeTokens = 0;
    let hasDecode = false;
    let ttftMs = 0;
    let ttftSteps = 0;
    let toolMs = 0;
    let hasTool = false;
    for (const e of timedEvents) {
      const timing = syntheticEventTiming(e, speedScenario, legacyInsights);
      durationMs += timing.durationMs;
      if (timing.decodeMs !== undefined && timing.decodeTokens !== undefined) {
        decodeMs += timing.decodeMs;
        decodeTokens += timing.decodeTokens;
        hasDecode = true;
      }
      if (timing.ttftMs !== undefined) {
        ttftMs += timing.ttftMs;
        ttftSteps += 1;
      }
      if (timing.toolMs !== undefined) {
        toolMs += timing.toolMs;
        hasTool = true;
      }
    }
    turns.push({
      index: index + 1,
      startedAt: iso(first),
      endedAt: iso(last),
      ...(durationMs > 0 ? { durationMs } : {}),
      ...(durationComplete !== undefined ? { durationComplete } : {}),
      ...(hasDecode ? { decodeMs, decodeTokens } : {}),
      ...(ttftSteps > 0 ? { ttftMs, ttftSteps } : {}),
      ...(hasTool ? { toolMs } : {}),
      models: [...new Set(t.events.map((e) => e.model))],
      isSubagent: t.sub,
      subagentSessionId: t.sub ? t.session : undefined,
      ...m,
    });
  });
  return turns;
}

function mockSessionDecodeTps(turns: SessionTurn[]): number | undefined {
  if (isLegacySpeedServer()) return undefined;
  const truncated = params.get("session-speed") === "truncated";
  return summarizeSessionSpeed({ turns, truncated }).outputTps ?? undefined;
}

function sessionDetail(key: string): SessionDetail {
  const group = sessionGroups(events()).get(key);
  if (!group) throw new ApiError("not_found", 404);
  const speedScenario = params.get("session-speed");
  const streams = turnsByStream(group);
  const turns = buildSessionTurns(streams);
  const subagents: Subagent[] = [...streams.entries()]
    .filter(([, list]) => list[0]![0]!.sub)
    .map(([session, list]) => {
      const flat = list.flat();
      return {
        sessionId: session,
        startedAt: iso(flat[0]!.ts),
        lastUsedAt: iso(flat[flat.length - 1]!.ts),
        models: [...new Set(flat.map((e) => e.model))],
        turnCount: list.length,
        ...measures(flat),
      };
    });
  const baseSession = summarize(key, group);
  const decodeTps = mockSessionDecodeTps(turns);
  const legacyTps = mockLegacySessionOutputTps(group);
  const session: SessionSummary = {
    ...baseSession,
    ...(decodeTps !== undefined ? { decodeTps } : {}),
    ...(legacyTps !== undefined ? { outputTps: legacyTps } : {}),
  };
  const truncated = speedScenario === "truncated";
  const cost = session.costUsd;
  const subagentCostShare = !truncated && !params.has("legacy-insights") && cost !== null && cost > 0
    && group.every((event) => event.cost !== null)
    ? group.reduce((sum, event) => sum + (event.sub ? event.cost! : 0), 0) / cost
    : undefined;
  return {
    session,
    turns,
    subagents,
    ...(subagentCostShare === undefined ? {} : { subagentCostShare }),
    truncated,
    generatedAt: iso(Date.now()),
  };
}

const renamed = new Map<string, string>();
const savedFormFactors = (() => {
  try { return JSON.parse(sessionStorage.getItem("tokenlens.mock.form-factors") ?? "{}") as Record<string, "laptop" | "desktop">; } catch { return {}; }
})();
const formFactors = new Map<string, "laptop" | "desktop">(Object.entries(savedFormFactors));
const revoked = new Set<string>();

function deviceStatuses(): DeviceStatus[] {
  const all = events();
  const now = Date.now();
  // Like the real collector, every agent tokscale knows is reported, found or not.
  const clients = [
    "amp", "antigravity", "augment", "claude", "cline", "codebuddy", "codex", "copilot", "crush", "cursor", "droid",
    "dsh", "gemini", "goose", "junie", "kilocode", "kimi", "kiro", "openclaw", "opencode", "qoder-intl", "qwen",
    "roocode", "trae", "warp", "workbuddy", "zcode", "zed",
    // Opt-in fixture covers every bundled agent mark without changing the
    // default dashboard or suggesting these agents are actually installed.
    ...(params.has("brand-gallery") ? ["cherrystudio", "codebuff", "devin-cli", "devin-desktop", "grok", "hermes", "lmstudio", "pi", "qoder-cn", "qoder-cn-ide", "kilo"] : []),
  ];
  return DEVICES.filter((d) => state.mode === "local" ? d.id === "dev_mock_mbp" : !revoked.has(d.id)).map((d) => {
    const mine = all.filter((e) => e.device === d.id);
    const seen = now - d.seen;
    const connection = d.seen <= 15 * 60_000 ? "online" : d.seen <= 3 * DAY ? "offline" : "long_offline";
    return {
      deviceId: d.id,
      displayName: renamed.get(d.id) ?? d.name,
      platform: d.platform,
      formFactor: formFactors.get(d.id) ?? d.form,
      osName: d.platform === "macos" ? "macOS" : "Windows",
      osVersion: d.platform === "macos" ? "15.6" : "11 23H2",
      createdAt: iso(now - 160 * DAY),
      lastSeenAt: iso(seen),
      lastUploadAt: mine.length ? iso(Math.max(mine[mine.length - 1]!.ts, seen - 60_000)) : null,
      collectorVersion: d.id === "dev_mock_old" ? "0.0.9" : "0.1.0",
      tokscaleRev: "e9cf1041af784bdaa4e217978f89f2168e731b69",
      parserGeneration: "tokscale-e9cf1041.map-1.qoder-1.key-1",
      backfillComplete: d.id !== "dev_mock_win",
      lastScanAt: iso(seen),
      lastScanDurationMs: 820,
      outboxBacklog: d.id === "dev_mock_win" ? 1240 : 0,
      connection,
      outdated: d.id === "dev_mock_old",
      isCurrent: d.id === "dev_mock_mbp",
      clients: clients.map((client) => {
        const used = mine.filter((e) => e.client === client);
        const detected = used.length > 0 || (client === "gemini" && d.platform === "macos");
        return {
          client,
          detected,
          lastEventAt: used.length ? iso(used[used.length - 1]!.ts) : undefined,
          lastScanEvents: detected ? used.length : undefined,
          errorCode: d.id === "dev_mock_win" && client === "zcode" ? "parse-failed" : undefined,
          updatedAt: iso(seen),
        };
      }),
    } satisfies DeviceStatus;
  });
}

function devices(q: Q): Devices {
  const { items, range } = filtered(q);
  const selected = list(q.devices);
  const statuses = deviceStatuses().filter((device) =>
    (!selected.length || selected.includes(device.deviceId))
    && (q.deviceScope !== "current" || device.deviceId === state.deviceId)
    && (q.deviceScope !== "other" || device.deviceId !== state.deviceId));
  const deviceCaveats = caveats([], statuses).filter((c) => c.deviceId);
  for (const d of statuses) {
    if (d.outdated) deviceCaveats.push({ code: "collector_outdated", severity: "warning", deviceId: d.deviceId, message: `${d.displayName} 的采集端版本过旧，请更新应用` });
    if (!d.backfillComplete) deviceCaveats.push({ code: "backfill_incomplete", severity: "info", deviceId: d.deviceId, message: `${d.displayName} 的历史数据仍在上传` });
    for (const c of d.clients) if (c.errorCode) deviceCaveats.push({ code: "client_error", severity: "error", deviceId: d.deviceId, client: c.client, message: `${d.displayName} 读取 ${c.client} 时出错（${c.errorCode}）` });
  }
  return {
    range,
    devices: statuses,
    usage: statuses.map((d) => {
      const mine = items.filter((e) => e.device === d.deviceId);
      return { deviceId: d.deviceId, ...measures(mine), byClient: slices(mine, "client") };
    }),
    clients: [...new Set(statuses.flatMap((d) => d.clients.map((c) => c.client)))].sort(),
    caveats: deviceCaveats,
    thresholds: { onlineMs: 15 * 60_000, longOfflineMs: 3 * DAY },
    minCollectorVersion: "0.1.0",
    generatedAt: iso(Date.now()),
  };
}

function filters(): FilterOptions {
  const all = events();
  const options = (by: string) => slices(all, by).map((s) => ({ key: s.key, label: s.label, totalTokens: s.totalTokens, ...(by === "device" ? { isCurrent: s.key === state.deviceId } : {}) }));
  return {
    devices: options("device"),
    clients: options("client"),
    models: options("model"),
    projects: options("project"),
    firstEventDate: all.length ? localDate(all[0]!.ts) : undefined,
    timeZone: TZ,
  };
}

function health(): Health {
  const all = events();
  return {
    status: "ok", serverVersion: "0.1.0", schemaVersion: 18,
    eventCount: all.length, deviceCount: deviceStatuses().length, lastIngestAt: iso(Date.now() - 90_000),
    timeZone: TZ, minCollectorVersion: "0.1.0", minAppVersion: "0.1.0", generatedAt: iso(Date.now()),
  };
}

function dashboard(path: string, q: Q): unknown {
  if (path.startsWith("sessions/")) return sessionDetail(path.slice("sessions/".length));
  switch (path) {
    case "summary": {
      const { items, range } = filtered(q);
      const sessionsCount = sessionGroups(items).size;
      const modelDecodeTps = mockModelDecodeTps(items);
      const legacyModelTps = mockLegacyModelOutputTps(items);
      return {
        range,
        ...measures(items),
        sessionCount: sessionsCount,
        turnCount: items.filter((e) => e.turnStart && !e.sub).length,
        activeDays: new Set(items.map((e) => localDate(e.ts))).size,
        byClient: slices(items, "client"),
        byModel: slices(items, "model").map((row) => {
          const decodeTps = modelDecodeTps.get(row.key);
          const outputTps = legacyModelTps.get(row.key);
          return {
            ...row,
            ...(decodeTps !== undefined ? { decodeTps } : {}),
            ...(outputTps !== undefined ? { outputTps } : {}),
          };
        }),
        byDevice: slices(items, "device"),
        byProject: slices(items, "project"),
        caveats: caveats(items),
        pricing: { asOf: todayIn(TZ), version: "mock" },
        generatedAt: iso(Date.now()),
      };
    }
    case "timeseries": return timeseries(q);
    case "heatmap": return heatmap(q);
    case "sessions": return sessions(q);
    case "devices": return devices(q);
    case "filters": return filters();
    case "health": return health();
    default: throw new ApiError("not_found", 404);
  }
}

const params = typeof location !== "undefined" ? new URLSearchParams(location.search) : new URLSearchParams();
/**
 * Subscription quotas as the agents keep them locally (D082). ?quota=none
 * (no subscriptions), =alert (near and at the limit), =reset (a window
 * already renewed after the last reading), =unreadable (unknown format),
 * =more (Devin and JetBrains AI as well, T109).
 */
export function mockQuotas(scenario: string | null, now = Date.now()): Quotas {
  if (scenario === "none") return { subscriptions: [] };
  const at = (ms: number) => new Date(now + ms).toISOString().replace(/\.\d{3}Z$/, "Z");
  const hour = 3_600_000;
  const alert = scenario === "alert";
  return {
    subscriptions: [
      {
        client: "claude",
        plan: "Max 5x",
        updatedAt: at(-2 * 60_000),
        status: "ok",
        windows: [
          { minutes: 300, scope: null, usedPercent: alert ? 100 : 34, resetsAt: at(scenario === "reset" ? -20 * 60_000 : 2 * hour + 25 * 60_000) },
          { minutes: 10080, scope: null, usedPercent: alert ? 91 : 23, resetsAt: at(5 * 24 * hour + 8 * hour) },
          { minutes: 10080, scope: "Fable", usedPercent: alert ? 64 : 12, resetsAt: at(5 * 24 * hour + 20 * hour) },
        ],
      },
      scenario === "unreadable"
        ? { client: "codex", plan: null, updatedAt: null, status: "unreadable", windows: [] }
        : {
            client: "codex",
            plan: "Plus",
            updatedAt: at(-36 * 60_000),
            status: "ok",
            windows: [
              { minutes: 300, scope: null, usedPercent: alert ? 85 : 3, resetsAt: at(3 * hour + 57 * 60_000) },
              { minutes: 10080, scope: null, usedPercent: alert ? 42 : 62, resetsAt: at(4 * 24 * hour + 2 * hour) },
            ],
          },
      ...(scenario === "more"
        ? [
            {
              client: "devin-desktop" as const,
              plan: "Pro",
              updatedAt: null,
              status: "ok" as const,
              windows: [
                { minutes: 1440, scope: null, usedPercent: 91, resetsAt: at(6 * hour) },
                { minutes: 10080, scope: null, usedPercent: 46, resetsAt: at(3 * 24 * hour) },
              ],
            },
            {
              client: "jetbrains" as const,
              plan: null,
              updatedAt: at(-12 * 60_000),
              status: "ok" as const,
              windows: [{ minutes: 43200, scope: null, usedPercent: 34.6, resetsAt: at(18 * 24 * hour) }],
            },
          ]
        : []),
    ],
  };
}

/** ?update (or =available), =latest, =downloading, =error, =install-error / =async-install-error. */
export function mockUpdateStatus(scenario: string | null): UpdateStatus {
  const phase: UpdateStatus["phase"] = scenario === null ? "idle"
    : scenario === "latest" ? "latest"
      : scenario === "downloading" ? "downloading"
        : scenario === "error" ? "error" : "available";
  const available = ["available", "downloading"].includes(phase);
  return {
    autoCheck: true, phase,
    version: available ? "0.4.1" : null,
    notesEn: available && !params.has("legacy-notes") ? "• Release notes are easier to scan\n• See local usage on launch\n• Sign in with GitHub\n• Keep pairing, data, and settings" : null,
    notes: available ? "• 更新说明改成一条一条\n• 打开即可看本机用量\n• 用 GitHub 授权登录\n• 配对、数据和设置保持不变" : null,
    downloadedBytes: phase === "downloading" ? 4_200_000 : 0,
    totalBytes: phase === "downloading" ? 10_000_000 : null,
    error: phase === "error" ? "暂时连不上更新服务，请稍后再试。" : null,
    checkedAt: phase === "idle" ? null : Date.now(),
  };
}
const updateState = mockUpdateStatus(params.get("update"));
const boardAliases = new Map<string, string>();
const boardProfiles = new Map<string, LeaderboardProfile>();
const boardShareTools = new Map<string, boolean>();
const boardIds = new Map<string, string>();
let aliasNumber = 0;
let previewExpiredOnce = false;

const LEADERBOARD_TOOL_KEYS: readonly LeaderboardToolKey[] = [
  "claude", "codex", "antigravity", "dsh", "zcode", "qoder", "opencode", "cursor", "other",
];

function emptyToolTokens(): LeaderboardToolTokens {
  return { claude: 0, codex: 0, antigravity: 0, dsh: 0, zcode: 0, qoder: 0, opencode: 0, cursor: 0, other: 0 };
}

function clientToLeaderboardTool(clientId: string): LeaderboardToolKey {
  switch (clientId) {
    case "claude":
      return "claude";
    case "codex":
      return "codex";
    case "antigravity":
    case "antigravity-cli":
    case "antigravity-extension":
      return "antigravity";
    case "dsh":
      return "dsh";
    case "zcode":
      return "zcode";
    case "qoder":
    case "qoder-intl":
    case "qoder-cn":
    case "qoder-cn-ide":
      return "qoder";
    case "opencode":
      return "opencode";
    case "cursor":
      return "cursor";
    default:
      return "other";
  }
}

function splitToolTokens(totalTokens: number, weights: Partial<Record<LeaderboardToolKey, number>>): LeaderboardToolTokens {
  const out = emptyToolTokens();
  const entries = LEADERBOARD_TOOL_KEYS
    .map((key) => [key, weights[key] ?? 0] as const)
    .filter(([, weight]) => weight > 0);
  const weightSum = entries.reduce((sum, [, weight]) => sum + weight, 0);
  if (totalTokens <= 0 || weightSum <= 0) return out;
  let assigned = 0;
  let largestKey = entries[0]![0];
  let largestWeight = -1;
  for (const [key, weight] of entries) {
    const share = Math.floor((totalTokens * weight) / weightSum);
    out[key] = share;
    assigned += share;
    if (weight > largestWeight) {
      largestWeight = weight;
      largestKey = key;
    }
  }
  out[largestKey] += totalTokens - assigned;
  return out;
}

function summaryToolTokens(byClient: Slice[]): LeaderboardToolTokens {
  const out = emptyToolTokens();
  for (const slice of byClient) {
    out[clientToLeaderboardTool(slice.key)] += Math.round(slice.totalTokens);
  }
  return out;
}

function sameProfile(a: LeaderboardProfile | undefined, b: LeaderboardProfile | null | undefined): boolean {
  if (!a && !b) return true;
  if (!a || !b) return false;
  return a.publicId === b.publicId && a.provider === b.provider && a.displayName === b.displayName && (a.avatar ?? null) === (b.avatar ?? null);
}

function mockPreview(email: string): LeaderboardProfile {
  const existing = boardProfiles.get(email);
  if (!boardIds.has(email)) {
    boardIds.set(email, existing?.publicId ?? ("TLID-D7W0M3QJ" + String(boardIds.size + 1).padStart(4, "0")));
  }
  const publicId = boardIds.get(email)!;
  if (params.has("email-board") || !state.accountProvider) {
    if (existing?.provider === "custom") return { ...existing };
    return { provider: "custom", displayName: "", publicId, avatar: null };
  }
  const google = params.has("google-board") || state.accountProvider === "google";
  const provider = google ? "google" : "github";
  if (existing?.provider === provider) return { ...existing };
  return {
    provider,
    displayName: google ? "G User" : "octocat",
    publicId,
    avatar: state.accountAvatarUrl,
  };
}

function mockLeaderboard(email: string, period: LeaderboardPeriod): Leaderboard {
  const to = todayIn(TZ);
  const from = period === "today" ? to : period === "week" ? weekStart(to) : to.slice(0, 8) + "01";
  const alias = boardAliases.get(email) ?? null;
  const supportsProfiles = !params.has("anonymous-only") && !params.has("tools-only");
  const supportsToolUsage = params.has("tools-only") || (supportsProfiles && !params.has("no-tool-usage"));
  const profile = boardProfiles.get(email) ?? null;
  const shareTools = Boolean(alias && boardShareTools.get(email));
  const examples: LeaderboardProfile[] = supportsProfiles ? [
    { publicId: "TLID-QM53KJ7E4X2D", provider: "github", displayName: "river-lab", avatar: null },
    { publicId: "TLID-F7EX42BN9M5T", provider: "google", displayName: "Mia Chen", avatar: null },
    { publicId: "TLID-QT3HM69B14KY", provider: "custom", displayName: "Kite", avatar: null },
  ] : [];
  const toolProfiles: (Partial<Record<LeaderboardToolKey, number>> | null)[] = [
    { claude: 42, codex: 26, antigravity: 15, opencode: 6, cursor: 8, other: 3 },
    { claude: 22, codex: 34, dsh: 16, zcode: 11, qoder: 9, cursor: 8 },
    null,
    { claude: 24, antigravity: 38, qoder: 14, opencode: 18, other: 6 },
    null,
    { codex: 18, dsh: 26, zcode: 21, qoder: 17, cursor: 12, other: 6 },
    null,
    { claude: 56, cursor: 31, other: 13 },
  ];
  const factor = { today: 1, week: 4, month: 17 }[period];
  const meSummary = alias && !params.has("empty-board")
    ? (dashboard("summary", { from, to }) as { totalTokens: number; byClient: Slice[] })
    : null;
  const rows: {
    alias: string;
    totalTokens: number;
    isMe: boolean;
    profile: LeaderboardProfile | null;
    toolTokens?: LeaderboardToolTokens;
  }[] = params.has("empty-board")
    ? []
    : params.has("outside-top")
      ? Array.from({ length: 55 }, (_, i) => {
          const floor = Math.max(meSummary?.totalTokens ?? 0, 10_000_000 * factor) + 1_000_000;
          const totalTokens = floor + (55 - i) * 500_000;
          const weights = supportsToolUsage ? toolProfiles[i % toolProfiles.length] ?? null : null;
          return {
            alias: "TL-TOP" + String(i + 1).padStart(6, "0"),
            totalTokens,
            isMe: false,
            profile: examples[i] ?? null,
            ...(weights ? { toolTokens: splitToolTokens(totalTokens, weights) } : {}),
          };
        })
      : [
          ["E09A71KJ71", 15_209_481], ["32BD504EWA", 12_382_672], ["7F121C85Y2", 9_569_312],
          ["635CBAP3GQ", 6_382_800], ["96B24DWA2F", 5_201_090], ["BDF132S37B", 5_201_090],
          ["F24A10EV06", 2_034_640], ["190FE2RH89", 807_088],
        ].map(([key, score], i) => {
          const totalTokens = Number(score) * factor;
          const weights = supportsToolUsage ? toolProfiles[i] ?? null : null;
          return {
            alias: "TL-" + key,
            totalTokens,
            isMe: false,
            profile: examples[i] ?? null,
            ...(weights ? { toolTokens: splitToolTokens(totalTokens, weights) } : {}),
          };
        });
  if (alias && meSummary && meSummary.totalTokens > 0) {
    rows.push({
      alias,
      totalTokens: meSummary.totalTokens,
      isMe: true,
      profile,
      ...(supportsToolUsage ? { toolTokens: summaryToolTokens(meSummary.byClient) } : {}),
    });
  }
  rows.sort((a, b) => b.totalTokens - a.totalTokens);
  const ranked = rows.map(row => ({ ...row, rank: 1 + rows.findIndex(r => r.totalTokens === row.totalTokens) }));
  return {
    period, from, to, timeZone: TZ, joined: Boolean(alias), alias, supportsProfiles, profile,
    ...(supportsToolUsage ? { supportsToolUsage: true, shareTools } : {}),
    participantCount: ranked.length, entries: ranked.slice(0, 50), me: ranked.find(r => r.isMe) ?? null,
  };
}

const startsLocal = !params.has("server") && !params.has("offline");
const state: AppStatus = {
  paired: !params.has("local-error"),
  mode: startsLocal ? "local" : "server",
  deviceId: "dev_mock_mbp",
  server: startsLocal ? null : "https://dash.example.com",
  cloudServer: "https://tokenlens.online",
  accountEmail: params.has("server") || params.has("signed") ? "mock@example.com" : null,
  accountProvider: params.has("server") || params.has("signed") ? "github" : null,
  accountDisplayName: params.has("server") || params.has("signed") ? "octocat" : null,
  accountAvatarUrl: null,
  accountSpace: params.has("server") || params.has("signed") ? "我的空间" : null,
  accountExpired: startsLocal && params.has("expired-account"),
  appVersion: "0.4.0",
  collector: {
    running: true, paused: false, lastScanAt: Date.now() - 40_000, lastUploadAt: Date.now() - 95_000,
    lastHeartbeatAt: Date.now() - 120_000, backlog: 0, uploadState: "ok", backfillComplete: true, lastError: null,
  },
  autostart: true,
  menuBarTotal: sessionStorage.getItem("tokenlens.mock.menubar-off") !== "true",
  // Browser-only native-layout previews; the packaged app reports the real OS.
  platform: params.get("platform") === "windows" ? "windows" : "macos",
  formFactor: "laptop",
};

const PET_SETTINGS_KEY = "tokenlens.mock.pet-settings";
const PET_GROWTH_KEY = "tokenlens.mock.pet-growth";

const DEFAULT_PET_SETTINGS: PetSettings = {
  enabled: false,
  character: "clawd",
  size: "medium",
  bubbles: true,
  agentDoneReminder: true,
  t3LiveEnabled: false,
  hookClaudeEnabled: false,
  hookCodexEnabled: false,
  hookQoderEnabled: false,
  inlineApprovalEnabled: false,
  doneMinDurationSecs: 60,
  soundEnabled: false,
  systemNotificationMode: "off",
  idleLife: "normal",
  growthDecorations: true,
  hoverCard: true,
  clickThrough: false,
  macAllSpaces: true,
};

const PET_GROWTH_RULES: PetGrowthRules = {
  attendanceXp: 100,
  streakStepXp: 10,
  streakCapXp: 50,
  tokenTiers: [
    { threshold: 1, xp: 50 },
    { threshold: 100_000, xp: 50 },
    { threshold: 1_000_000, xp: 75 },
  ],
  sessionXp: 5,
  sessionCapPerDayXp: 25,
};

const DEFAULT_PET_GROWTH: PetGrowthInfo = {
  // Two streaks of 9 and 6 days, 48 sessions, and 15 / 8 / 4 days reaching the token tiers.
  xp: 3590,
  level: 3,
  stage: "默契 · 搭档",
  levelStartXp: 1600,
  nextLevelXp: 4800,
  activeDays: 15,
  currentStreak: 6,
  longestStreak: 9,
  todayXp: 325,
  sessionCount: 48,
  highWaterXp: 3590,
  rules: PET_GROWTH_RULES,
};

// Same as the Rust reset: everything through today is excluded, so all zero.
const RESET_PET_GROWTH: PetGrowthInfo = {
  xp: 0,
  level: 1,
  stage: "初见 · 幼苗",
  levelStartXp: 0,
  nextLevelXp: 400,
  activeDays: 0,
  currentStreak: 0,
  longestStreak: 0,
  todayXp: 0,
  sessionCount: 0,
  highWaterXp: 0,
  rules: PET_GROWTH_RULES,
};

function readMockPetSettings(): PetSettings {
  try {
    const raw = typeof sessionStorage !== "undefined" ? sessionStorage.getItem(PET_SETTINGS_KEY) : null;
    if (!raw) return { ...DEFAULT_PET_SETTINGS };
    const parsed = JSON.parse(raw) as Partial<PetSettings>;
    const size: PetSize = parsed.size === "small" || parsed.size === "medium" || parsed.size === "large" ? parsed.size : DEFAULT_PET_SETTINGS.size;
    const doneMin = parsed.doneMinDurationSecs === 0 || parsed.doneMinDurationSecs === 15 || parsed.doneMinDurationSecs === 60
      ? parsed.doneMinDurationSecs : DEFAULT_PET_SETTINGS.doneMinDurationSecs;
    const notifMode: SystemNotificationMode = parsed.systemNotificationMode === "whenOccluded" || parsed.systemNotificationMode === "always"
      ? parsed.systemNotificationMode : "off";
    const hookClaudeEnabled = typeof parsed.hookClaudeEnabled === "boolean" ? parsed.hookClaudeEnabled : DEFAULT_PET_SETTINGS.hookClaudeEnabled;
    const hookCodexEnabled = typeof parsed.hookCodexEnabled === "boolean" ? parsed.hookCodexEnabled : DEFAULT_PET_SETTINGS.hookCodexEnabled;
    const hookQoderEnabled = typeof parsed.hookQoderEnabled === "boolean" ? parsed.hookQoderEnabled : DEFAULT_PET_SETTINGS.hookQoderEnabled;
    const anyHook = hookClaudeEnabled || hookCodexEnabled || hookQoderEnabled;
    return {
      enabled: typeof parsed.enabled === "boolean" ? parsed.enabled : DEFAULT_PET_SETTINGS.enabled,
      character: typeof parsed.character === "string" && parsed.character ? parsed.character : DEFAULT_PET_SETTINGS.character,
      size,
      growthDecorations: parsed.growthDecorations !== false,
      idleLife: parsed.idleLife === "quiet" || parsed.idleLife === "lively" ? parsed.idleLife : "normal",
      agentDoneReminder: typeof parsed.agentDoneReminder === "boolean" ? parsed.agentDoneReminder : DEFAULT_PET_SETTINGS.agentDoneReminder,
      t3LiveEnabled: typeof parsed.t3LiveEnabled === "boolean" ? parsed.t3LiveEnabled : DEFAULT_PET_SETTINGS.t3LiveEnabled,
      hookClaudeEnabled,
      hookCodexEnabled,
      hookQoderEnabled,
      inlineApprovalEnabled: anyHook && typeof parsed.inlineApprovalEnabled === "boolean" ? parsed.inlineApprovalEnabled : false,
      doneMinDurationSecs: doneMin,
      soundEnabled: typeof parsed.soundEnabled === "boolean" ? parsed.soundEnabled : DEFAULT_PET_SETTINGS.soundEnabled,
      systemNotificationMode: notifMode,
      bubbles: typeof parsed.bubbles === "boolean" ? parsed.bubbles : DEFAULT_PET_SETTINGS.bubbles,
      hoverCard: typeof parsed.hoverCard === "boolean" ? parsed.hoverCard : DEFAULT_PET_SETTINGS.hoverCard,
      clickThrough: typeof parsed.clickThrough === "boolean" ? parsed.clickThrough : DEFAULT_PET_SETTINGS.clickThrough,
      macAllSpaces: typeof parsed.macAllSpaces === "boolean" ? parsed.macAllSpaces : DEFAULT_PET_SETTINGS.macAllSpaces,
    };
  } catch {
    return { ...DEFAULT_PET_SETTINGS };
  }
}

function writeMockPetSettings(next: PetSettings): void {
  try {
    if (typeof sessionStorage !== "undefined") {
      sessionStorage.setItem(PET_SETTINGS_KEY, JSON.stringify(next));
    }
  } catch {
    // ignore storage errors in restricted environments
  }
}

function readMockPetGrowth(): PetGrowthInfo {
  try {
    const raw = typeof sessionStorage !== "undefined" ? sessionStorage.getItem(PET_GROWTH_KEY) : null;
    if (raw === "reset") return { ...RESET_PET_GROWTH, rules: PET_GROWTH_RULES };
  } catch {
    // ignore
  }
  return { ...DEFAULT_PET_GROWTH, rules: PET_GROWTH_RULES };
}

function mockPetSnapshot(): PetSnapshot {
  const settings = readMockPetSettings();
  const growth = readMockPetGrowth();
  const today = todayIn(TZ);
  const todayEvents = events().filter((e) => localDate(e.ts) === today);
  const todayTokens = todayEvents.reduce((sum, e) => sum + total(e), 0);
  const quotas = mockQuotas(params.get("quota"));
  let topQuota: PetSnapshot["quota"] = null;
  for (const sub of quotas.subscriptions) {
    if (sub.status !== "ok") continue;
    for (const w of sub.windows) {
      if (w.resetsAt && Date.parse(w.resetsAt) <= Date.now()) continue;
      if (!topQuota || w.usedPercent > topQuota.usedPercent) {
        topQuota = {
          tool: sub.client,
          label: w.minutes === 10080 ? (w.scope ? `本周 · ${w.scope}` : "本周") : "5 小时",
          usedPercent: w.usedPercent,
          resetsAt: w.resetsAt,
        };
      }
    }
  }
  const paramState = params.get("pet-state") as PetState | null;
  const derivedState: PetState = paramState
    ?? (state.collector.paused ? "paused"
      : topQuota && topQuota.usedPercent >= 100 ? "exhausted"
        : todayTokens > 0 ? "idle" : "sleeping");
  return {
    character: settings.character,
    size: settings.size,
    clickThrough: settings.clickThrough,
    bubbles: settings.bubbles,
    hoverCard: settings.hoverCard,
    growthDecorations: settings.growthDecorations,
    state: derivedState,
    oneShot: null,
    notice: null,
    badges: {
      quotaWarn: Boolean(topQuota && topQuota.usedPercent >= 80),
      offline: params.has("offline"),
      paused: state.collector.paused,
    },
    today: {
      totalTokens: todayTokens,
      scope: state.mode === "server" ? "account" : "local",
    },
    quota: topQuota,
    growth: {
      xp: growth.xp,
      level: growth.level,
      stage: growth.stage,
      levelStartXp: growth.levelStartXp,
      nextLevelXp: growth.nextLevelXp,
      activeDays: growth.activeDays,
      currentStreak: growth.currentStreak,
      longestStreak: growth.longestStreak,
      todayXp: growth.todayXp,
    },
    generatedAt: iso(Date.now()),
  };
}

let petSettingsState: PetSettings = readMockPetSettings();

const PET_HOOK_STALE_KEY = "tokenlens.mock.pet-hook-stale";

function readMockHookStale(): Set<string> {
  const out = new Set<string>();
  const q = params.get("pet-hook-stale");
  if (q) for (const part of q.split(",")) if (part.trim()) out.add(part.trim());
  try {
    const raw = typeof sessionStorage !== "undefined" ? sessionStorage.getItem(PET_HOOK_STALE_KEY) : null;
    if (raw) {
      const fixed = JSON.parse(raw) as string[];
      for (const item of fixed) out.delete(item);
    }
  } catch { /* ignore */ }
  return out;
}

function clearMockHookStale(client: HookClient): void {
  try {
    if (typeof sessionStorage === "undefined") return;
    const raw = sessionStorage.getItem(PET_HOOK_STALE_KEY);
    const fixed = raw ? (JSON.parse(raw) as string[]) : [];
    if (!fixed.includes(client)) fixed.push(client);
    sessionStorage.setItem(PET_HOOK_STALE_KEY, JSON.stringify(fixed));
  } catch { /* ignore */ }
}

function mockHookStatus(client: HookClient, settings: PetSettings): HookClientStatus {
  const invalid = (params.get("pet-hook-invalid") ?? "").split(",").map((s) => s.trim());
  if (invalid.includes(client)) return "invalidConfig";
  const stale = readMockHookStale();
  if (stale.has(client)) return "stalePath";
  const enabled = client === "claude" ? settings.hookClaudeEnabled : client === "codex" ? settings.hookCodexEnabled : settings.hookQoderEnabled;
  if (!enabled) return "notInstalled";
  if (client === "codex" && !params.has("pet-codex-connected")) return "installedPendingConfirmation";
  return params.has("pet-live") ? "connected" : "installed";
}

function mockT3Status(): T3LiveStatus {
  const mode = params.get("pet-t3");
  if (mode === "missing") return { kind: "notFound" };
  if (mode === "idle") return { kind: "detected", running: false };
  return { kind: "detected", running: true };
}

let mockLiveTasks: PetPublicLiveTask[] | null = null;

function readMockLiveTasks(settings: PetSettings): PetPublicLiveTask[] {
  if (mockLiveTasks === null) {
    if (!params.has("pet-live")) {
      mockLiveTasks = [];
    } else {
      mockLiveTasks = [
        {
          id: "t_1",
          channel: "hook",
          tool: "qoder",
          toolLabel: "Qoder",
          title: "Qoder",
          project: "TokenLens-dev",
          subagents: 0,
          phase: "waitingApproval",
          elapsedSecs: 42,
          approval: {
            requestId: "req-mock-1",
            actionLabel: "修改 · Pet.tsx",
            canInlineAllow: true,
            canInlineDeny: true,
            highRisk: false,
            armed: true,
          },
        },
        {
          id: "t_2",
          channel: "t3",
          tool: "antigravity",
          toolLabel: "Antigravity",
          title: "T111 宠物实时联动",
          project: "TokenLens-dev",
          subagents: 2,
          phase: "running",
          elapsedSecs: 95,
          approval: null,
        },
        {
          id: "t_3",
          channel: "t3",
          tool: "qoder",
          toolLabel: "Qoder",
          title: "CI 回归排查",
          project: "TokenLens-dev",
          subagents: 0,
          phase: "error",
          elapsedSecs: 18,
          approval: null,
        },
      ];
    }
  }
  const hookActive = (tool: string): boolean => {
    if (tool !== "claude" && tool !== "codex" && tool !== "qoder") return false;
    const status = mockHookStatus(tool, settings);
    return status === "installed" || status === "installedPendingConfirmation" || status === "connected";
  };
  return mockLiveTasks
    .filter((task) => settings.enabled && (task.channel === "t3" ? settings.t3LiveEnabled : hookActive(task.tool)))
    .map((task) => task.approval && task.channel === "hook" && !task.approval.highRisk
      ? {
        ...task,
        approval: {
          ...task.approval,
          canInlineAllow: settings.enabled && !settings.clickThrough && settings.inlineApprovalEnabled,
          canInlineDeny: settings.enabled && !settings.clickThrough && settings.inlineApprovalEnabled,
          armed: settings.enabled && !settings.clickThrough && settings.inlineApprovalEnabled,
        },
      }
      : task);
}

function mockPetLiveStatus(): PetLiveStatus {
  const settings = readMockPetSettings();
  const tasks = readMockLiveTasks(settings);
  const counts = {
    waiting: tasks.filter((t) => t.phase === "waitingApproval" || t.phase === "waitingInput").length,
    error: tasks.filter((t) => t.phase === "error").length,
    running: tasks.filter((t) => t.phase === "running").length,
    total: tasks.length,
  };
  return {
    t3: mockT3Status(),
    hooks: {
      claude: mockHookStatus("claude", settings),
      codex: mockHookStatus("codex", settings),
      qoder: mockHookStatus("qoder", settings),
      inlineApprovalEnabled: settings.inlineApprovalEnabled,
    },
    liveCounts: counts,
    liveTasks: tasks,
  };
}

function mockNotificationStatus(): PetNotificationStatus {
  const mode = params.get("pet-notify");
  const stateMap: Record<string, PetNotificationPermission> = {
    denied: "denied",
    unavailable: "unavailable",
    granted: "granted",
    notDetermined: "notDetermined",
  };
  const notifState = (mode && stateMap[mode]) || (state.platform === "macos" ? "granted" : "supported");
  return { state: notifState, bundleReady: notifState !== "unavailable" };
}

let pollCount = 0;
let googlePollCount = 0;
let googleOpenCount = 0;
let accountSessionExpired = !startsLocal && params.has("expired-account");
let boardExpirePending = !startsLocal && params.has("expire-on-board");
let expireAfterCalls: number | null = (() => {
  const raw = params.get("expire-after");
  if (raw === null) return null;
  const parsed = Number(raw);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : null;
})();
let refreshAccountCalls = 0;

function clearExpiredFlags(): void {
  state.accountExpired = false;
  accountSessionExpired = false;
  boardExpirePending = false;
  expireAfterCalls = null;
}

/** Mirrors Rust handle_account_refresh on 401: forgets cloud pairing and marks expiry. */
function expireAccountToLocal(): void {
  state.paired = true;
  state.mode = "local";
  state.server = null;
  state.accountEmail = null;
  state.accountProvider = null;
  state.accountDisplayName = null;
  state.accountAvatarUrl = null;
  state.accountSpace = null;
  state.accountExpired = true;
  accountSessionExpired = false;
  boardExpirePending = false;
  expireAfterCalls = null;
}

const delay = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

export async function command(name: string, args: Record<string, unknown>): Promise<unknown> {
  await delay(params.has("slow") ? 1500 : 120);
  if (name === "dashboard_get" && state.server && (params.has("offline") || (params.has("devices-error") && args.path === "devices"))) throw new ApiError("network");
  switch (name) {
    case "dashboard_get":
      if (!state.paired) throw new ApiError("not_paired");
      return dashboard(String(args.path), (args.query ?? {}) as Q);
    case "app_status":
      return { ...state, collector: { ...state.collector } };
    case "subscription_quotas":
      return mockQuotas(params.get("quota"));
    case "pet_snapshot":
      return mockPetSnapshot();
    case "pet_settings":
      petSettingsState = readMockPetSettings();
      return { ...petSettingsState };
    case "pet_live_status":
      return mockPetLiveStatus();
    case "pet_hook_install":
    case "pet_hook_uninstall":
    case "pet_hook_repair": {
      const client = String(args.client ?? "") as HookClient;
      if (!["claude", "codex", "qoder"].includes(client)) throw new ApiError("bad_request");
      const invalid = (params.get("pet-hook-invalid") ?? "").split(",").map((s) => s.trim());
      if (invalid.includes(client)) throw new ApiError("InvalidConfig");
      petSettingsState = readMockPetSettings();
      const hadAnyHookBefore = petSettingsState.hookClaudeEnabled || petSettingsState.hookCodexEnabled || petSettingsState.hookQoderEnabled;
      const enable = name !== "pet_hook_uninstall";
      if (name === "pet_hook_repair") {
        if (!readMockHookStale().has(client)) throw new ApiError("hook_not_installed");
        clearMockHookStale(client);
      }
      if (client === "claude") petSettingsState.hookClaudeEnabled = enable;
      if (client === "codex") petSettingsState.hookCodexEnabled = enable;
      if (client === "qoder") petSettingsState.hookQoderEnabled = enable;
      const hasAnyHookNow = petSettingsState.hookClaudeEnabled || petSettingsState.hookCodexEnabled || petSettingsState.hookQoderEnabled;
      if (!hasAnyHookNow || (name === "pet_hook_install" && !hadAnyHookBefore)) {
        petSettingsState.inlineApprovalEnabled = false;
      }
      writeMockPetSettings(petSettingsState);
      return { ...petSettingsState };
    }
    case "pet_task_decide": {
      const taskId = String(args.taskId ?? "");
      const requestId = String(args.requestId ?? "");
      const decision = String(args.decision ?? "") as PetTaskDecision;
      if (!["allow", "deny", "terminal"].includes(decision)) throw new ApiError("bad_request");
      const settings = readMockPetSettings();
      const visible = readMockLiveTasks(settings);
      const target = visible.find((t) => t.id === taskId && t.approval?.requestId === requestId);
      if (!target || !mockLiveTasks) return false;
      if (decision === "allow" && (!settings.inlineApprovalEnabled || target.approval?.highRisk)) return false;
      if (decision === "allow") {
        mockLiveTasks = mockLiveTasks.map((t) => t.id === taskId ? { ...t, phase: "running", approval: null } : t);
      } else {
        mockLiveTasks = mockLiveTasks.filter((t) => t.id !== taskId);
      }
      return true;
    }
    case "pet_task_focus": {
      const taskId = String(args.taskId ?? "");
      const visible = readMockLiveTasks(readMockPetSettings());
      const target = visible.find((t) => t.id === taskId);
      if (!target || !mockLiveTasks) return false;
      if (target.phase === "error") mockLiveTasks = mockLiveTasks.filter((t) => t.id !== taskId);
      return true;
    }
    case "pet_task_dismiss": {
      const taskId = String(args.taskId ?? "");
      const visible = readMockLiveTasks(readMockPetSettings());
      const target = visible.find((t) => t.id === taskId && (t.phase === "error" || t.phase === "completed"));
      if (!target || !mockLiveTasks) return false;
      mockLiveTasks = mockLiveTasks.filter((t) => t.id !== taskId);
      return true;
    }
    case "pet_sound_test":
      return args.kind === "urgent" || args.kind === "done";
    case "pet_notification_status":
      return mockNotificationStatus();
    case "pet_notification_test": {
      const ns = mockNotificationStatus();
      if (ns.state === "denied") return { ok: false, status: "denied" } satisfies PetNotificationTestResult;
      if (ns.state === "unavailable") return { ok: false, status: "unavailable" } satisfies PetNotificationTestResult;
      return { ok: true, status: "sent" } satisfies PetNotificationTestResult;
    }
    case "pet_open_notification_settings":
      return true;
    case "set_pet_settings": {
      if (params.has("pet-error")) throw new ApiError("server");
      // Same argument shape as the Rust command: { settings: { ...patch } }.
      const raw = (args.settings && typeof args.settings === "object" ? args.settings : {}) as Record<string, unknown>;
      petSettingsState = readMockPetSettings();
      if (typeof raw.enabled === "boolean") petSettingsState.enabled = raw.enabled;
      if (typeof raw.character === "string" && raw.character.trim()) petSettingsState.character = raw.character.trim();
      if (raw.size === "small" || raw.size === "medium" || raw.size === "large") petSettingsState.size = raw.size;
      if (raw.idleLife === "quiet" || raw.idleLife === "lively" || raw.idleLife === "normal") petSettingsState.idleLife = raw.idleLife;
      if (typeof raw.agentDoneReminder === "boolean") petSettingsState.agentDoneReminder = raw.agentDoneReminder;
      if (typeof raw.t3LiveEnabled === "boolean") petSettingsState.t3LiveEnabled = raw.t3LiveEnabled;
      if (typeof raw.hookClaudeEnabled === "boolean") petSettingsState.hookClaudeEnabled = raw.hookClaudeEnabled;
      if (typeof raw.hookCodexEnabled === "boolean") petSettingsState.hookCodexEnabled = raw.hookCodexEnabled;
      if (typeof raw.hookQoderEnabled === "boolean") petSettingsState.hookQoderEnabled = raw.hookQoderEnabled;
      const anyHook = petSettingsState.hookClaudeEnabled || petSettingsState.hookCodexEnabled || petSettingsState.hookQoderEnabled;
      if (typeof raw.inlineApprovalEnabled === "boolean") {
        petSettingsState.inlineApprovalEnabled = anyHook ? raw.inlineApprovalEnabled : false;
      } else if (!anyHook) {
        petSettingsState.inlineApprovalEnabled = false;
      }
      if (raw.doneMinDurationSecs === 0 || raw.doneMinDurationSecs === 15 || raw.doneMinDurationSecs === 60) {
        petSettingsState.doneMinDurationSecs = raw.doneMinDurationSecs;
      }
      if (typeof raw.soundEnabled === "boolean") petSettingsState.soundEnabled = raw.soundEnabled;
      if (raw.systemNotificationMode === "off" || raw.systemNotificationMode === "whenOccluded" || raw.systemNotificationMode === "always") {
        petSettingsState.systemNotificationMode = raw.systemNotificationMode;
      }
      if (typeof raw.bubbles === "boolean") petSettingsState.bubbles = raw.bubbles;
      if (typeof raw.growthDecorations === "boolean") petSettingsState.growthDecorations = raw.growthDecorations;
      if (typeof raw.hoverCard === "boolean") petSettingsState.hoverCard = raw.hoverCard;
      if (typeof raw.clickThrough === "boolean") petSettingsState.clickThrough = raw.clickThrough;
      if (typeof raw.macAllSpaces === "boolean") petSettingsState.macAllSpaces = raw.macAllSpaces;
      writeMockPetSettings(petSettingsState);
      return { ...petSettingsState };
    }
    case "pet_growth":
      return readMockPetGrowth();
    case "reset_pet_growth":
      try {
        if (typeof sessionStorage !== "undefined") sessionStorage.setItem(PET_GROWTH_KEY, "reset");
      } catch {
        // ignore
      }
      return readMockPetGrowth();
    case "pet_open_dashboard":
    case "pet_context_menu":
      return null;
    case "update_status":
      return { ...updateState };
    case "set_auto_check_updates":
      updateState.autoCheck = Boolean(args.enabled);
      return { ...updateState };
    case "check_update": {
      if (["downloading", "installing"].includes(updateState.phase)) return { ...updateState };
      updateState.phase = "checking";
      await delay(350);
      const next = mockUpdateStatus(params.has("update") ? params.get("update") : "latest");
      Object.assign(updateState, next, { autoCheck: updateState.autoCheck });
      return { ...updateState };
    }
    case "install_update": {
      if (!updateState.version || ["downloading", "installing"].includes(updateState.phase)) return { ...updateState };
      Object.assign(updateState, { phase: "downloading", downloadedBytes: 4_200_000, totalBytes: 10_000_000, error: null });
      if (params.get("update") === "async-install-error") {
        // Mirrors the real command: it returns immediately; the Rust task reports
        // a later failure through update_status / update-changed.
        setTimeout(() => Object.assign(updateState, { phase: "error", error: "下载没有完成，请稍后重试。" }), 1600);
        return { ...updateState };
      }
      await delay(1600);
      if (params.get("update") === "install-error") {
        Object.assign(updateState, { phase: "error", error: "下载没有完成，请稍后重试。" });
      } else {
        Object.assign(updateState, { phase: "installing", downloadedBytes: 10_000_000 });
      }
      return { ...updateState };
    }
    case "pair_device":
      if (params.has("pairfail")) throw new ApiError("network");
      if (String(args.code).replace(/[^A-Z0-9]/gi, "").length < 8) throw new ApiError("unauthorized", 401);
      state.paired = true;
      state.mode = "server";
      state.server = String(args.server);
      state.autostart = Boolean(args.autostart);
      clearExpiredFlags();
      return { ...state, collector: { ...state.collector } };
    case "use_local_mode":
      state.paired = true;
      state.mode = "local";
      state.server = null;
      state.autostart = Boolean(args.autostart);
      clearExpiredFlags();
      return { ...state, collector: { ...state.collector } };
    case "unpair_device":
      state.paired = true;
      state.mode = "local";
      state.server = null;
      state.accountEmail = null;
      state.accountProvider = null;
      state.accountDisplayName = null;
      state.accountAvatarUrl = null;
      state.accountSpace = null;
      clearExpiredFlags();
      return { ...state, collector: { ...state.collector } };
    case "remove_local_device":
      if (state.server) throw new ApiError("bad_request", 400);
      state.paired = false;
      state.mode = null;
      state.collector.running = false;
      state.collector.paused = true;
      clearExpiredFlags();
      revoked.add("dev_mock_mbp");
      return { ...state, collector: { ...state.collector } };
    case "set_paused":
      state.collector.paused = Boolean(args.paused);
      state.collector.running = !state.collector.paused;
      return { ...state, collector: { ...state.collector } };
    case "sync_now":
      state.collector.lastScanAt = Date.now();
      return { ...state, collector: { ...state.collector } };
    case "set_autostart":
      state.autostart = Boolean(args.enabled);
      return { ...state, collector: { ...state.collector } };
    case "set_menu_bar_total":
      if (params.has("menubar-error")) throw new ApiError("server");
      state.menuBarTotal = Boolean(args.enabled);
      // A real reload constructs the Rust app again and reads its persistent
      // preference; a browser mock must represent that same behavior.
      if (state.menuBarTotal) params.delete("menubar-off");
      else params.set("menubar-off", "1");
      // The real preference survives a full app restart, not a reset of the
      // fixture's navigation. Keep the mock backend instance across reloads.
      sessionStorage.setItem("tokenlens.mock.menubar-off", String(!state.menuBarTotal));
      return { ...state, collector: { ...state.collector } };
    case "start_github_login":
      if (params.has("githubfail")) throw new ApiError("unavailable");
      return {
        userCode: "ABCD-1234",
        verificationUri: "https://github.com/login/device",
        intervalSeconds: params.has("github-slow-down") ? 1 : 5,
        expiresInSeconds: 900,
      };
    case "poll_github_login": {
      pollCount += 1;
      if (params.has("github-failure")) return { status: "failed", failureCode: "github_email_permission" };
      if (params.has("github-poll-error")) throw new ApiError("account_mismatch");
      if (params.has("github-slow-down") && pollCount === 1) {
        return { status: "slow_down", retryAfterSeconds: 1 };
      }
      if (pollCount % 2 === 1) return { status: "pending" };
      state.accountEmail = "octo@example.com";
      state.accountProvider = "github";
      state.accountDisplayName = "octocat";
      state.accountAvatarUrl = sessionStorage.getItem("tokenlens.mock.avatar");
      state.accountSpace = "我的空间";
      state.server = "https://tokenlens.online";
      state.mode = "server";
      state.paired = true;
      clearExpiredFlags();
      return { status: "ok", app: { ...state, collector: { ...state.collector } } };
    }
    case "open_github_profile":
    case "open_github_device_page":
      return null;
    case "start_google_login":
      if (params.has("googlefail")) throw new ApiError("unavailable");
      googleOpenCount = 0;
      return { authUrl: "https://accounts.google.com/o/oauth2/v2/auth?client_id=fixture&response_type=code&scope=openid+email+profile&state=fixture%26state" };
    case "poll_google_login": {
      googlePollCount += 1;
      if (import.meta.env.DEV && params.has("google-pending")) return { status: "pending" };
      if (googlePollCount % 2 === 1) return { status: "pending" };
      state.accountEmail = "guser@example.com";
      state.accountProvider = "google";
      state.accountDisplayName = "G User";
      state.accountAvatarUrl = sessionStorage.getItem("tokenlens.mock.avatar");
      state.accountSpace = "我的空间";
      state.server = "https://tokenlens.online";
      state.mode = "server";
      state.paired = true;
      clearExpiredFlags();
      return { status: "ok", app: { ...state, collector: { ...state.collector } } };
    }
    case "open_google_auth_page": {
      const attempt = ++googleOpenCount;
      if (import.meta.env.DEV && attempt === Number(params.get("google-open-slow"))) {
        await delay(1500);
        throw new ApiError("server");
      }
      if (import.meta.env.DEV && attempt <= Number(params.get("google-open-fail") ?? 0)) throw new ApiError("server");
      return null;
    }
    case "request_login_code":
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(String(args.email))) throw new ApiError("bad_email");
      return null;
    case "login_account": {
      if (params.has("pairfail") || params.has("offline")) throw new ApiError("network");
      state.accountEmail = String(args.email);
      state.accountProvider = null;
      state.accountDisplayName = null;
      state.accountAvatarUrl = null;
      state.accountSpace = "我的空间";
      state.server = String(args.server);
      state.mode = "server";
      state.paired = true;
      clearExpiredFlags();
      return { ...state, collector: { ...state.collector } };
    }
    case "refresh_account": {
      if (params.has("offline") || params.has("refresh-account-offline")) {
        if (params.has("refresh-account-reject")) throw new ApiError("network");
        return state.accountEmail;
      }
      if (state.accountEmail && accountSessionExpired) {
        expireAccountToLocal();
        return null;
      }
      if (state.accountEmail && expireAfterCalls !== null) {
        if (refreshAccountCalls >= expireAfterCalls) {
          expireAccountToLocal();
          return null;
        }
        refreshAccountCalls += 1;
      }
      return state.accountEmail;
    }
    case "leaderboard":
    case "leaderboard_preview":
    case "set_leaderboard_joined": {
      if (!state.accountEmail || state.mode !== "server") throw new ApiError("not_signed_in");
      const source = args.source as LeaderboardSource;
      if (source.email !== state.accountEmail || source.server !== state.server) throw new ApiError("account_mismatch");
      if (boardExpirePending || accountSessionExpired) {
        expireAccountToLocal();
        throw new ApiError("unauthorized", 401);
      }
      if (params.has("expired-board")) throw new ApiError("unauthorized", 401);
      if (params.has("old-board")) throw new ApiError("not_found", 404);
      if (name === "leaderboard") return mockLeaderboard(state.accountEmail, args.period as LeaderboardPeriod);
      if (params.has("shared-board")) throw new ApiError("forbidden", 403);
      if (name === "leaderboard_preview") {
        if (params.has("preview-error")) throw new ApiError("network");
        if (params.has("profile-unavailable")) throw new ApiError("bad_request", 422);
        return mockPreview(state.accountEmail);
      }
      if (params.has("board-write-error")) throw new ApiError("network");
      const email = state.accountEmail;
      const supportsProfiles = !params.has("anonymous-only") && !params.has("tools-only");
      const supportsToolUsage = params.has("tools-only") || (supportsProfiles && !params.has("no-tool-usage"));
      const identity = args.identity as {
        profile?: LeaderboardProfile | null;
        expectedAlias?: string;
        shareTools?: boolean;
      } | null | undefined;
      const hasProfileField = Boolean(
        identity && Object.prototype.hasOwnProperty.call(identity, "profile") && identity.profile !== undefined,
      );
      if (!args.joined && identity != null) {
        throw new ApiError("bad_request", 400);
      }
      if (!supportsProfiles && (identity?.profile != null || (!supportsToolUsage && hasProfileField))) {
        throw new ApiError("bad_request", 400);
      }
      const shareTools = identity?.shareTools;
      if (shareTools !== undefined && (!supportsToolUsage || typeof shareTools !== "boolean")) {
        throw new ApiError("bad_request", 400);
      }
      if (identity && !hasProfileField && (shareTools === undefined || identity.expectedAlias === undefined)) {
        throw new ApiError("bad_request", 400);
      }
      if (identity?.expectedAlias !== undefined && params.has("left-elsewhere")) {
        boardAliases.delete(email);
        boardProfiles.delete(email);
        boardShareTools.delete(email);
      }
      if ((identity?.expectedAlias !== undefined || shareTools !== undefined) &&
          boardAliases.get(email) !== identity?.expectedAlias) {
        throw new ApiError("server", 412);
      }
      if (
        hasProfileField &&
        identity?.profile &&
        !sameProfile(boardProfiles.get(email), identity.profile) &&
        params.has("expired-preview") &&
        !previewExpiredOnce
      ) {
        previewExpiredOnce = true;
        throw new ApiError("server", 409);
      }
      if (!args.joined) {
        boardAliases.delete(email);
        boardProfiles.delete(email);
        boardShareTools.delete(email);
      } else {
        const aliasChanged =
          !boardAliases.has(email) ||
          (shareTools !== undefined && shareTools !== (boardShareTools.get(email) ?? false)) ||
          (hasProfileField && Boolean(identity?.profile) !== boardProfiles.has(email));
        if (aliasChanged) {
          boardAliases.set(email, "TL-C7D6WA3" + String(++aliasNumber).padStart(3, "0"));
        }
        if (hasProfileField) {
          if (identity?.profile) boardProfiles.set(email, { ...identity.profile });
          else boardProfiles.delete(email);
        }
        if (shareTools !== undefined) boardShareTools.set(email, shareTools);
      }
      if (params.has("board-lost-reply")) throw new ApiError("network");
      return { joined: Boolean(args.joined) };
    }
    case "account_pair_code":
      if (!state.accountEmail) throw new ApiError("not_signed_in");
      return { code: args.rotate ? "NEWW-CODE-0002" : "K7QM-4XPR", replaceable: true };
    case "logout_account":
      // Signing out retires this computer's cloud connection, not its local
      // device or the synthetic cloud registry. A later login restores it.
      state.accountEmail = null;
      state.accountProvider = null;
      state.accountDisplayName = null;
      state.accountAvatarUrl = null;
      state.accountSpace = null;
      state.mode = "local";
      state.server = null;
      clearExpiredFlags();
      return { ...state, collector: { ...state.collector } };
    case "create_pair_code":
      if (!state.server) throw new ApiError("bad_request", 400);
      return { code: "K7QM-4XPR", expiresAt: iso(Date.now() + 10 * 60_000) };
    case "rename_device":
      renamed.set(String(args.deviceId), String(args.displayName));
      return { deviceId: args.deviceId, displayName: args.displayName };
    case "set_device_form_factor": {
      if (!["laptop", "desktop"].includes(String(args.formFactor))) throw new ApiError("bad_request", 400);
      const deviceId = String(args.deviceId);
      const formFactor = args.formFactor as "laptop" | "desktop";
      formFactors.set(deviceId, formFactor);
      sessionStorage.setItem("tokenlens.mock.form-factors", JSON.stringify(Object.fromEntries(formFactors)));
      return { deviceId, formFactor };
    }
    case "rotate_credentials":
      return { ...state, collector: { ...state.collector } };
    case "revoke_device":
      if (args.deviceId === state.deviceId) {
        state.paired = true;
        state.mode = "local";
        state.server = null;
        state.accountEmail = null;
        state.accountProvider = null;
        state.accountDisplayName = null;
        state.accountAvatarUrl = null;
        state.accountSpace = null;
        clearExpiredFlags();
      }
      revoked.add(String(args.deviceId));
      return { ...state, collector: { ...state.collector } };
    default:
      throw new ApiError("not_found");
  }
}
