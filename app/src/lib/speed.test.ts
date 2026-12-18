import { describe, expect, it } from "vitest";
import {
  isValidSpeedTurn,
  median,
  summarizeSessionSpeed,
  turnAvgTtftMs,
  turnOutputTps,
  turnToolMs,
} from "./speed";
import type { SessionDetail, SessionSummary, SessionTurn } from "./types";

function makeTurn(overrides: Partial<SessionTurn> = {}): SessionTurn {
  const inputTokens = overrides.inputTokens ?? 500;
  const outputTokens = overrides.outputTokens ?? 600;
  const cacheReadTokens = overrides.cacheReadTokens ?? 2_000;
  const cacheWriteTokens = overrides.cacheWriteTokens ?? 100;
  const reasoningTokens = overrides.reasoningTokens ?? 0;
  const totalTokens = overrides.totalTokens ?? inputTokens + outputTokens + cacheReadTokens + cacheWriteTokens + reasoningTokens;
  const decodeTokens = "decodeTokens" in overrides ? overrides.decodeTokens : outputTokens;
  const decodeMs = "decodeMs" in overrides ? overrides.decodeMs : 10_000;
  const ttftMs = "ttftMs" in overrides ? overrides.ttftMs : 1_000;
  const ttftSteps = "ttftSteps" in overrides ? overrides.ttftSteps : 1;
  const durationMs = "durationMs" in overrides ? overrides.durationMs : 11_000;
  const durationComplete = "durationComplete" in overrides ? overrides.durationComplete : true;
  return {
    index: 1,
    startedAt: "2026-12-10T10:00:00Z",
    endedAt: "2026-12-10T10:01:00Z",
    durationMs,
    durationComplete,
    decodeMs,
    decodeTokens,
    ttftMs,
    ttftSteps,
    models: ["deepseek-v3.2"],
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

function makeDetail(
  turns: SessionTurn[],
  truncated = false,
  sessionOverrides: Partial<SessionSummary> = {},
): SessionDetail {
  return {
    session: {
      sessionKey: "sess-key-1",
      sessionId: "sess-1",
      title: "Speed test session",
      deviceId: "dev-1",
      deviceName: "MacBook Pro",
      client: "dsh",
      models: ["deepseek-v3.2"],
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
      ...sessionOverrides,
    },
    turns,
    subagents: [],
    truncated,
    generatedAt: "2026-12-10T10:31:00Z",
  };
}

describe("turnOutputTps, isValidSpeedTurn, turnAvgTtftMs, and turnToolMs", () => {
  it("computes decode TPS strictly from paired decodeTokens / decodeMs without adding or subtracting reasoningTokens", () => {
    const turn = makeTurn({
      inputTokens: 5_000,
      outputTokens: 400,
      reasoningTokens: 300,
      decodeTokens: 700, // Provider-counted output already including reasoning
      decodeMs: 7_000,
      durationMs: 12_000, // Cumulative step model time (must NOT be used as decodeMs)
      ttftMs: 5_000,
      ttftSteps: 2,
      toolMs: 4_000, // Tool time must NOT enter decode TPS
      durationComplete: true,
      precision: "measured",
    });
    expect(isValidSpeedTurn(turn)).toBe(true);
    expect(turnOutputTps(turn)).toBeCloseTo(100, 6);
    expect(turnAvgTtftMs(turn)).toBeCloseTo(2_500, 6);
    expect(turnToolMs(turn)).toBe(4_000);
  });

  it("allows measured zero decodeTokens as 0 tok/s when decodeMs is positive", () => {
    const turn = makeTurn({ outputTokens: 0, decodeTokens: 0, decodeMs: 4_000, precision: "measured" });
    expect(isValidSpeedTurn(turn)).toBe(true);
    expect(turnOutputTps(turn)).toBe(0);
  });

  it("never falls back to durationMs or whole-turn outputTokens when decode fields are missing", () => {
    const durationOnly = makeTurn({
      outputTokens: 600,
      durationMs: 10_000,
      durationComplete: true,
      decodeMs: undefined,
      decodeTokens: undefined,
    });
    const decodeMsOnly = makeTurn({
      outputTokens: 600,
      decodeMs: 4_000,
      decodeTokens: undefined,
    });
    const decodeTokensOnly = makeTurn({
      outputTokens: 600,
      durationMs: 4_000,
      decodeMs: undefined,
      decodeTokens: 600,
    });
    expect(turnOutputTps(durationOnly)).toBeNull();
    expect(turnOutputTps(decodeMsOnly)).toBeNull();
    expect(turnOutputTps(decodeTokensOnly)).toBeNull();
  });

  it("keeps valid paired decode samples independent of durationComplete when other steps in the turn are untimed", () => {
    const partialTurn = makeTurn({
      outputTokens: 1_500, // Whole turn includes an untimed step
      decodeTokens: 400, // Only the timed step
      decodeMs: 5_000, // Only the timed step
      durationMs: 6_200,
      durationComplete: false,
      precision: "measured",
    });
    expect(isValidSpeedTurn(partialTurn)).toBe(true);
    expect(turnOutputTps(partialTurn)).toBeCloseTo(80, 6);
  });

  it("computes per-row decode TPS for subagent turns independently", () => {
    const subTurn = makeTurn({
      isSubagent: true,
      subagentSessionId: "sub-1",
      decodeTokens: 900,
      decodeMs: 15_000,
      precision: "measured",
    });
    expect(turnOutputTps(subTurn)).toBeCloseTo(60, 6);
  });

  it("rejects non-measured precisions even if decode fields are present", () => {
    for (const precision of ["estimated", "mixed", "unknown"] as const) {
      const turn = makeTurn({ precision, decodeMs: 5_000, decodeTokens: 500 });
      expect(isValidSpeedTurn(turn)).toBe(false);
      expect(turnOutputTps(turn)).toBeNull();
    }
  });

  it("rejects invalid decodeMs, decodeTokens, ttft, and toolMs values", () => {
    for (const decodeMs of [undefined, 0, -1, -5_000, Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]) {
      expect(turnOutputTps(makeTurn({ decodeMs }))).toBeNull();
    }
    for (const decodeTokens of [undefined, -1, Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]) {
      expect(turnOutputTps(makeTurn({ decodeTokens }))).toBeNull();
    }
    expect(turnAvgTtftMs(makeTurn({ ttftMs: 500, ttftSteps: 0 }))).toBeNull();
    expect(turnAvgTtftMs(makeTurn({ ttftMs: 500, ttftSteps: 1.5 }))).toBeNull();
    expect(turnAvgTtftMs(makeTurn({ ttftMs: -1, ttftSteps: 1 }))).toBeNull();
    expect(turnAvgTtftMs(makeTurn({ ttftMs: 0, ttftSteps: 1 }))).toBe(0);
    expect(turnToolMs(makeTurn({ toolMs: undefined }))).toBeNull();
    expect(turnToolMs(makeTurn({ toolMs: -10 }))).toBeNull();
    expect(turnToolMs(makeTurn({ toolMs: 0 }))).toBe(0);
  });

  it("returns null for TPS, TTFT, and toolMs when session detail is truncated", () => {
    const turn = makeTurn({ decodeTokens: 500, decodeMs: 5_000, ttftMs: 800, ttftSteps: 1, toolMs: 2_000 });
    expect(isValidSpeedTurn(turn, true)).toBe(false);
    expect(turnOutputTps(turn, true)).toBeNull();
    expect(turnAvgTtftMs(turn, true)).toBeNull();
    expect(turnToolMs(turn, true)).toBeNull();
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
  it("computes decode-weighted TPS, step-weighted avg TTFT, and separated model/tool durations", () => {
    // Turn 1: 100 tok / 1s = 100 tok/s, TTFT 1200ms over 2 steps, model 2200ms, tool 3000ms
    // Turn 2: 100 tok / 9s = 11.11 tok/s, TTFT 1800ms over 1 step, model 10800ms, tool 1500ms
    // Weighted TPS = (100+100)*1000 / (1000+9000) = 20 tok/s (not arithmetic mean 55.56)
    // Avg TTFT = (1200+1800) / (2+1) = 1000 ms (not arithmetic mean of 600 and 1800 = 1200)
    const detail = makeDetail([
      makeTurn({ index: 1, outputTokens: 100, reasoningTokens: 5_000, decodeTokens: 100, decodeMs: 1_000, ttftMs: 1_200, ttftSteps: 2, durationMs: 2_200, toolMs: 3_000 }),
      makeTurn({ index: 2, outputTokens: 100, reasoningTokens: 5_000, decodeTokens: 100, decodeMs: 9_000, ttftMs: 1_800, ttftSteps: 1, durationMs: 10_800, toolMs: 1_500 }),
    ]);
    const summary = summarizeSessionSpeed(detail);
    expect(summary.outputTps).toBeCloseTo(20, 6);
    expect(summary.avgTtftMs).toBeCloseTo(1_000, 6);
    expect(summary.ttftSteps).toBe(3);
    expect(summary.modelDurationMs).toBe(13_000);
    expect(summary.partialModelDurationMs).toBeNull();
    expect(summary.toolDurationMs).toBe(4_500);
    expect(summary.validMainTurns).toBe(2);
    expect(summary.totalMainTurns).toBe(2);
    expect(summary.unavailableReason).toBeNull();
  });

  it("includes measured zero-output valid turns in countable count and weighted denominator", () => {
    const detail = makeDetail([
      makeTurn({ index: 1, decodeTokens: 0, decodeMs: 5_000, ttftMs: undefined, ttftSteps: undefined, toolMs: undefined }),
      makeTurn({ index: 2, decodeTokens: 500, decodeMs: 5_000, ttftMs: undefined, ttftSteps: undefined, toolMs: undefined }),
      makeTurn({ index: 3, decodeTokens: 0, decodeMs: 15_000, ttftMs: undefined, ttftSteps: undefined, toolMs: undefined }),
    ]);
    const summary = summarizeSessionSpeed(detail);
    // Weighted = 500 * 1000 / 25_000 = 20 tok/s
    expect(summary.outputTps).toBeCloseTo(20, 6);
    expect(summary.avgTtftMs).toBeNull();
    expect(summary.toolDurationMs).toBeNull();
    expect(summary.validMainTurns).toBe(3);
    expect(summary.totalMainTurns).toBe(3);

    const allZero = makeDetail([
      makeTurn({ index: 1, decodeTokens: 0, decodeMs: 3_000 }),
      makeTurn({ index: 2, decodeTokens: 0, decodeMs: 7_000 }),
    ]);
    expect(summarizeSessionSpeed(allZero).outputTps).toBe(0);
    expect(summarizeSessionSpeed(allZero).validMainTurns).toBe(2);
    expect(summarizeSessionSpeed(allZero).unavailableReason).toBeNull();
  });

  it("excludes subagents from TPS, TTFT, model duration, tool duration, and turn counts, and separates partial model time", () => {
    const detail = makeDetail([
      makeTurn({ index: 1, decodeTokens: 400, decodeMs: 10_000, ttftMs: 900, ttftSteps: 1, durationMs: 10_900, durationComplete: true, toolMs: 2_000 }),
      // Partial model duration turn with its own valid paired decode sample
      makeTurn({ index: 2, outputTokens: 1_600, decodeTokens: 800, decodeMs: 20_000, ttftMs: 1_500, ttftSteps: 2, durationMs: 21_500, durationComplete: false, toolMs: 1_000 }),
      // Invalid main turns (no decode fields, and estimated)
      makeTurn({ index: 3, decodeTokens: undefined, decodeMs: undefined, ttftMs: undefined, ttftSteps: undefined, durationMs: 5_000, durationComplete: true }),
      makeTurn({ index: 4, decodeTokens: 1_000, decodeMs: 1_000, precision: "estimated", ttftMs: undefined, ttftSteps: undefined, durationMs: 2_000, durationComplete: true }),
      // Subagent turns (excluded from all main summary aggregates)
      makeTurn({ index: 5, isSubagent: true, subagentSessionId: "sub-1", decodeTokens: 9_000, decodeMs: 1_000, ttftMs: 9_000, ttftSteps: 1, durationMs: 10_000, toolMs: 50_000 }),
      makeTurn({ index: 6, isSubagent: true, subagentSessionId: "sub-2", decodeTokens: 9_000, decodeMs: 2_000, ttftMs: 8_000, ttftSteps: 1, durationMs: 10_000, toolMs: 50_000 }),
    ]);
    const summary = summarizeSessionSpeed(detail);
    expect(summary.outputTps).toBeCloseTo(40, 6); // (400+800)*1000 / (10000+20000)
    expect(summary.avgTtftMs).toBeCloseTo(800, 6); // (900+1500) / (1+2)
    expect(summary.ttftSteps).toBe(3);
    expect(summary.modelDurationMs).toBeNull(); // Turn 2 had durationComplete: false -> must not impersonate complete!
    expect(summary.partialModelDurationMs).toBe(39_400); // 10900 + 21500 + 5000 + 2000
    expect(summary.toolDurationMs).toBe(3_000); // 2000 + 1000, excluding subagent 100000
    expect(summary.validMainTurns).toBe(2);
    expect(summary.totalMainTurns).toBe(4);
    expect(summary.unavailableReason).toBeNull();
  });

  it("computes across all detail.turns beyond the initial 300-turn display cap", () => {
    const first300 = Array.from({ length: 300 }, (_, i) =>
      makeTurn({ index: i + 1, decodeTokens: 100, decodeMs: 10_000, ttftMs: 500, ttftSteps: 1, durationMs: 10_500, toolMs: 1_000 }),
    );
    const extra350 = Array.from({ length: 350 }, (_, i) =>
      makeTurn({ index: 301 + i, decodeTokens: 2_000, decodeMs: 20_000, ttftMs: 1_500, ttftSteps: 2, durationMs: 21_500, toolMs: 2_000 }),
    );
    const detail = makeDetail([...first300, ...extra350]);
    const summary = summarizeSessionSpeed(detail);
    // Total decodeTokens = 300*100 + 350*2000 = 730_000; decodeMs = 300*10_000 + 350*20_000 = 10_000_000 -> 73 tok/s
    // Avg TTFT = (300*500 + 350*1500) / (300*1 + 350*2) = 675_000 / 1_000 = 675 ms
    expect(summary.outputTps).toBeCloseTo(73, 6);
    expect(summary.avgTtftMs).toBeCloseTo(675, 6);
    expect(summary.ttftSteps).toBe(1_000);
    expect(summary.modelDurationMs).toBe(300 * 10_500 + 350 * 21_500);
    expect(summary.toolDurationMs).toBe(300 * 1_000 + 350 * 2_000);
    expect(summary.validMainTurns).toBe(650);
    expect(summary.totalMainTurns).toBe(650);
  });

  it("returns explicit unavailable reasons for truncated, legacy, unsupported sources, missing TTFT, estimated, and subagent-only sessions", () => {
    const truncated = summarizeSessionSpeed(makeDetail([makeTurn()], true));
    expect(truncated).toEqual({
      outputTps: null,
      avgTtftMs: null,
      ttftSteps: 0,
      modelDurationMs: null,
      partialModelDurationMs: null,
      toolDurationMs: null,
      validMainTurns: 0,
      totalMainTurns: 1,
      truncated: true,
      unavailableReason: "truncated",
    });

    // Pre-v0.5.54 legacy server (no durationComplete, no decode fields)
    const preLegacy = summarizeSessionSpeed(makeDetail([
      makeTurn({ index: 1, durationComplete: undefined, durationMs: 12_000, decodeMs: undefined, decodeTokens: undefined, ttftMs: undefined, ttftSteps: undefined }),
    ]));
    expect(preLegacy.outputTps).toBeNull();
    expect(preLegacy.avgTtftMs).toBeNull();
    expect(preLegacy.modelDurationMs).toBeNull();
    expect(preLegacy.partialModelDurationMs).toBeNull();
    expect(preLegacy.toolDurationMs).toBeNull();
    expect(preLegacy.unavailableReason).toBe("legacy_server");

    // v0.5.56 legacy server serving DSH with old outputTps and no decode fields
    const v56Legacy = summarizeSessionSpeed(makeDetail([
      makeTurn({ index: 1, durationComplete: true, durationMs: 10_000, decodeMs: undefined, decodeTokens: undefined, ttftMs: undefined, ttftSteps: undefined }),
    ], false, { client: "dsh", outputTps: 60, decodeTps: undefined }));
    expect(v56Legacy.outputTps).toBeNull();
    expect(v56Legacy.modelDurationMs).toBeNull();
    expect(v56Legacy.unavailableReason).toBe("legacy_server");

    // Unsupported sources (Claude Code, Codex)
    for (const client of ["claude", "codex"]) {
      const unsupported = summarizeSessionSpeed(makeDetail([
        makeTurn({ index: 1, durationComplete: true, durationMs: 8_000, decodeMs: undefined, decodeTokens: undefined, ttftMs: undefined, ttftSteps: undefined }),
      ], false, { client }));
      expect(unsupported.outputTps).toBeNull();
      expect(unsupported.avgTtftMs).toBeNull();
      expect(unsupported.toolDurationMs).toBeNull();
      expect(unsupported.modelDurationMs).toBe(8_000);
      expect(unsupported.unavailableReason).toBe("unsupported_source");
    }

    // DSH missing reliable first-token / decode timing (still preserves model & tool time)
    const noTtft = summarizeSessionSpeed(makeDetail([
      makeTurn({ index: 1, durationComplete: true, durationMs: 9_000, toolMs: 3_500, decodeMs: undefined, decodeTokens: undefined, ttftMs: undefined, ttftSteps: undefined }),
    ], false, { client: "dsh" }));
    expect(noTtft.outputTps).toBeNull();
    expect(noTtft.avgTtftMs).toBeNull();
    expect(noTtft.modelDurationMs).toBe(9_000);
    expect(noTtft.toolDurationMs).toBe(3_500);
    expect(noTtft.unavailableReason).toBe("missing_decode_timing");

    // Estimated precision (Qoder)
    const estimated = summarizeSessionSpeed(makeDetail([
      makeTurn({ index: 1, precision: "estimated", decodeMs: undefined, decodeTokens: undefined, ttftMs: undefined, ttftSteps: undefined }),
    ], false, { client: "qoder-intl" }));
    expect(estimated.outputTps).toBeNull();
    expect(estimated.unavailableReason).toBe("unmeasured");

    // Subagent-only session
    const subagentOnly = summarizeSessionSpeed(makeDetail([
      makeTurn({ index: 1, isSubagent: true, subagentSessionId: "sub-1" }),
    ]));
    expect(subagentOnly.outputTps).toBeNull();
    expect(subagentOnly.validMainTurns).toBe(0);
    expect(subagentOnly.totalMainTurns).toBe(0);
    expect(subagentOnly.unavailableReason).toBe("no_main_turns");
  });
});
