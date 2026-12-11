import { en } from "../en/manifest";
import { messages } from "../locale";

const zhCN = {
  own: "TokenLens 自有形象",
  tribute: ({ product }: { product: string }) => `${product} 致敬形象`,
  thirdParty: "第三方致敬形象",
};

export const manifestText = messages({ "zh-CN": zhCN, en });
