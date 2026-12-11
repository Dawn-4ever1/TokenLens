import { en } from "../en/rangeCalendar";
import { messages } from "../locale";

const zhCN = {
  shortcuts: "快捷范围",
  previousMonth: "前一个月",
  nextMonth: "后一个月",
  chooseEnd: "选择结束日期",
  dayCount: ({ days }: { days: number }) => <>{"· "}{days}{" 天"}</>,
  chooseStart: "选择开始日期",
  inclusiveHint: "按看板时区的自然日，含起止两天",
};

export const rangeCalendarText = messages({ "zh-CN": zhCN, en });
