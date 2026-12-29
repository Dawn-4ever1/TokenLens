import { afterEach, describe, expect, it, vi } from "vitest";
import type { PetPublicLiveTask, PetSnapshot } from "../lib/types";

const baseTask = (id: string, overrides: Partial<PetPublicLiveTask> = {}): PetPublicLiveTask => ({
  id,
  channel: "hook",
  tool: "codex",
  toolLabel: "Codex",
  title: "Review",
  project: "TokenLens",
  subagents: 0,
  phase: "waitingApproval",
  elapsedSecs: 10,
  approval: {
    requestId: `req-${id}`,
    actionLabel: `Edit · ${id}.rs`,
    canInlineAllow: true,
    canInlineDeny: true,
    highRisk: false,
    armed: true,
  },
  ...overrides,
});

const makeSnapshot = (
  liveTasks: PetPublicLiveTask[],
  total = liveTasks.length,
): PetSnapshot => ({
  character: "clawd",
  size: "medium",
  clickThrough: false,
  bubbles: true,
  hoverCard: true,
  state: "attention",
  livePose: "waiting",
  liveCounts: {
    waiting: liveTasks.filter((t) => t.phase === "waitingApproval" || t.phase === "waitingInput").length,
    error: liveTasks.filter((t) => t.phase === "error").length,
    running: liveTasks.filter((t) => t.phase === "running").length,
    total,
  },
  liveTasks,
  oneShot: null,
  badges: { quotaWarn: false, offline: false, paused: false },
  today: { totalTokens: 123_000, scope: "local" },
  quota: null,
  growth: {
    xp: 1000,
    level: 2,
    stage: "Apprentice",
    levelStartXp: 400,
    nextLevelXp: 1600,
    activeDays: 3,
    currentStreak: 3,
    longestStreak: 3,
    todayXp: 100,
  },
  generatedAt: new Date().toISOString(),
});

async function mountCard() {
  vi.useFakeTimers();
  vi.resetModules();
  document.body.innerHTML = `<div id="pet-card-root"></div>`;
  await import("./card");
  await vi.waitFor(() => {
    expect(window.__petCardApplySnapshot).toBeTypeOf("function");
    // Wait for the non-Tauri previewCardSnapshot bootstrap to settle before pushing test fixtures.
    expect(document.querySelector(".pet-task")).not.toBeNull();
  });
  return {
    apply: (snap: PetSnapshot) => window.__petCardApplySnapshot!(snap),
    allowBtn: (taskId: string) =>
      document.querySelector<HTMLButtonElement>(`[data-task-id="${taskId}"] button[data-action="allow"]`),
  };
}

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  delete window.__petCardApplySnapshot;
  delete window.__petCardCalls;
  document.body.innerHTML = "";
});

describe("pet-card layout shift re-arms Allow without breaking ticks", () => {
  it("re-arms on sibling row count, height class, overflow, and window geometry shifts, but not elapsed ticks", async () => {
    const { apply, allowBtn } = await mountCard();
    const a = baseTask("a");
    const run = baseTask("run", { phase: "running", approval: null });

    apply(makeSnapshot([a, run], 2));
    expect(allowBtn("a")?.disabled).toBe(true);
    await vi.advanceTimersByTimeAsync(410);
    expect(allowBtn("a")?.disabled).toBe(false);

    // Pure elapsedSecs tick must keep Allow armed.
    apply(makeSnapshot([{ ...a, elapsedSecs: 35 }, { ...run, elapsedSecs: 40 }], 2));
    expect(allowBtn("a")?.disabled).toBe(false);

    // 1. Removing sibling Running row shifts card height -> must re-arm for 400ms.
    apply(makeSnapshot([a], 1));
    expect(allowBtn("a")?.disabled).toBe(true);
    await vi.advanceTimersByTimeAsync(390);
    expect(allowBtn("a")?.disabled).toBe(true);
    await vi.advanceTimersByTimeAsync(20);
    expect(allowBtn("a")?.disabled).toBe(false);

    // 2. Overflow line toggle (+1 background task) -> must re-arm.
    const four = [a, run, baseTask("r2", { phase: "running", approval: null }), baseTask("r3", { phase: "running", approval: null })];
    apply(makeSnapshot(four, 4));
    await vi.advanceTimersByTimeAsync(410);
    expect(allowBtn("a")?.disabled).toBe(false);
    apply(makeSnapshot(four, 5));
    expect(allowBtn("a")?.disabled).toBe(true);
    await vi.advanceTimersByTimeAsync(410);
    expect(allowBtn("a")?.disabled).toBe(false);

    // 3. Compact WaitingInput above approval switches to tall high-risk WaitingApproval -> must re-arm.
    const topCompact = baseTask("top", { phase: "waitingInput", approval: null });
    const topTall = baseTask("top", {
      phase: "waitingApproval",
      approval: {
        requestId: "req-top",
        actionLabel: "High risk",
        canInlineAllow: false,
        canInlineDeny: false,
        highRisk: true,
        armed: false,
      },
    });
    apply(makeSnapshot([topCompact, a], 2));
    await vi.advanceTimersByTimeAsync(410);
    expect(allowBtn("a")?.disabled).toBe(false);
    apply(makeSnapshot([topTall, a], 2));
    expect(allowBtn("a")?.disabled).toBe(true);
    await vi.advanceTimersByTimeAsync(410);
    expect(allowBtn("a")?.disabled).toBe(false);

    // 4. Window move / resize (e.g., flipped above/below pet or shifted screen rect) -> must re-arm.
    vi.spyOn(window, "screenY", "get").mockReturnValue(240);
    window.dispatchEvent(new Event("resize"));
    expect(allowBtn("a")?.disabled).toBe(true);
    await vi.advanceTimersByTimeAsync(410);
    expect(allowBtn("a")?.disabled).toBe(false);
  });
});
