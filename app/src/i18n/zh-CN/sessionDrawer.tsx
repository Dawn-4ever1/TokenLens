import { en } from "../en/sessionDrawer";
import { messages } from "../locale";

const zhCN = {
  title: "会话详情",
  sessionIdentity: ({ deviceName, sessionId, projectSuffix }: { deviceName: string; sessionId: string; projectSuffix: string }) => <>{deviceName}{" · 会话 "}{sessionId}{projectSuffix}</>,
  totalTokens: "总 tokens",
  cost: "成本",
  unpriced: ({ tokens }: { tokens: string }) => `${tokens} 未定价`,
  turns: "轮次",
  subagents: "子代理",
  duration: "跨度",
  cacheHit: "缓存命中率",
  breakdown: "Token 构成",
  models: "模型",
  perTurn: "每轮用量",
  turnDetails: "按轮次明细",
  visibleTurns: ({ count, truncated }: { count: number; truncated: boolean }) =>
    `（${count} 轮${truncated ? "，已截断" : ""}）`,
  showAll: ({ count }: { count: number }) => <>{"显示全部 "}{count}{" 轮"}</>,
  subagentCount: ({ count }: { count: number }) => <>{"子代理（"}{count}{"）"}</>,
  start: "开始",
  privacyHint: "这里显示数字、会话标题和项目名；采集端不上传提示词、回答、代码或完整路径。",
  chartDescription: "每一轮的 token 用量柱状图",
  time: "时间",
  input: "输入",
  output: "输出",
  reasoning: "推理",
  cacheRead: "缓存读",
  cacheWrite: "缓存写",
  elapsed: "耗时",
};

export const sessionDrawerText = messages({ "zh-CN": zhCN, en });
