import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { setLocale } from "../i18n/locale";
import { TipProvider } from "@/components/ui";
import { SettingsProvider } from "@/lib/settings";
import type { SessionPage, SessionSummary, Summary } from "@/lib/types";
import { Overview } from "./Overview";
import { Sessions } from "./Sessions";

const state = vi.hoisted(() => ({
  summary: null as Summary | null,
  sessions: null as SessionPage | null,
  paths: [] as string[],
}));

vi.mock("@/lib/data", () => ({
  useData: () => ({
    filters: { preset: "month", devices: [], deviceScope: "all", clients: [], models: [], projects: [] },
    setFilters: vi.fn(),
    sourceKey: "mock",
    tick: 0,
    timeZone: "UTC",
    query: () => ({}),
    options: { devices: [], clients: [], models: [], projects: [], timeZone: "UTC" },
  }),
  useDashboard: (path: string | null) => {
    if (path) state.paths.push(path);
    if (path === "summary") return { data: state.summary, error: null, loading: false, reload: vi.fn() };
    if (path === "sessions") return { data: state.sessions, error: null, loading: false, reload: vi.fn() };
    return { data: null, error: null, loading: false, reload: vi.fn() };
  },
}));

vi.mock("@/lib/nav", () => ({
  useNav: () => ({ page: "overview", go: vi.fn(), sessionKey: null, openSession: vi.fn() }),
}));

vi.mock("@/lib/status", () => ({
  useStatus: () => ({ status: { mode: "server", platform: "macos" } }),
}));

vi.mock("@/components/Chart", () => ({
  Chart: () => <div data-testid="mock-chart" />,
  baseOption: () => ({}),
}));

function makeSession(overrides: Partial<SessionSummary> = {}): SessionSummary {
  return {
    sessionKey: "k-1",
    sessionId: "sess-000001",
    title: "Test session",
    deviceId: "dev-1",
    deviceName: "MacBook Pro",
    client: "claude",
    models: ["claude-sonnet-4-5-20250929"],
    startedAt: "2026-12-10T10:00:00Z",
    lastUsedAt: "2026-12-10T10:15:00Z",
    turnCount: 4,
    subagentCount: 0,
    totalTokens: 120_000,
    inputTokens: 10_000,
    outputTokens: 6_000,
    cacheReadTokens: 100_000,
    cacheWriteTokens: 4_000,
    reasoningTokens: 0,
    costUsd: 0.42,
    unpricedTokens: 0,
    credits: null,
    messageCount: 6,
    cacheHitRate: 0.877,
    precision: "measured",
    ...overrides,
  };
}

function makeSummary(byModel: Summary["byModel"]): Summary {
  return {
    range: { from: "2026-12-01", to: "2026-12-14", timeZone: "UTC" },
    totalTokens: 200_000,
    inputTokens: 20_000,
    outputTokens: 10_000,
    cacheReadTokens: 160_000,
    cacheWriteTokens: 10_000,
    reasoningTokens: 0,
    costUsd: 1.5,
    unpricedTokens: 0,
    credits: null,
    messageCount: 10,
    cacheHitRate: 0.84,
    precision: "measured",
    sessionCount: 4,
    turnCount: 10,
    activeDays: 3,
    byClient: [],
    byModel,
    byDevice: [],
    byProject: [],
    caveats: [],
    pricing: null,
    generatedAt: "2026-12-14T10:00:00Z",
  };
}

function makeModelRow(key: string, outputTps?: number): Summary["byModel"][number] {
  return {
    key,
    label: key,
    totalTokens: 50_000,
    inputTokens: 5_000,
    outputTokens: 2_000,
    cacheReadTokens: 40_000,
    cacheWriteTokens: 3_000,
    reasoningTokens: 0,
    costUsd: 0.5,
    unpricedTokens: 0,
    credits: null,
    messageCount: 3,
    cacheHitRate: 0.833,
    precision: "measured",
    ...(outputTps !== undefined ? { outputTps } : {}),
  };
}

afterEach(() => {
  cleanup();
  state.summary = null;
  state.sessions = null;
  state.paths = [];
  setLocale("zh-CN");
});

