import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { DataProvider, useDashboard, useData } from "./data";
import { useQuotas } from "@/pages/Quota";
import { DEFAULT_FILTERS, type Query } from "./range";

const mock = vi.hoisted(() => ({
  get: vi.fn<(path: string, query?: Query) => Promise<unknown>>(),
  quota: vi.fn<() => Promise<unknown>>(),
  native: new Map<string, () => void>(),
  interval: 60,
}));
vi.mock("./api", () => ({ dashboardGet: mock.get, isTauri: () => true, app: { subscriptionQuotas: mock.quota } }));
vi.mock("./settings", () => ({ useSettings: () => ({ settings: { refreshSeconds: mock.interval } }) }));
vi.mock("@tauri-apps/api/event", () => ({
  listen: async (event: string, callback: () => void) => {
    mock.native.set(event, callback);
    return () => { if (mock.native.get(event) === callback) mock.native.delete(event); };
  },
}));
// A Los Angeles computer can be on the previous date to its dashboard.
vi.mock("./range", async (original) => ({
  ...await original<typeof import("./range")>(), systemTimeZone: () => "America/Los_Angeles",
}));

let visible: boolean;
let tokens: number;
function Readings() {
  const { query, refresh } = useData();
  const { data } = useDashboard<{ totalTokens: number }>("summary", query());
  const { quotas } = useQuotas();
  return <>
    <output data-testid="tokens">{data?.totalTokens}</output>
    <output data-testid="quota">{quotas?.subscriptions[0]?.windows[0]?.usedPercent}</output>
    <button onClick={refresh}>刷新</button>
  </>;
}
function open(sourceKey = "server:fixture") {
  return render(<DataProvider key={sourceKey} enabled sourceKey={sourceKey}><Readings /></DataProvider>);
}
const tokensShown = () => screen.getByTestId("tokens").textContent;
const quotaShown = () => screen.getByTestId("quota").textContent;
const summaries = () => mock.get.mock.calls.filter(([path]) => path === "summary");
const dates = () => summaries().map(([, q]) => q?.to);
const reads = () => [summaries().length, mock.get.mock.calls.filter(([p]) => p === "filters").length, mock.quota.mock.calls.length];
const settle = async () => { await act(async () => {}); };
const advance = async (ms: number) => { await act(async () => { await vi.advanceTimersByTimeAsync(ms); }); };
function holdFilters() {
  let reply!: (value: { timeZone: string }) => void;
  const pending = new Promise(resolve => { reply = resolve; });
  mock.get.mockImplementation(async path => path === "filters" ? pending : { totalTokens: tokens });
  return async (timeZone: string) => { await act(async () => { reply({ timeZone }); }); };
}
async function visibility(next: boolean) {
  visible = next;
  await act(async () => { document.dispatchEvent(new Event("visibilitychange")); });
}
async function focus() {
  await act(async () => { window.dispatchEvent(new Event("focus")); });
}
beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-12-03T18:00:00Z"));
  visible = true;
  tokens = 100;
  mock.interval = 60;
  mock.native.clear();
  vi.spyOn(document, "visibilityState", "get").mockImplementation(() => visible ? "visible" : "hidden");
  const prefs = new Map([["tokenlens.filters.v1", JSON.stringify({ ...DEFAULT_FILTERS, preset: "today" })]]);
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => prefs.get(key) ?? null,
    setItem: (key: string, value: string) => prefs.set(key, value),
  });
  mock.get.mockReset().mockImplementation(async path => path === "filters" ? { timeZone: "Asia/Shanghai" } : { totalTokens: tokens });
  mock.quota.mockReset().mockImplementation(async () => ({ subscriptions: [{ windows: [{ usedPercent: tokens / 10 }] }] }));
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals(); vi.useRealTimers(); });

it.each([
  ["Asia/Shanghai", ["2026-12-04"]],
  ["America/New_York", ["2026-12-04", "2026-12-03"]],
] as const)("reopens on the remembered day, then reconciles the server's %s reply", async (nextZone, expectedDates) => {
  const first = open();
  await settle();
  first.unmount();
  mock.get.mockClear();
  const reply = holdFilters();
  open();
  await settle();
  expect(mock.get).toHaveBeenCalledWith("filters");
  expect(dates()).toEqual(["2026-12-04"]);
  await reply(nextZone);
  expect(dates()).toEqual(expectedDates);
  expect(localStorage.getItem("tokenlens.timeZone.v1.server:fixture")).toBe(nextZone);
});

it.each(["first connection", "another source", "invalid saved zone", "storage unavailable"])("waits for the server day on %s", async scenario => {
  if (scenario === "another source") {
    const first = open("server:other");
    await settle();
    first.unmount();
    mock.get.mockClear();
  } else if (scenario === "invalid saved zone") {
    localStorage.setItem("tokenlens.timeZone.v1.server:fixture", "Invalid/Zone");
  } else if (scenario === "storage unavailable") {
    vi.spyOn(localStorage, "getItem").mockImplementation(() => { throw new Error("storage unavailable"); });
    vi.spyOn(localStorage, "setItem").mockImplementation(() => { throw new Error("storage unavailable"); });
  }
  const reply = holdFilters();
  open();
  await settle();
  expect(dates()).toEqual([]);
  await reply("Asia/Shanghai");
  expect(dates()).toEqual(["2026-12-04"]);
});

