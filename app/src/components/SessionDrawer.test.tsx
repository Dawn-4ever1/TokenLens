import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { setLocale } from "../i18n/locale";
import { cacheShiftTurns } from "@/lib/sessionInsights";
import type { SessionDetail, SessionTurn } from "@/lib/types";
import { SettingsProvider } from "@/lib/settings";
import { TipProvider } from "./ui";
import { SessionDrawer } from "./SessionDrawer";

const mockData = vi.hoisted(() => ({
  detail: null as SessionDetail | null,
}));

vi.mock("@/lib/data", () => ({
  useData: () => ({ timeZone: "UTC" }),
  useDashboard: () => ({ data: mockData.detail, error: null, reload: vi.fn() }),
}));

vi.mock("./Chart", () => ({
  Chart: () => <div data-testid="mock-turn-chart" />,
  baseOption: () => ({}),
}));

function makeTurn(overrides: Partial<SessionTurn> = {}): SessionTurn {
  const inputTokens = overrides.inputTokens ?? 200;
  const outputTokens = overrides.outputTokens ?? 400;
  const cacheReadTokens = overrides.cacheReadTokens ?? 1_000;
  const cacheWriteTokens = overrides.cacheWriteTokens ?? 0;
  const reasoningTokens = overrides.reasoningTokens ?? 0;
  const totalTokens = overrides.totalTokens ?? inputTokens + outputTokens + cacheReadTokens + cacheWriteTokens + reasoningTokens;
  return {
    index: 1,
    startedAt: "2026-12-10T10:00:00Z",
    endedAt: "2026-12-10T10:00:10Z",
    durationMs: 10_000,
    durationComplete: true,
    models: ["claude-sonnet-4-5-20250929"],
    isSubagent: false,
    totalTokens,
    inputTokens,
    outputTokens,
    cacheReadTokens,
    cacheWriteTokens,
    reasoningTokens,
    costUsd: 0.02,
    unpricedTokens: 0,
    credits: null,
    messageCount: 1,
    cacheHitRate: 0.8,
    precision: "measured",
    ...overrides,
  };
}

function makeDetail(turns: SessionTurn[], truncated = false): SessionDetail {
  return {
    session: {
      sessionKey: "sess-key-drawer",
      sessionId: "sess-drawer",
      title: "Drawer speed fixture",
      deviceId: "dev-1",
      deviceName: "MacBook Pro",
      client: "claude",
      models: ["claude-sonnet-4-5-20250929"],
      startedAt: "2026-12-10T10:00:00Z",
      lastUsedAt: "2026-12-10T10:20:00Z",
      turnCount: turns.filter((t) => !t.isSubagent).length,
      subagentCount: new Set(turns.filter((t) => t.isSubagent).map((t) => t.subagentSessionId ?? "sub")).size,
      totalTokens: 50_000,
      inputTokens: 5_000,
      outputTokens: 10_000,
      cacheReadTokens: 35_000,
      cacheWriteTokens: 0,
      reasoningTokens: 0,
      costUsd: 0.25,
      unpricedTokens: 0,
      credits: null,
      messageCount: turns.length,
      cacheHitRate: 0.875,
      precision: "measured",
    },
    turns,
    subagents: [],
    truncated,
    generatedAt: "2026-12-10T10:21:00Z",
  };
}

function renderDrawer(detail: SessionDetail) {
  mockData.detail = detail;
  return render(
    <SettingsProvider>
      <TipProvider>
        <SessionDrawer sessionKey={detail.session.sessionKey} onClose={() => {}} />
      </TipProvider>
    </SettingsProvider>,
  );
}

afterEach(() => {
  cleanup();
  mockData.detail = null;
  setLocale("zh-CN");
});

const beforeShift = (overrides: Partial<SessionTurn> = {}) => makeTurn({
  index: 1, cacheReadTokens: 2048, cacheWriteTokens: 1024, ...overrides,
});
const afterShift = (overrides: Partial<SessionTurn> = {}) => makeTurn({
  index: 2, cacheReadTokens: 1024, cacheWriteTokens: 2048, ...overrides,
});

function detailWithShares(): SessionDetail {
  const a = afterShift({ index: 3, isSubagent: true, subagentSessionId: "agent-a", totalTokens: 12_000 });
  const b = afterShift({ index: 4, isSubagent: true, subagentSessionId: "agent-b", totalTokens: 8_000 });
  const detail = makeDetail([beforeShift(), afterShift(), a, b]);
  return {
    ...detail,
    subagentCostShare: 0.375,
    subagents: [a, b].map((turn) => ({
      ...turn, sessionId: turn.subagentSessionId!, lastUsedAt: turn.endedAt, turnCount: 1,
    })),
  };
}

