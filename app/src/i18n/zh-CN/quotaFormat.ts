import { en } from "../en/quotaFormat";
import { messages } from "../locale";

const zhCN = {
  week: "本周",
  today: "今天",
  days: ({ days }: { days: number }) => `${days} 天`,
  hours: ({ hours }: { hours: number }) => `${hours} 小时`,
  minutes: ({ minutes }: { minutes: number }) => `${minutes} 分钟`,
  other: "其他额度",
  messages: "消息条数",
  resetMinutes: ({ minutes }: { minutes: number }) => `${minutes} 分钟后重置`,
  resetDaysHours: ({ days, hours }: { days: number; hours: number }) => `${days} 天 ${hours} 小时后重置`,
  resetDays: ({ days }: { days: number }) => `${days} 天后重置`,
  resetHoursMinutes: ({ hours, minutes }: { hours: number; minutes: number }) => `${hours} 小时 ${minutes} 分后重置`,
  resetHours: ({ hours }: { hours: number }) => `${hours} 小时后重置`,
  underMinute: "不到 1 分钟",
  forecastDays: ({ days, hours }: { days: number; hours: number }) =>
    `${days} 天${hours ? ` ${hours} 小时` : ""}`,
  forecastHours: ({ hours, minutes }: { hours: number; minutes: number }) =>
    hours ? `${hours} 小时${minutes ? ` ${minutes} 分` : ""}` : `${minutes} 分钟`,
  reached: "已用完",
  used: ({ percent }: { percent: number }) => `已用 ${percent}%`,
};

export const quotaFormatText = messages({ "zh-CN": zhCN, en });
