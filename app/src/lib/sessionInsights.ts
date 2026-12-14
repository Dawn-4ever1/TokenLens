import type { SessionDetail, SessionTurn } from "./types";

function validShare(value: number | null | undefined): number | null {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 && value <= 1 ? value : null;
}

export function subagentShares(detail: SessionDetail): { tokens: number | null; cost: number | null } {
  if (detail.truncated) return { tokens: null, cost: null };

  // Session totals already include the subagents. Use each stream's aggregate
  // once, independently of the displayed per-turn rows.
  const total = detail.session.totalTokens;
  const subTokens = detail.subagents.reduce((sum, sub) => sum + sub.totalTokens, 0);
  const tokens = total > 0 && Number.isFinite(total) ? validShare(subTokens / total) : null;
  return { tokens, cost: validShare(detail.subagentCostShare) };
}

/** Rows whose cache reads and writes both changed markedly from the preceding
 * turn in their own stream. The detail API orders turns by start time. */
export function cacheShiftTurns(turns: readonly SessionTurn[], truncated: boolean): ReadonlySet<number> {
  const marked = new Set<number>();
  if (truncated) return marked;
  const previousByStream = new Map<string | null, SessionTurn>();
  for (const turn of turns) {
    if (turn.isSubagent && !turn.subagentSessionId) continue;
    const stream = turn.isSubagent ? turn.subagentSessionId! : null;
    const previous = previousByStream.get(stream);
    previousByStream.set(stream, turn);

    if (!previous || !isComparable(turn) || !isComparable(previous) || previous.models[0] !== turn.models[0]) continue;
    const readDrop = turn.cacheReadTokens <= previous.cacheReadTokens / 2
      && previous.cacheReadTokens - turn.cacheReadTokens >= 1024;
    const writeRise = turn.cacheWriteTokens >= previous.cacheWriteTokens * 2
      && turn.cacheWriteTokens - previous.cacheWriteTokens >= 1024;
    if (readDrop && writeRise) marked.add(turn.index);
  }
  return marked;
}

function isComparable(turn: SessionTurn): boolean {
  return turn.precision === "measured" && turn.models.length === 1 && Boolean(turn.models[0])
    && Number.isFinite(turn.cacheReadTokens) && turn.cacheReadTokens >= 0
    && Number.isFinite(turn.cacheWriteTokens) && turn.cacheWriteTokens >= 0;
}
