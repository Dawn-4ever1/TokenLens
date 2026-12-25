import { interactionsText } from "../i18n/zh-CN/interactions";
import type { PetOneShot, PetSnapshot } from "../lib/types";

export const DRAG_THRESHOLD_PX = 4;
export const HOVER_DELAY_MS = 300;
export const TAP_REACTION_COUNT = 3;
export function nextTapIndex(index: number, customClipCount = 0): number {
  // The three bubble messages continue rotating independently of the art sequence.
  return (index + 1) % (TAP_REACTION_COUNT * (customClipCount || 1));
}
export const BUBBLE_DURATION_MS = 3200;

/** Lightweight K/M/B/T formatter matching dashboard `format.compact` without pulling format.ts into the pet bundle. */
export function compactTokens(value: number): string {
  if (!Number.isFinite(value)) return "—";
  const abs = Math.abs(value);
  if (abs < 1e4) return Math.round(value).toLocaleString("en-US");
  const units: [number, string][] = [[1e3, "K"], [1e6, "M"], [1e9, "B"], [1e12, "T"]];
  let idx = abs >= 1e12 ? 3 : abs >= 1e9 ? 2 : abs >= 1e6 ? 1 : 0;
  for (;;) {
    const [div, suffix] = units[idx]!;
    const scaled = abs / div;
    const text = scaled.toFixed(scaled >= 100 ? 0 : scaled >= 10 ? 1 : 2);
    if (Number(text) >= 1000 && idx < units.length - 1) {
      idx += 1;
      continue;
    }
    const trimmed = text.includes(".") ? text.replace(/0+$/, "").replace(/\.$/, "") : text;
    return `${value < 0 ? "-" : ""}${trimmed}${suffix}`;
  }
}

const TOOL_SHORT_NAMES: Record<string, string> = {
  claude: "Claude",
  codex: "Codex",
  "devin-desktop": "Devin",
  windsurf: "Windsurf",
  jetbrains: "JetBrains AI",
};

function shortToolName(tool: string): string {
  return TOOL_SHORT_NAMES[tool.toLowerCase()] ?? tool;
}

/**
 * Formats one of the three rotating tap sentences (Plan §5).
 * Always clarifies today's total includes cache reads (docs/03 wording rule).
 */
export function tapSentence(snapshot: PetSnapshot, index: number): string {
  const slot = ((index % TAP_REACTION_COUNT) + TAP_REACTION_COUNT) % TAP_REACTION_COUNT;
  if (slot === 0) {
    const total = snapshot.today.totalTokens;
    if (total === null || total <= 0) return interactionsText().waiting;
    return interactionsText().today({ tokens: compactTokens(total) });
  }
  if (slot === 1) {
    const { level, currentStreak, stage } = snapshot.growth;
    if (currentStreak > 0) return interactionsText().streak({ level, currentStreak });
    return `Lv.${level} ${stage}`;
  }
  const quota = snapshot.quota;
  if (quota) {
    const used = quota.usedPercent >= 100 ? interactionsText().exhausted : interactionsText().used({ percent: Math.round(quota.usedPercent) });
    return `${shortToolName(quota.tool)} ${quota.label} ${used}`;
  }
  return interactionsText().activeDays({ activeDays: snapshot.growth.activeDays });
}

export function oneShotSentence(oneShot: PetOneShot, snapshot: PetSnapshot): string {
  switch (oneShot) {
    case "levelUp":
      return interactionsText().levelUp({ level: snapshot.growth.level, stage: snapshot.growth.stage });
    case "firstToday":
      return interactionsText().morning;
    case "record":
      return interactionsText().record;
  }
}

export function hoverCardLines(snapshot: PetSnapshot): [string, string] {
  const total = snapshot.today.totalTokens;
  const todayText = total === null ? "—" : compactTokens(total);
  const line1 = interactionsText().todayStreak({ todayText, currentStreak: snapshot.growth.currentStreak });
  const quota = snapshot.quota;
  const line2 = quota
    ? `Lv.${snapshot.growth.level} · ${shortToolName(quota.tool)} ${quota.usedPercent >= 100 ? interactionsText().exhausted : `${Math.round(quota.usedPercent)}%`}`
    : `Lv.${snapshot.growth.level} · ${snapshot.growth.stage}`;
  return [line1, line2];
}

export interface PointerState {
  down: boolean;
  startX: number;
  startY: number;
  dragging: boolean;
  dragDirection: "left" | "right" | null;
}

export function createPointerState(): PointerState {
  return { down: false, startX: 0, startY: 0, dragging: false, dragDirection: null };
}

export interface PointerMoveDecision {
  startedDrag: boolean;
  direction: "left" | "right" | null;
}

/**
 * Pure tap-vs-drag detector: moving more than `DRAG_THRESHOLD_PX` (4 px) while
 * pressed turns the gesture into a drag and determines left/right facing.
 */
export function evaluatePointerMove(
  state: PointerState,
  x: number,
  y: number,
  thresholdPx = DRAG_THRESHOLD_PX,
): PointerMoveDecision {
  if (!state.down) return { startedDrag: false, direction: null };
  const dx = x - state.startX;
  const dy = y - state.startY;
  const direction: "left" | "right" = dx < 0 ? "left" : "right";
  if (state.dragging) {
    if (Math.abs(dx) >= 1) state.dragDirection = direction;
    return { startedDrag: false, direction: state.dragDirection ?? direction };
  }
  if (Math.hypot(dx, dy) > thresholdPx) {
    state.dragging = true;
    state.dragDirection = direction;
    return { startedDrag: true, direction };
  }
  return { startedDrag: false, direction: null };
}

/** Returns true if pointerup should be treated as a tap (not a drag). */
export function finishPointerGesture(state: PointerState): { wasTap: boolean; wasDrag: boolean } {
  const wasDrag = state.dragging;
  const wasTap = state.down && !state.dragging;
  state.down = false;
  state.dragging = false;
  state.dragDirection = null;
  return { wasTap, wasDrag };
}