describe("SessionDrawer usage insights", () => {
  it("shows subagent token aggregates over the whole session and the supplied cost share", () => {
    renderDrawer(detailWithShares());
    expect(screen.getByTestId("subagent-token-share").textContent).toBe("40.0%");
    expect(screen.getByTestId("subagent-cost-share").textContent).toBe("37.5%");
    expect(screen.getByTestId("turn-cache-shift").textContent).toBe("缓存读下降 · 写上升");
  });

  it.each([undefined, NaN, Infinity, -0.1, 1.01])("shows a dash for unavailable cost share %s", (subagentCostShare) => {
    renderDrawer({ ...detailWithShares(), subagentCostShare });
    expect(screen.getByTestId("subagent-token-share").textContent).toBe("40.0%");
    expect(screen.getByTestId("subagent-cost-share").textContent).toBe("—");
  });

  it("keeps a valid 0% cost share even when rounded dollars and session tokens are zero", () => {
    setLocale("en");
    const detail = detailWithShares();
    renderDrawer({ ...detail, session: { ...detail.session, totalTokens: 0, costUsd: 0 }, subagentCostShare: 0 });
    expect(screen.getByTestId("subagent-shares").textContent).toContain("Subagents’ share of the session");
    expect(screen.getByTestId("subagent-token-share").textContent).toBe("—");
    expect(screen.getByTestId("subagent-cost-share").textContent).toBe("0.0%");
    expect(screen.getByTestId("turn-cache-shift").textContent).toBe("Cache reads ↓ · writes ↑");
  });

  it("suppresses both shares and cache comparisons when detail is truncated", () => {
    renderDrawer({ ...detailWithShares(), truncated: true });
    expect(screen.getByTestId("subagent-token-share").textContent).toBe("—");
    expect(screen.getByTestId("subagent-cost-share").textContent).toBe("—");
    expect(screen.queryByTestId("turn-cache-shift")).toBeNull();
  });

  it("compares across the initial display limit when all rows are shown", () => {
    const first = Array.from({ length: 300 }, (_, i) => beforeShift({ index: i + 1 }));
    renderDrawer(makeDetail([...first, afterShift({ index: 301 })]));
    expect(screen.queryByTestId("turn-cache-shift")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: /显示全部 301 轮/ }));
    expect(screen.getByTestId("turn-cache-shift").closest("tr")?.firstElementChild?.textContent).toBe("301");
  });
});

describe("cache-shift comparisons", () => {
  it("follows adjacent turns in each stream, including interleaved subagents", () => {
    const sub = (subagentSessionId?: string) => ({ isSubagent: true, subagentSessionId });
    const turns = [
      beforeShift(),
      beforeShift({ index: 2, ...sub("agent-a"), cacheWriteTokens: 0 }),
      afterShift({ index: 3, ...sub("agent-b") }),
      afterShift({ index: 4 }),
      afterShift({ index: 5, ...sub("agent-a"), cacheWriteTokens: 1024 }),
      beforeShift({ index: 6, ...sub() }),
      afterShift({ index: 7, ...sub() }),
    ];
    expect([...cacheShiftTurns(turns, false)]).toEqual([4, 5]);
  });

  it.each([
    { cacheReadTokens: 1025 },
    { cacheWriteTokens: 2047 },
    { models: ["other"] },
    { models: ["model-a", "model-b"] },
    { precision: "mixed" },
    { cacheWriteTokens: Infinity },
  ] satisfies Partial<SessionTurn>[])("skips insufficient or incomparable changes (%o)", (overrides) => {
    expect([...cacheShiftTurns([beforeShift(), afterShift(overrides)], false)]).toEqual([]);
  });

  it("requires both relative and absolute changes and does not skip an intervening unmeasured turn", () => {
    expect([...cacheShiftTurns([beforeShift({ models: ["a", "b"] }), afterShift()], false)]).toEqual([]);
    expect([...cacheShiftTurns([beforeShift({ cacheReadTokens: 4096 }), afterShift({ cacheReadTokens: 3000 })], false)]).toEqual([]);
    expect([...cacheShiftTurns([beforeShift({ cacheWriteTokens: 4096 }), afterShift({ cacheWriteTokens: 6000 })], false)]).toEqual([]);
    expect([...cacheShiftTurns([beforeShift({ cacheReadTokens: 1024 }), afterShift({ cacheReadTokens: 512 })], false)]).toEqual([]);
    expect([...cacheShiftTurns([beforeShift({ cacheWriteTokens: 0 }), afterShift({ cacheWriteTokens: 512 })], false)]).toEqual([]);
    expect([...cacheShiftTurns([
      beforeShift(),
      beforeShift({ index: 2, precision: "estimated" }),
      afterShift({ index: 3 }),
    ], false)]).toEqual([]);
  });
});