it("reads the local day immediately and does not persist a local zone", async () => {
  const reply = holdFilters();
  open("local:fixture");
  await settle();
  expect(dates()).toEqual(["2026-12-03"]);
  await reply("America/Los_Angeles");
  expect(dates()).toEqual(["2026-12-03"]);
  expect(localStorage.getItem("tokenlens.timeZone.v1.local:fixture")).toBeNull();
});

it.each([0, 60])("reads tokens and quota on return without a click or a periodic tick (%i s)", async seconds => {
  mock.interval = seconds;
  open();
  await settle();
  expect([tokensShown(), quotaShown()]).toEqual(["100", "10"]);
  const reads = summaries().length;
  const quotaReads = mock.quota.mock.calls.length;
  await visibility(false);
  tokens = 200;
  await act(async () => { await vi.advanceTimersByTimeAsync(3 * 60 * 60_000); });
  expect(summaries()).toHaveLength(reads);
  expect(mock.quota).toHaveBeenCalledTimes(quotaReads);
  await visibility(true);
  await focus();
  await act(async () => { mock.native.get("dashboard-opened")?.(); });
  expect({ tokens: tokensShown(), quota: quotaShown(), reads: summaries().length - reads, quotaReads: mock.quota.mock.calls.length - quotaReads })
    .toEqual({ tokens: "200", quota: "20", reads: 1, quotaReads: 1 });
});

it.each(["native", "focus", "history"])("reopens via %s even with periodic refresh disabled", async trigger => {
  mock.interval = 0;
  const view = open();
  await settle();
  const reads = summaries().length;
  tokens = 200;
  await advance(10_001);
  await act(async () => {
    if (trigger === "native") mock.native.get("dashboard-opened")?.();
    if (trigger === "focus") window.dispatchEvent(new Event("focus"));
    if (trigger === "history") window.dispatchEvent(new PageTransitionEvent("pageshow", { persisted: true }));
  });
  expect(tokensShown()).toBe("200");
  expect(summaries()).toHaveLength(reads + 1);
  tokens = 300;
  fireEvent.click(screen.getByText("刷新"));
  await settle();
  expect(tokensShown()).toBe("300");
  view.unmount();
  await settle();
  expect(mock.native.size).toBe(0);
  await focus();
  expect(summaries()).toHaveLength(reads + 2);
});

it("uses the system day after a failed lookup and corrects it when the retry succeeds", async () => {
  mock.get.mockRejectedValueOnce(new Error("offline"));
  open();
  await settle();
  expect(tokensShown()).toBe("100");
  expect(dates()).toEqual(["2026-12-03"]);
  expect(localStorage.getItem("tokenlens.timeZone.v1.server:fixture")).toBeNull();
  await advance(3000);
  expect(dates()).toEqual(["2026-12-03", "2026-12-04"]);
});

it("shares a ten-second window across blur, visibility, focus, history and native opens", async () => {
  open();
  await settle();
  expect(reads()).toEqual([1, 1, 1]);
  window.dispatchEvent(new Event("blur"));
  await visibility(false);
  await advance(9999);
  await visibility(true);
  await focus();
  await act(async () => { window.dispatchEvent(new PageTransitionEvent("pageshow", { persisted: true })); });
  await act(async () => { mock.native.get("dashboard-opened")?.(); });
  expect(reads()).toEqual([1, 1, 1]);
  await advance(1);
  await focus();
  expect(reads()).toEqual([2, 2, 2]);
});

it("manual refresh starts a new ten-second window, including for a visible timer tick", async () => {
  mock.interval = 30;
  open();
  await settle();
  await advance(20_000);
  await focus();
  await advance(5000);
  fireEvent.click(screen.getByText("刷新"));
  await settle();
  expect(reads()).toEqual([3, 3, 3]);
  await advance(5000); // the 30s tick is ten seconds after focus but only five after the click
  await focus();
  expect(reads()).toEqual([3, 3, 3]);
  await advance(30_000);
  expect(reads()).toEqual([4, 4, 4]);
});

it("disables periodic dashboard reads and treats a backwards clock as expired on focus", async () => {
  mock.interval = 0;
  open();
  await settle();
  await advance(120_000);
  expect(reads().slice(0, 2)).toEqual([1, 1]);
  vi.setSystemTime(new Date("2026-12-03T17:59:59Z"));
  await focus();
  expect(reads().slice(0, 2)).toEqual([2, 2]);
});

it("keeps the visible timer and coalesces an initial focus with the mount", async () => {
  open();
  await settle();
  const reads = summaries().length;
  const quotaReads = mock.quota.mock.calls.length;
  await focus();
  expect(summaries()).toHaveLength(reads);
  expect(mock.quota).toHaveBeenCalledTimes(quotaReads);
  tokens = 300;
  await act(async () => { await vi.advanceTimersByTimeAsync(60_000); });
  expect(tokensShown()).toBe("300");
  expect(summaries()).toHaveLength(reads + 1);
  expect(mock.quota).toHaveBeenCalledTimes(quotaReads + 1);
});
