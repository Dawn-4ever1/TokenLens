import { previewSnapshotText } from "../i18n/zh-CN/previewSnapshot";
import type { PetActivity, PetLevel, PetOneShot, PetSize, PetSnapshot, PetState } from "../lib/types";

function stages(): [string, number, number | null][] {
  return [
  [previewSnapshotText().stageOne, 0, 400],
  [previewSnapshotText().stageTwo, 400, 1600],
  [previewSnapshotText().stageThree, 1600, 4800],
  [previewSnapshotText().stageFour, 4800, 12000],
  [previewSnapshotText().stageFive, 12000, null],
];
}

const STATES = ["attention", "exhausted", "paused", "celebrating", "thinking", "working", "sleeping", "idle"];
const SIZES = ["small", "medium", "large"];
const ONESHOTS = ["levelUp", "firstToday", "record"];

const flag = (p: URLSearchParams, k: string, def: boolean): boolean => {
  const v = p.get(k);
  return v === null ? def : v !== "0" && v !== "false";
};

/** Builds a synthetic PetSnapshot from URL query params for browser preview & E2E tests. */
export function snapshotFromQuery(search: string): PetSnapshot {
  const p = new URLSearchParams(search);
  const rawState = p.get("state") ?? "";
  const state = (STATES.includes(rawState) ? rawState : "idle") as PetState;
  const rawSize = p.get("size") ?? "";
  const size = (SIZES.includes(rawSize) ? rawSize : "medium") as PetSize;
  const lvNum = Number(p.get("level") ?? 3);
  const level = (lvNum >= 1 && lvNum <= 5 && Number.isInteger(lvNum) ? lvNum : 3) as PetLevel;
  const [, levelStartXp, nextLevelXp] = stages()[level - 1]!;
  const xp = nextLevelXp === null ? 13800 : Math.round((levelStartXp + nextLevelXp) * 0.45);
  const rawShot = p.get("oneShot") ?? "";
  const oneShot = (ONESHOTS.includes(rawShot) ? rawShot : null) as PetOneShot | null;
  const todayRaw = p.get("today");
  const todayNum = todayRaw === "null" ? null : todayRaw !== null && Number.isFinite(+todayRaw) ? +todayRaw : 18_420_000;
  const streak = Math.max(0, +(p.get("streak") ?? 6) || 0);
  const qRaw = p.get("quotaUsed");
  const qUsed = qRaw === "none" ? null : qRaw !== null && Number.isFinite(+qRaw) ? +qRaw : state === "exhausted" ? 100 : flag(p, "quotaWarn", false) ? 86 : 34;

  return {
    character: p.get("character") || "clawd",
    size,
    growthDecorations: flag(p, "growthDecorations", true),
    clickThrough: flag(p, "clickThrough", false),
    bubbles: flag(p, "bubbles", true),
    hoverCard: flag(p, "hoverCard", true),
    state,
    activity: (["work","focus","stretch","look","sit","drink","eat","play","lie","sleep","yawn"].includes(p.get("activity") ?? "") ? p.get("activity") : null) as PetActivity | null,
    oneShot,
    badges: {
      quotaWarn: flag(p, "quotaWarn", qUsed !== null && qUsed >= 80),
      offline: flag(p, "offline", false),
      paused: flag(p, "paused", state === "paused"),
    },
    today: {
      totalTokens: state === "sleeping" && todayRaw === null ? 0 : todayNum,
      scope: p.get("scope") === "local" ? "local" : "account",
    },
    quota: qUsed === null ? null : { tool: "claude", get label() { return previewSnapshotText().fiveHours; }, usedPercent: qUsed, resetsAt: new Date(Date.now() + 72e5).toISOString() },
    growth: {
      xp,
      level,
      get stage() { return stages()[level - 1]![0]; },
      levelStartXp,
      nextLevelXp,
      activeDays: Math.max(streak, level * 5),
      currentStreak: streak,
      longestStreak: Math.max(streak, 9),
      todayXp: state === "sleeping" && todayRaw === null ? 0 : 100
        + Math.min(50, Math.max(0, streak - 1) * 10)
        + (todayNum !== null && todayNum >= 1 ? 50 : 0)
        + (todayNum !== null && todayNum >= 100_000 ? 50 : 0)
        + (todayNum !== null && todayNum >= 1_000_000 ? 75 : 0),
    },
    generatedAt: new Date().toISOString(),
  };
}
