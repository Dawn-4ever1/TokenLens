import { en } from "../en/labels";
import { messages } from "../locale";

const zhCN = {
  qoderInternational: "Qoder 国际版",
  other: "其他",
  projectPrefix: "项目 ",
  spaceDefault: "我的空间",
  doubao: "字节豆包",
  zhipu: "智谱",
  unknownProvider: "模型厂商未知",
  unknownPlatform: "未知平台",
  laptop: "笔记本",
  desktop: "台式机",
  cacheRead: "缓存读取",
  cacheWrite: "缓存写入",
  input: "输入",
  output: "输出",
  reasoning: "推理",
};

export const defaultSpace = zhCN.spaceDefault;
export const projectPrefix = zhCN.projectPrefix;
export const labelsText = messages({ "zh-CN": zhCN, en });
