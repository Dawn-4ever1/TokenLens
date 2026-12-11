import { en } from "../en/interactions";
import { messages } from "../locale";

const zhCN = {
  waiting: "今天还没开工，随时待命",
  today: ({ tokens }: { tokens: string }) => `今日 ${tokens}（含缓存）`,
  streak: ({ level, currentStreak }: { level: number; currentStreak: number }) => `Lv.${level} · 已连续 ${currentStreak} 天`,
  exhausted: "已用完",
  used: ({ percent }: { percent: number }) => `已用 ${percent}%`,
  activeDays: ({ activeDays }: { activeDays: number }) => `累计活跃 ${activeDays} 天`,
  levelUp: ({ level, stage }: { level: number; stage: string }) => `升级啦！Lv.${level} ${stage}`,
  morning: "早安，今天开工啦",
  drink: "喝口水",
  eat: "吃饭啦",
  sleepy: "困了，先睡会儿",
  record: "今日总量刷新个人纪录！",
  todayStreak: ({ todayText, currentStreak }: { todayText: string; currentStreak: number }) => `今日 ${todayText} · 连续 ${currentStreak} 天`,
};

export const interactionsText = messages({ "zh-CN": zhCN, en });
