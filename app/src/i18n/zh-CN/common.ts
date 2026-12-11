import { en } from "../en/common";
import { messages } from "../locale";

const zhCN = {
  approximate: ({ short, unit }: { short: string; unit: string }) => `约 ${short}${unit}`,
  exactValue: ({ full, unit }: { full: string; unit: string }) => `精确值 ${full}${unit}`,
  switchCompact: "点击切回简写",
  switchExact: "点击显示精确数字",
  previousPeriod: "与上一周期相比",
  percentagePoints: ({ sign, points }: { sign: string; points: string }) => `${sign}${points} 个百分点`,
  flat: "持平",
  incompletePrices: "部分价格不全",
  unpriced: "部分未定价",
  offlineOutdated: "设备长期未上线",
  collectorOutdated: "采集端需要升级",
  appOutdated: "应用需要升级",
  backfilling: "历史数据仍在上传",
  readError: "某个 agent 读取出错",
  imported: "含导入的历史",
  busy: "处理中…",
  pairAgain: "重新配对",
};

export const commonText = messages({ "zh-CN": zhCN, en });