describe("Overview ModelCard TPS column", () => {
  it("renders an independent TPS column without tok/s suffixes and handles zero, missing, and invalid values", () => {
    state.summary = makeSummary([
      makeModelRow("claude-sonnet-4-5-20250929", 42.34),
      makeModelRow("gpt-5-codex", 124.6),
      makeModelRow("claude-zero-output-probe", 0),
      makeModelRow("qoder-auto", undefined),
      makeModelRow("bad-nan-model", Number.NaN),
      makeModelRow("bad-neg-model", -3),
      makeModelRow("bad-inf-model", Number.POSITIVE_INFINITY),
    ]);

    render(
      <SettingsProvider>
        <TipProvider>
          <Overview />
        </TipProvider>
      </SettingsProvider>,
    );

    const card = screen.getByTestId("overview-models");
    const headers = within(card).getAllByRole("columnheader").map((el) => el.textContent?.trim());
    expect(headers).toEqual(["模型", "Tokens", "TPS", "成本", "缓存命中"]);

    const tpsCells = within(card).getAllByTestId("model-output-tps").map((el) => el.textContent);
    expect(tpsCells).toEqual(["42.3", "125", "0", "—", "—", "—", "—"]);

    const tpsTrigger = within(within(card).getByRole("columnheader", { name: "TPS" })).getByText("TPS");
    expect(tpsTrigger.getAttribute("tabindex")).toBe("0");
    fireEvent.focus(tpsTrigger);
    expect(screen.getByRole("tooltip").textContent).toContain("tok/s");
    expect(screen.getByRole("tooltip").textContent).toContain("含子代理");
  });

  it("shows English TPS header tooltip on keyboard focus", () => {
    setLocale("en");
    state.summary = makeSummary([makeModelRow("claude-sonnet-4-5-20250929", 0.04)]);

    render(
      <SettingsProvider>
        <TipProvider>
          <Overview />
        </TipProvider>
      </SettingsProvider>,
    );

    const card = screen.getByTestId("overview-models");
    expect(within(card).getByTestId("model-output-tps").textContent).toBe("<0.1");
    const tpsTrigger = within(within(card).getByRole("columnheader", { name: "TPS" })).getByText("TPS");
    fireEvent.focus(tpsTrigger);
    expect(screen.getByRole("tooltip").textContent).toContain("tok/s");
    expect(screen.getByRole("tooltip").textContent).toContain("including subagents");
  });
});

describe("Sessions table TPS column", () => {
  it("places TPS between Output and Cost, reads SessionSummary.outputTps without per-row detail calls, and handles edge values", () => {
    state.sessions = {
      range: { from: "2026-12-01", to: "2026-12-14", timeZone: "UTC" },
      total: 6,
      generatedAt: "2026-12-14T10:00:00Z",
      sessions: [
        makeSession({ sessionKey: "k-1", outputTps: 63.44 }),
        makeSession({ sessionKey: "k-2", outputTps: 0 }),
        makeSession({ sessionKey: "k-3", outputTps: undefined }),
        makeSession({ sessionKey: "k-4", outputTps: Number.NaN }),
        makeSession({ sessionKey: "k-5", outputTps: -2 }),
        makeSession({ sessionKey: "k-6", outputTps: Number.POSITIVE_INFINITY }),
      ],
    };

    render(
      <SettingsProvider>
        <TipProvider>
          <Sessions />
        </TipProvider>
      </SettingsProvider>,
    );

    const headers = screen.getAllByRole("columnheader").map((el) => el.textContent?.trim());
    const outputIndex = headers.indexOf("输出");
    const tpsIndex = headers.indexOf("TPS");
    const costIndex = headers.indexOf("成本");
    expect(outputIndex).toBeGreaterThan(-1);
    expect(tpsIndex).toBe(outputIndex + 1);
    expect(costIndex).toBe(tpsIndex + 1);

    const values = screen.getAllByTestId("session-output-tps").map((el) => el.textContent);
    expect(values).toEqual(["63.4", "0", "—", "—", "—", "—"]);

    // Never fetches sessions/<key> detail endpoints for list rows.
    expect(state.paths.filter((p) => p.startsWith("sessions/"))).toEqual([]);

    const tpsTrigger = within(screen.getByRole("columnheader", { name: "TPS" })).getByText("TPS");
    expect(tpsTrigger.getAttribute("tabindex")).toBe("0");
    fireEvent.focus(tpsTrigger);
    expect(screen.getByRole("tooltip").textContent).toContain("tok/s");
    expect(screen.getByRole("tooltip").textContent).toContain("不含子代理");
  });

  it("places TPS between Output and Cost in English with accessible tooltip", () => {
    setLocale("en");
    state.sessions = {
      range: { from: "2026-12-01", to: "2026-12-14", timeZone: "UTC" },
      total: 1,
      generatedAt: "2026-12-14T10:00:00Z",
      sessions: [makeSession({ sessionKey: "k-en", outputTps: 10_200 })],
    };

    render(
      <SettingsProvider>
        <TipProvider>
          <Sessions />
        </TipProvider>
      </SettingsProvider>,
    );

    const headers = screen.getAllByRole("columnheader").map((el) => el.textContent?.trim());
    expect(headers.indexOf("TPS")).toBe(headers.indexOf("Output") + 1);
    expect(headers.indexOf("Cost")).toBe(headers.indexOf("TPS") + 1);
    expect(screen.getByTestId("session-output-tps").textContent).toBe("10.2K");

    const tpsTrigger = within(screen.getByRole("columnheader", { name: "TPS" })).getByText("TPS");
    fireEvent.focus(tpsTrigger);
    expect(screen.getByRole("tooltip").textContent).toContain("tok/s");
    expect(screen.getByRole("tooltip").textContent).toContain("excluding subagents");
  });
});
