import { petCardText } from "../i18n/zh-CN/petCard";
import type { PetPublicLiveTask, PetSnapshot } from "../lib/types";

export function demoCardSnapshot(search: string): PetSnapshot {
  const p = new URLSearchParams(search);
  const armed = p.get("armed") !== "0";
  const highRisk = p.get("highRisk") === "1";
  const tasks: PetPublicLiveTask[] = p.get("empty") === "1" ? [] : [
    {
      id: "t_1",
      channel: "hook",
      tool: "claude",
      toolLabel: "Claude Code",
      title: "TokenLens-dev",
      project: "TokenLens-dev",
      subagents: 0,
      phase: "waitingApproval",
      elapsedSecs: 24,
      approval: {
        requestId: "req-demo-1",
        actionLabel: highRisk ? petCardText().highRiskNote : "Edit · pet.rs",
        canInlineAllow: !highRisk,
        canInlineDeny: !highRisk,
        highRisk,
        armed: !highRisk && armed,
      },
    },
    {
      id: "t_2",
      channel: "t3",
      tool: "antigravity",
      toolLabel: "Antigravity",
      title: "T111 live pet sync",
      project: "TokenLens-dev",
      subagents: 2,
      phase: "running",
      elapsedSecs: 95,
      approval: null,
    },
    {
      id: "t_3",
      channel: "t3",
      tool: "qoder",
      toolLabel: "Qoder",
      title: "Test failure triage",
      project: "TokenLens-dev",
      subagents: 0,
      phase: "error",
      elapsedSecs: 14,
      approval: null,
    },
  ];
  return {
    character: "clawd",
    size: "medium",
    clickThrough: false,
    bubbles: true,
    hoverCard: true,
    state: tasks.length > 0 ? "attention" : "idle",
    livePose: tasks.length > 0 ? "waiting" : null,
    liveTasks: tasks,
    liveCounts: {
      waiting: tasks.filter((x) => x.phase === "waitingApproval" || x.phase === "waitingInput").length,
      error: tasks.filter((x) => x.phase === "error").length,
      running: tasks.filter((x) => x.phase === "running").length,
      total: tasks.length,
    },
    oneShot: null,
    badges: { quotaWarn: false, offline: false, paused: false },
    today: { totalTokens: 1_230_000, scope: "local" },
    quota: { tool: "codex", label: "5h", usedPercent: 83, resetsAt: null },
    growth: { xp: 3590, level: 3, stage: "Partner", levelStartXp: 1600, nextLevelXp: 4800, activeDays: 15, currentStreak: 6, longestStreak: 9, todayXp: 325 },
    generatedAt: new Date().toISOString(),
  };
}
