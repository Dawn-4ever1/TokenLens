import type { SessionDetail, SessionSummary, SessionTurn } from "./types";

export type SessionSpeedUnavailableReason =
  | "truncated"
  | "no_main_turns"
  | "unmeasured"
  | "legacy_server"
  | "unsupported_source"
  | "missing_decode_timing";

export interface SessionSpeedSummary {
  /** Weighted decode tokens per second across valid main turns, or null if unavailable. */
  outputTps: number | null;
  /** Weighted average time to first token (ms) = sum(ttftMs) / sum(ttftSteps) across main turns, or null if unavailable. */
  avgTtftMs: number | null;
  /** Number of main-session steps contributing to `avgTtftMs`. */
  ttftSteps: number;
  /** Complete cumulative step model duration (ms) when every main turn has `durationComplete === true` and positive `durationMs`, or null. */
  modelDurationMs: number | null;
  /** Recorded positive step model duration (ms) when main-session model timing is partial (never presented as complete), or null. */
  partialModelDurationMs: number | null;
  /** Cumulative tool execution duration (ms) across main turns reporting `toolMs`, or null if none reported. */
  toolDurationMs: number | null;
  /** Number of valid main-session turns counted in `outputTps`. */
  validMainTurns: number;
  /** Total main-session turns present in `detail.turns`. */
  totalMainTurns: number;
  /** Whether the session detail response was truncated. */
  truncated: boolean;
  /** Explicit explanation key when no valid main-session decode TPS can be computed. */
  unavailableReason: SessionSpeedUnavailableReason | null;
}

type SpeedDetailInput = Pick<SessionDetail, "turns" | "truncated"> & {
  session?: Pick<SessionSummary, "client" | "decodeTps" | "outputTps">;
};

function isPositiveFinite(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value > 0;
}

function isNonNegativeFinite(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0;
}

function isPositiveInteger(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && Number.isInteger(value) && value > 0;
}

function hasAnyDecodeTimingField(turn: SessionTurn): boolean {
  return (
    turn.decodeMs !== undefined ||
    turn.decodeTokens !== undefined ||
    turn.ttftMs !== undefined ||
    turn.ttftSteps !== undefined ||
    turn.toolMs !== undefined
  );
}

/**
 * A turn is eligible for decode TPS calculation only when the detail is complete,
 * token counts are measured, `decodeMs` is a finite positive number, and paired
 * `decodeTokens` is a finite non-negative number.
 *
 * Valid paired samples in a turn are independent of `durationComplete` and never
 * fall back to `durationMs` or whole-turn `outputTokens`.
 */
export function isValidSpeedTurn(turn: SessionTurn, truncated = false): boolean {
  if (truncated) return false;
  if (turn.precision !== "measured") return false;
  if (!isPositiveFinite(turn.decodeMs)) return false;
  if (!isNonNegativeFinite(turn.decodeTokens)) return false;
  return true;
}

/** Per-turn decode TPS (applies equally to main and subagent rows). */
export function turnOutputTps(turn: SessionTurn, truncated = false): number | null {
  if (!isValidSpeedTurn(turn, truncated)) return null;
  const tps = (turn.decodeTokens! * 1000) / turn.decodeMs!;
  return Number.isFinite(tps) ? tps : null;
}

/** Per-turn average TTFT (ms) = ttftMs / ttftSteps, or null if truncated/unavailable. */
export function turnAvgTtftMs(turn: SessionTurn, truncated = false): number | null {
  if (truncated) return null;
  if (!isNonNegativeFinite(turn.ttftMs) || !isPositiveInteger(turn.ttftSteps)) return null;
  const avg = turn.ttftMs / turn.ttftSteps;
  return Number.isFinite(avg) ? avg : null;
}

/** Per-turn tool execution duration (ms), or null if truncated/unavailable. */
export function turnToolMs(turn: SessionTurn, truncated = false): number | null {
  if (truncated) return null;
  return isNonNegativeFinite(turn.toolMs) ? turn.toolMs : null;
}

/** Exact median of a finite numeric sample. */
export function median(values: readonly number[]): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1
    ? sorted[mid]!
    : (sorted[mid - 1]! + sorted[mid]!) / 2;
}

