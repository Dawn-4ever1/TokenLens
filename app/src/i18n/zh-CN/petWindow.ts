import { en } from "../en/petWindow";
import { messages } from "../locale";

const zhCN = {
  canvasLabel: "TokenLens 桌面宠物",
  stageOne: "初见 · 幼苗",
  liveWaiting: ({ tool }: { tool: string }) => `${tool} 等你确认`,
  liveError: ({ tool }: { tool: string }) => `${tool} 运行出错`,
};

export const petWindowText = messages({ "zh-CN": zhCN, en });
