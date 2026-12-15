import type { SessionDetail, SessionTurn } from "./types";

export type SessionSpeedUnavailableReason =
  | "truncated"
  | "no_main_turns"
  | "unmeasured"
  | "missing_marker"
  | "incomplete_duration";

export interface SessionSpeedSummary {
  /** Weighted output tokens per second across valid main turns, or null if unavailable. */
  outputTps: number | null;
  /** Median logged duration (ms) across the same valid main turns, or null if unavailable. */
  medianDurationMs: number | null;
  /** Number of valid main-session turns counted in the summary. */
  validMainTurns: number;
  /** Total main-session turns present in `detail.turns`. */
  totalMainTurns: number;
  /** Whether the session detail response was truncated. */
  truncated: boolean;
  /** Explicit explanation key when no valid main-session speed summary can be computed. */
  unavailableReason: SessionSpeedUnavailableReason | null;
}

/**
 * A turn is eligible for output TPS calculation only when the detail is complete,
 * token counts are measured, every event in the turn reported a duration,
 * logged duration is a finite positive number, and output tokens are finite non-negative.
 */
export function isValidSpeedTurn(turn: SessionTurn, truncated = false): boolean {
  if (truncated) return false;
  if (turn.precision !== "measured") return false;
  if (turn.durationComplete !== true) return false;
  if (typeof turn.durationMs !== "number" || !Number.isFinite(turn.durationMs) || turn.durationMs <= 0) {
    return false;
  }
  if (typeof turn.outputTokens !== "number" || !Number.isFinite(turn.outputTokens) || turn.outputTokens < 0) {
    return false;
  }
  return true;
}

/** Per-turn output TPS (applies equally to main and subagent rows). */
export function turnOutputTps(turn: SessionTurn, truncated = false): number | null {
  if (!isValidSpeedTurn(turn, truncated)) return null;
  const tps = (turn.outputTokens * 1000) / turn.durationMs!;
  return Number.isFinite(tps) ? tps : null;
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
 * Summarizes main-session output speed across ALL `detail.turns` (never sliced to
 * the first screen). Subagent turns are excluded from the summary.
 * Weighted average uses sum(outputTokens) * 1000 / sum(durationMs) — excluding
 * reasoning, input, and cache tokens, and never averaging per-turn TPS.
 */
export function summarizeSessionSpeed(detail: Pick<SessionDetail, "turns" | "truncated">): SessionSpeedSummary {
  const mainTurns = detail.turns.filter((turn) => !turn.isSubagent);
  const totalMainTurns = mainTurns.length;

  if (detail.truncated) {
    return {
      outputTps: null,
      medianDurationMs: null,
      validMainTurns: 0,
      totalMainTurns,
      truncated: true,
      unavailableReason: "truncated",
    };
  }

  const validMain = mainTurns.filter((turn) => isValidSpeedTurn(turn, false));
  if (validMain.length === 0) {
    const unavailableReason: SessionSpeedUnavailableReason =
      totalMainTurns === 0
        ? "no_main_turns"
        : mainTurns.every((turn) => turn.precision !== "measured")
          ? "unmeasured"
          : mainTurns.every((turn) => turn.durationComplete === undefined)
            ? "missing_marker"
            : "incomplete_duration";
    return {
      outputTps: null,
      medianDurationMs: null,
      validMainTurns: 0,
      totalMainTurns,
      truncated: false,
      unavailableReason,
    };
  }

  let totalOutputTokens = 0;
  let totalDurationMs = 0;
  const durations: number[] = [];
  for (const turn of validMain) {
    totalOutputTokens += turn.outputTokens;
    totalDurationMs += turn.durationMs!;
    durations.push(turn.durationMs!);
  }
  const rawTps = totalDurationMs > 0 ? (totalOutputTokens * 1000) / totalDurationMs : Number.NaN;
  const outputTps = Number.isFinite(rawTps) ? rawTps : null;

  return {
    outputTps,
    medianDurationMs: median(durations),
    validMainTurns: validMain.length,
    totalMainTurns,
    truncated: false,
    unavailableReason: null,
  };
}
