import { en } from "../en/composition";
import { messages } from "../locale";

const zhCN = {
  sliceTooltip: ({ label, tokens, share }: { label: string; tokens: string; share: string }) => `${label}：${tokens}（占总量 ${share}）`,
  cacheShare: "缓存读取占总量",
  zoomedParts: "其余四类（放大显示）",
  combinedShare: ({ share }: { share: string }) => <>{"共占 "}{share}</>,
};

export const compositionText = messages({ "zh-CN": zhCN, en });