describe("SessionDrawer speed summary and per-turn TPS", () => {
  it("renders weighted summary, median duration, n/N, explanation, zero-output row, and subagent row excluded from summary", () => {
    const detail = makeDetail([
      // Main 1: 100 tok / 1s = 100 tok/s
      makeTurn({ index: 1, outputTokens: 100, durationMs: 1_000 }),
      // Main 2: 0 tok / 4s = 0 tok/s (still counted!)
      makeTurn({ index: 2, outputTokens: 0, durationMs: 4_000 }),
      // Main 3: 400 tok / 15s = 26.7 tok/s
      makeTurn({ index: 3, outputTokens: 400, durationMs: 15_000 }),
      // Main 4: incomplete duration -> row TPS is —, not in n
      makeTurn({ index: 4, outputTokens: 500, durationMs: 5_000, durationComplete: false }),
      // Subagent: 1000 tok / 2s = 500 tok/s in row, excluded from summary
      makeTurn({ index: 5, isSubagent: true, subagentSessionId: "sub-a", outputTokens: 1_000, durationMs: 2_000 }),
    ]);

    renderDrawer(detail);

    // Weighted main output TPS = (100 + 0 + 400) * 1000 / (1000 + 4000 + 15000) = 25.0 tok/s
    expect(screen.getByTestId("speed-output-tps").textContent).toContain("25.0 tok/s");
    // Median of [1000, 4000, 15000] = 4000 ms -> 4 秒
    expect(screen.getByTestId("speed-median-duration").textContent).toContain("4 秒");
    expect(screen.getByTestId("speed-countable-turns").textContent).toContain("3/4");
    expect(screen.queryByTestId("speed-unavailable-reason")).toBeNull();
    expect(screen.getByTestId("speed-note").textContent).toMatch(/每秒输出 token/);

    expect(screen.getAllByTestId("turn-elapsed-tps")[3]?.textContent).toContain("5 秒（部分）");
    const rowTps = screen.getAllByTestId("turn-tps").map((el) => el.textContent);
    expect(rowTps).toEqual(["100 tok/s", "0 tok/s", "26.7 tok/s", "—", "500 tok/s"]);
  });

  it("summarizes all detail.turns even before expanding beyond the initial 300-turn slice", () => {
    const first300 = Array.from({ length: 300 }, (_, i) =>
      makeTurn({ index: i + 1, outputTokens: 100, durationMs: 10_000 }),
    );
    const tail310 = Array.from({ length: 310 }, (_, i) =>
      makeTurn({ index: 301 + i, outputTokens: 1_000, durationMs: 20_000 }),
    );
    renderDrawer(makeDetail([...first300, ...tail310]));

    // Only 300 rows rendered initially, yet summary covers all 610 turns
    expect(screen.getAllByTestId("turn-tps")).toHaveLength(300);
    // Weighted = (300*100 + 310*1000)*1000 / (300*10000 + 310*20000) = 340_000_000 / 9_200_000 = 36.956... -> 37.0 tok/s
    expect(screen.getByTestId("speed-output-tps").textContent).toContain("37.0 tok/s");
    expect(screen.getByTestId("speed-median-duration").textContent).toContain("20 秒");
    expect(screen.getByTestId("speed-countable-turns").textContent).toContain("610/610");
  });

  it("omits speed and shows clear explanations for truncated, legacy, and estimated sessions in zh-CN and en", () => {
    const truncated = makeDetail([makeTurn({ outputTokens: 500, durationMs: 5_000 })], true);
    renderDrawer(truncated);
    expect(screen.getByTestId("speed-output-tps").textContent).toContain("—");
    expect(screen.getByTestId("speed-median-duration").textContent).toContain("—");
    expect(screen.getByTestId("speed-countable-turns").textContent).toContain("—");
    expect(screen.getByTestId("speed-unavailable-reason").textContent).toMatch(/已截断/);
    expect(screen.getAllByTestId("turn-tps").map((el) => el.textContent)).toEqual(["—"]);

    cleanup();
    const estimated = makeDetail([makeTurn({ precision: "estimated", durationComplete: true, durationMs: 5_000, outputTokens: 500 })]);
    renderDrawer(estimated);
    expect(screen.getByTestId("speed-output-tps").textContent).toContain("—");
    expect(screen.getByTestId("speed-countable-turns").textContent).toContain("0/1");
    expect(screen.getByTestId("speed-unavailable-reason").textContent).toMatch(/没有实测的输出量/);
    expect(screen.getAllByTestId("turn-tps").map((el) => el.textContent)).toEqual(["—"]);

    cleanup();
    setLocale("en");
    const legacy = makeDetail([makeTurn({ durationComplete: undefined, durationMs: 5_000, outputTokens: 500 })]);
    renderDrawer(legacy);
    expect(screen.getByTestId("speed-output-tps").textContent).toContain("Main output TPS");
    expect(screen.getByTestId("speed-output-tps").textContent).toContain("—");
    expect(screen.getByTestId("speed-countable-turns").textContent).toContain("0/1");
    expect(screen.getByTestId("speed-unavailable-reason").textContent).toMatch(/does not report complete turn durations/);
    expect(screen.getByTestId("speed-note").textContent).toMatch(/tools and waiting/);
    expect(screen.getAllByTestId("turn-tps").map((el) => el.textContent)).toEqual(["—"]);
  });
});
