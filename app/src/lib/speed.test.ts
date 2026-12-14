import { describe, expect, it } from "vitest";
import { isValidSpeedTurn, median, summarizeSessionSpeed, turnOutputTps } from "./speed";
import type { SessionDetail, SessionTurn } from "./types";

function makeTurn(overrides: Partial<SessionTurn> = {}): SessionTurn {
  const inputTokens = overrides.inputTokens ?? 500;
  const outputTokens = overrides.outputTokens ?? 600;
  const cacheReadTokens = overrides.cacheReadTokens ?? 2_000;
  const cacheWriteTokens = overrides.cacheWriteTokens ?? 100;
  const reasoningTokens = overrides.reasoningTokens ?? 0;
  const totalTokens = overrides.totalTokens ?? inputTokens + outputTokens + cacheReadTokens + cacheWriteTokens + reasoningTokens;
  return {
    index: 1,
    startedAt: "2026-12-10T10:00:00Z",
    endedAt: "2026-12-10T10:01:00Z",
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
    costUsd: 0.05,
    unpricedTokens: 0,
    credits: null,
    messageCount: 2,
    cacheHitRate: 0.8,
    precision: "measured",
    ...overrides,
  };
}

function makeDetail(turns: SessionTurn[], truncated = false): SessionDetail {
  return {
    session: {
      sessionKey: "sess-key-1",
      sessionId: "sess-1",
      title: "Speed test session",
      deviceId: "dev-1",
      deviceName: "MacBook Pro",
      client: "claude",
      models: ["claude-sonnet-4-5-20250929"],
      startedAt: "2026-12-10T10:00:00Z",
      lastUsedAt: "2026-12-10T10:30:00Z",
      turnCount: turns.filter((t) => !t.isSubagent).length,
      subagentCount: new Set(turns.filter((t) => t.isSubagent).map((t) => t.subagentSessionId ?? "sub")).size,
      totalTokens: 10_000,
      inputTokens: 1_000,
      outputTokens: 2_000,
      cacheReadTokens: 6_000,
      cacheWriteTokens: 500,
      reasoningTokens: 500,
      costUsd: 0.1,
      unpricedTokens: 0,
      credits: null,
      messageCount: turns.length,
      cacheHitRate: 0.8,
      precision: "measured",
    },
    turns,
    subagents: [],
    truncated,
    generatedAt: "2026-12-10T10:31:00Z",
  };
}

describe("turnOutputTps and isValidSpeedTurn", () => {
  it("computes output-only TPS for valid measured turns, excluding reasoning/input/cache", () => {
    const turn = makeTurn({
      inputTokens: 5_000,
      outputTokens: 400,
      reasoningTokens: 3_000,
      cacheReadTokens: 80_000,
      cacheWriteTokens: 10_000,
      durationMs: 8_000,
      durationComplete: true,
      precision: "measured",
    });
    expect(isValidSpeedTurn(turn)).toBe(true);
    expect(turnOutputTps(turn)).toBeCloseTo(50, 6);
  });

  it("counts zero output as 0 tok/s when other conditions hold", () => {
    const turn = makeTurn({ outputTokens: 0, durationMs: 4_000, durationComplete: true, precision: "measured" });
    expect(isValidSpeedTurn(turn)).toBe(true);
    expect(turnOutputTps(turn)).toBe(0);
  });

  it("computes per-row TPS for subagent turns independently", () => {
    const subTurn = makeTurn({
      isSubagent: true,
      subagentSessionId: "sub-1",
      outputTokens: 900,
      durationMs: 15_000,
      durationComplete: true,
      precision: "measured",
    });
    expect(turnOutputTps(subTurn)).toBeCloseTo(60, 6);
  });

  it("rejects non-measured precisions", () => {
    for (const precision of ["estimated", "mixed", "unknown"] as const) {
      const turn = makeTurn({ precision, durationMs: 5_000, durationComplete: true, outputTokens: 500 });
      expect(isValidSpeedTurn(turn)).toBe(false);
      expect(turnOutputTps(turn)).toBeNull();
    }
  });

  it("rejects missing or false durationComplete (old servers never guessed from timestamps)", () => {
    const legacy = makeTurn({
      durationComplete: undefined,
      durationMs: 5_000,
      startedAt: "2026-12-10T10:00:00Z",
      endedAt: "2026-12-10T10:00:05Z",
    });
    const incomplete = makeTurn({ durationComplete: false, durationMs: 5_000 });
    expect(turnOutputTps(legacy)).toBeNull();
    expect(turnOutputTps(incomplete)).toBeNull();
  });

  it("rejects invalid durationMs and outputTokens values", () => {
    for (const durationMs of [undefined, 0, -1, -5_000, Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]) {
      expect(turnOutputTps(makeTurn({ durationMs }))).toBeNull();
    }
    for (const outputTokens of [-1, Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]) {
      expect(turnOutputTps(makeTurn({ outputTokens }))).toBeNull();
    }
  });

  it("returns null when session detail is truncated", () => {
    const turn = makeTurn({ outputTokens: 500, durationMs: 5_000, durationComplete: true, precision: "measured" });
    expect(isValidSpeedTurn(turn, true)).toBe(false);
    expect(turnOutputTps(turn, true)).toBeNull();
  });
});

