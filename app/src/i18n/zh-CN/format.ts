import { en } from "../en/format";
import { messages } from "../locale";

const zhCN = {
  listSeparator: "、",
  never: "从未",
  justNow: "刚刚",
  minutesAgo: ({ minutes }: { minutes: number }) => `${minutes} 分钟前`,
  hoursAgo: ({ hours }: { hours: number }) => `${hours} 小时前`,
  daysAgo: ({ days }: { days: number }) => `${days} 天前`,
  milliseconds: ({ milliseconds }: { milliseconds: number }) => `${milliseconds} 毫秒`,
  seconds: ({ seconds }: { seconds: number }) => `${seconds} 秒`,
  minutesSeconds: ({ minutes, seconds }: { minutes: number; seconds: number }) => `${minutes} 分 ${seconds} 秒`,
  minutes: ({ minutes }: { minutes: number }) => `${minutes} 分钟`,
  hoursMinutes: ({ hours, minutes }: { hours: number; minutes: number }) => `${hours} 小时 ${minutes} 分`,
  hours: ({ hours }: { hours: number }) => `${hours} 小时`,
  sunday: "周日",
  monday: "周一",
  tuesday: "周二",
  wednesday: "周三",
  thursday: "周四",
  friday: "周五",
  saturday: "周六",
  dayMonth: ({ month, day }: { month: number; day: number }) => `${month}月${day}日`,
  yearDay: ({ year, date }: { year: string | undefined; date: string }) => `${year}年${date}`,
  hourBucket: ({ date, hour }: { date: string; hour: string }) => `${date} ${hour}时`,
  weekBucket: ({ start }: { start: string }) => `${start}起一周`,
  monthBucket: ({ year, month }: { year: string | undefined; month: number }) => `${year}年${month}月`,
};

export const formatText = messages({ "zh-CN": zhCN, en });
