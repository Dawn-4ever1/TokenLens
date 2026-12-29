import { en } from "../en/petCard";
import { messages } from "../locale";

const zhCN = {
  regionLabel: "当前活跃 AI 任务",
  close: "关闭任务卡片",
  waitingCount: ({ count }: { count: number }) => `等你确认 (${count})`,
  errorCount: ({ count }: { count: number }) => `出错 (${count})`,
  runningCount: ({ count }: { count: number }) => `运行中 (${count})`,
  doneCount: ({ count }: { count: number }) => `刚完成 (${count})`,
  emptyTitle: "暂无活跃 AI 任务",
  subagents: ({ count }: { count: number }) => `+${count} 子代理`,
  overflow: ({ count }: { count: number }) => `+${count} 个后台任务`,
  phaseWaitingApproval: "待审批",
  phaseWaitingInput: "等你回答",
  phaseError: "出错停住",
  phaseRunning: "运行中",
  phaseCompleted: "刚完成",
  allow: "允许",
  arming: "稍候…",
  deny: "拒绝",
  openTerminal: "回终端 ↗",
  reviewTerminal: "回终端核对 ↗",
  reviewT3: "前往确认 ↗",
  jump: "前往 ↗",
  dismiss: "忽略",
  highRiskNote: "高风险操作 · 需回终端核对",
  ambiguousNote: "多条同名审批 · 请回终端核对",
  actionExpired: "该请求已过期或已处理",
};

export const petCardText = messages({ "zh-CN": zhCN, en });