describe("median", () => {
  it("handles empty, odd, even, and unsorted inputs without mutating the input", () => {
    expect(median([])).toBeNull();
    expect(median([4_200])).toBe(4_200);
    const unsorted = [20_000, 1_000, 3_000];
    expect(median(unsorted)).toBe(3_000);
    expect(unsorted).toEqual([20_000, 1_000, 3_000]);
    expect(median([20_000, 1_000, 6_000, 2_000])).toBe(4_000);
  });
});

describe("summarizeSessionSpeed", () => {
  it("computes duration-weighted output TPS instead of arithmetic mean of per-turn TPS", () => {
    // Turn 1: 100 tok in 1s = 100 tok/s
    // Turn 2: 100 tok in 9s = 11.11 tok/s
    // Arithmetic mean would be 55.56 tok/s; weighted output TPS = (100+100)*1000/(1000+9000) = 20 tok/s
    const detail = makeDetail([
      makeTurn({ index: 1, outputTokens: 100, reasoningTokens: 5_000, durationMs: 1_000 }),
      makeTurn({ index: 2, outputTokens: 100, reasoningTokens: 5_000, durationMs: 9_000 }),
    ]);
    const summary = summarizeSessionSpeed(detail);
    expect(summary.outputTps).toBeCloseTo(20, 6);
    expect(summary.medianDurationMs).toBe(5_000);
    expect(summary.validMainTurns).toBe(2);
    expect(summary.totalMainTurns).toBe(2);
    expect(summary.unavailableReason).toBeNull();
  });

  it("includes zero-output valid turns in countable count, weighted denominator, and median", () => {
    const detail = makeDetail([
      makeTurn({ index: 1, outputTokens: 0, durationMs: 5_000 }),
      makeTurn({ index: 2, outputTokens: 500, durationMs: 5_000 }),
      makeTurn({ index: 3, outputTokens: 0, durationMs: 15_000 }),
    ]);
    const summary = summarizeSessionSpeed(detail);
    // Weighted = 500 * 1000 / 25_000 = 20 tok/s; median of [5000, 5000, 15000] = 5000
    expect(summary.outputTps).toBeCloseTo(20, 6);
    expect(summary.medianDurationMs).toBe(5_000);
    expect(summary.validMainTurns).toBe(3);
    expect(summary.totalMainTurns).toBe(3);

    const allZero = makeDetail([
      makeTurn({ index: 1, outputTokens: 0, durationMs: 3_000 }),
      makeTurn({ index: 2, outputTokens: 0, durationMs: 7_000 }),
    ]);
    expect(summarizeSessionSpeed(allZero).outputTps).toBe(0);
    expect(summarizeSessionSpeed(allZero).medianDurationMs).toBe(5_000);
    expect(summarizeSessionSpeed(allZero).validMainTurns).toBe(2);
  });

  it("excludes subagents and invalid main turns from summary and median", () => {
    const detail = makeDetail([
      makeTurn({ index: 1, outputTokens: 400, durationMs: 10_000 }),
      makeTurn({ index: 2, outputTokens: 800, durationMs: 20_000 }),
      // Invalid main turns (should still count in totalMainTurns N=4, not in validMainTurns n=2)
      makeTurn({ index: 3, outputTokens: 1_000, durationMs: 50_000, durationComplete: false }),
      makeTurn({ index: 4, outputTokens: 1_000, durationMs: 1_000, precision: "estimated" }),
      // Valid subagent turns (excluded from both n and N, and from TPS & median)
      makeTurn({ index: 5, isSubagent: true, subagentSessionId: "sub-1", outputTokens: 9_000, durationMs: 1_000 }),
      makeTurn({ index: 6, isSubagent: true, subagentSessionId: "sub-2", outputTokens: 9_000, durationMs: 2_000 }),
    ]);
    const summary = summarizeSessionSpeed(detail);
    expect(summary.outputTps).toBeCloseTo(40, 6); // 1200 * 1000 / 30000
    expect(summary.medianDurationMs).toBe(15_000); // median of [10000, 20000]
    expect(summary.validMainTurns).toBe(2);
    expect(summary.totalMainTurns).toBe(4);
    expect(summary.unavailableReason).toBeNull();
  });

  it("computes across all detail.turns beyond the initial 300-turn display cap", () => {
    // First 300 turns: 100 tok / 10_000 ms (10 tok/s)
    // Next 100 turns: 900 tok / 10_000 ms (90 tok/s) -> shifted to 20_000 ms to move median too
    const first300 = Array.from({ length: 300 }, (_, i) =>
      makeTurn({ index: i + 1, outputTokens: 100, durationMs: 10_000 }),
    );
    const extra350 = Array.from({ length: 350 }, (_, i) =>
      makeTurn({ index: 301 + i, outputTokens: 2_000, durationMs: 20_000 }),
    );
    const detail = makeDetail([...first300, ...extra350]);
    const summary = summarizeSessionSpeed(detail);
    // Total output = 300*100 + 350*2000 = 730_000
    // Total duration = 300*10_000 + 350*20_000 = 10_000_000 ms
    // Weighted TPS = 73.0 tok/s; median of 650 items (300x 10s, 350x 20s) = 20_000 ms
    expect(summary.outputTps).toBeCloseTo(73, 6);
    expect(summary.medianDurationMs).toBe(20_000);
    expect(summary.validMainTurns).toBe(650);
    expect(summary.totalMainTurns).toBe(650);
  });

  it("returns explicit unavailable reasons for truncated, legacy, estimated, subagent-only, and incomplete sessions", () => {
    const truncated = summarizeSessionSpeed(makeDetail([makeTurn()], true));
    expect(truncated).toEqual({
      outputTps: null,
      medianDurationMs: null,
      validMainTurns: 0,
      totalMainTurns: 1,
      truncated: true,
      unavailableReason: "truncated",
    });

    const legacy = summarizeSessionSpeed(makeDetail([
      makeTurn({ index: 1, durationComplete: undefined, durationMs: 12_000 }),
      makeTurn({ index: 2, durationComplete: undefined, durationMs: 8_000 }),
    ]));
    expect(legacy.outputTps).toBeNull();
    expect(legacy.medianDurationMs).toBeNull();
    expect(legacy.validMainTurns).toBe(0);
    expect(legacy.totalMainTurns).toBe(2);
    expect(legacy.unavailableReason).toBe("missing_marker");

    const estimated = summarizeSessionSpeed(makeDetail([
      makeTurn({ index: 1, precision: "estimated", durationComplete: true, durationMs: 8_000 }),
    ]));
    expect(estimated.outputTps).toBeNull();
    expect(estimated.unavailableReason).toBe("unmeasured");

    const subagentOnly = summarizeSessionSpeed(makeDetail([
      makeTurn({ index: 1, isSubagent: true, subagentSessionId: "sub-1", durationComplete: true, durationMs: 8_000 }),
    ]));
    expect(subagentOnly.outputTps).toBeNull();
    expect(subagentOnly.validMainTurns).toBe(0);
    expect(subagentOnly.totalMainTurns).toBe(0);
    expect(subagentOnly.unavailableReason).toBe("no_main_turns");

    const incomplete = summarizeSessionSpeed(makeDetail([
      makeTurn({ index: 1, durationComplete: false, durationMs: 8_000 }),
      makeTurn({ index: 2, durationComplete: true, durationMs: undefined }),
    ]));
    expect(incomplete.outputTps).toBeNull();
    expect(incomplete.unavailableReason).toBe("incomplete_duration");
  });
});