/**
 * Summarizes main-session decode speed and timing across ALL `detail.turns`
 * (never sliced to the first screen). Subagent turns are excluded from the summary.
 *
 * - Decode TPS: sum(decodeTokens) * 1000 / sum(decodeMs) across valid measured main turns.
 * - Avg TTFT: sum(ttftMs) / sum(ttftSteps) across main turns with valid TTFT samples.
 * - Model duration: sum(durationMs) across main turns; marked complete only when every
 *   main turn has `durationComplete === true` and positive `durationMs`.
 * - Tool duration: sum(toolMs) across main turns that reported `toolMs`.
 */
export function summarizeSessionSpeed(detail: SpeedDetailInput): SessionSpeedSummary {
  const mainTurns = detail.turns.filter((turn) => !turn.isSubagent);
  const totalMainTurns = mainTurns.length;

  if (detail.truncated) {
    return {
      outputTps: null,
      avgTtftMs: null,
      ttftSteps: 0,
      modelDurationMs: null,
      partialModelDurationMs: null,
      toolDurationMs: null,
      validMainTurns: 0,
      totalMainTurns,
      truncated: true,
      unavailableReason: "truncated",
    };
  }

  let totalTtftMs = 0;
  let totalTtftSteps = 0;
  let totalToolMs = 0;
  let hasToolMs = false;
  let totalModelMs = 0;
  let hasDurationMarker = false;
  let allModelComplete = totalMainTurns > 0;

  for (const turn of mainTurns) {
    if (isNonNegativeFinite(turn.ttftMs) && isPositiveInteger(turn.ttftSteps)) {
      totalTtftMs += turn.ttftMs;
      totalTtftSteps += turn.ttftSteps;
    }
    if (isNonNegativeFinite(turn.toolMs)) {
      totalToolMs += turn.toolMs;
      hasToolMs = true;
    }
    if (typeof turn.durationComplete === "boolean") {
      hasDurationMarker = true;
    }
    if (isPositiveFinite(turn.durationMs)) {
      totalModelMs += turn.durationMs;
      if (turn.durationComplete !== true) {
        allModelComplete = false;
      }
    } else {
      allModelComplete = false;
    }
  }

  const avgTtftMs = totalTtftSteps > 0 ? totalTtftMs / totalTtftSteps : null;
  const toolDurationMs = hasToolMs ? totalToolMs : null;
  const modelDurationMs = hasDurationMarker && allModelComplete && totalModelMs > 0 ? totalModelMs : null;
  const partialModelDurationMs =
    hasDurationMarker && !allModelComplete && totalModelMs > 0 ? totalModelMs : null;

  const validMain = mainTurns.filter((turn) => isValidSpeedTurn(turn, false));
  if (validMain.length === 0) {
    const anyNewFields = detail.turns.some(hasAnyDecodeTimingField);
    const client = detail.session?.client;
    const legacyFromDshOutputTps =
      client === "dsh" &&
      detail.session?.outputTps !== undefined &&
      detail.session?.decodeTps === undefined &&
      !anyNewFields;
    const unavailableReason: SessionSpeedUnavailableReason =
      totalMainTurns === 0
        ? "no_main_turns"
        : mainTurns.every((turn) => turn.precision !== "measured")
          ? "unmeasured"
          : (!hasDurationMarker && !anyNewFields) || legacyFromDshOutputTps
            ? "legacy_server"
            : client && client !== "dsh" && !anyNewFields
              ? "unsupported_source"
              : "missing_decode_timing";
    return {
      outputTps: null,
      avgTtftMs,
      ttftSteps: totalTtftSteps,
      modelDurationMs: unavailableReason === "legacy_server" ? null : modelDurationMs,
      partialModelDurationMs: unavailableReason === "legacy_server" ? null : partialModelDurationMs,
      toolDurationMs,
      validMainTurns: 0,
      totalMainTurns,
      truncated: false,
      unavailableReason,
    };
  }

  let totalDecodeTokens = 0;
  let totalDecodeMs = 0;
  for (const turn of validMain) {
    totalDecodeTokens += turn.decodeTokens!;
    totalDecodeMs += turn.decodeMs!;
  }
  const rawTps = totalDecodeMs > 0 ? (totalDecodeTokens * 1000) / totalDecodeMs : Number.NaN;
  const outputTps = Number.isFinite(rawTps) ? rawTps : null;

  return {
    outputTps,
    avgTtftMs,
    ttftSteps: totalTtftSteps,
    modelDurationMs,
    partialModelDurationMs,
    toolDurationMs,
    validMainTurns: validMain.length,
    totalMainTurns,
    truncated: false,
    unavailableReason: null,
  };
}
