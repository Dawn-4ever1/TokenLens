import { en } from "../en/calendar";
import { messages } from "../locale";

const zhCN = {
  monShort: "一",
  monday: "星期一",
  tueShort: "二",
  tuesday: "星期二",
  wedShort: "三",
  wednesday: "星期三",
  thuShort: "四",
  thursday: "星期四",
  friShort: "五",
  friday: "星期五",
  satShort: "六",
  saturday: "星期六",
  sunShort: "日",
  sunday: "星期日",
  recentWeek: "最近 7 天",
  recentMonth: "最近 30 天",
  recentQuarter: "最近 90 天",
  lastMonth: "上个月",
  thisYear: "今年",
  monthTitle: ({ year, month }: { year: number; month: number }) => `${year}年${month}月`,
  fullDate: ({ year, month, day }: { year: number; month: number; day: number }) => `${year}年${month}月${day}日`,
  shortDate: ({ month, day }: { month: number; day: number }) => `${month}月${day}日`,
};

export const calendarText = messages({ "zh-CN": zhCN, en });
