import { en } from "../en/quota";
import { messages } from "../locale";

const zhCN = {
  intro: "Codex、Claude Code、Devin（含 Windsurf）和 JetBrains AI 记在这台电脑上的最新订阅额度。只读本机记录，不联网、不读取登录信息，也不上传；数字截至工具上一次更新，不受日期和筛选影响。",
  reread: " 重新读取",
  unavailable: "暂时读不到额度",
  retryHint: "请稍后点「重新读取」。",
  empty: "这台电脑上还没有订阅额度",
  emptyHint: "用订阅账号登录 Codex、Claude Code、Devin 或 JetBrains AI 并使用一次后，额度会出现在这里。用 API Key 登录的工具没有订阅额度。",
  justNow: "刚刚",
  updatedNow: "刚刚更新",
  updatedAgo: ({ ago }: { ago: string }) => `${ago}更新`,
  updatedUnknown: "更新时间未知",
  updatedUnknownHint: ({ name }: { name: string }) => `${name} 没有记录读取时间。它一般在启动时更新额度，数字可能较旧。`,
  lastRead: ({ name, time }: { name: string; time: string }) => `${name} 上次读取额度：${time}`,
  unsupported: ({ name }: { name: string }) => <>{"暂时读不到额度："}{name}{" 可能换了记录方式，需要等 TokenLens 更新适配。"}</>,
  reset: "已重置",
  resetHint: "上次读数之后已重置，下次使用后更新",
  resetAt: ({ time }: { time: string }) => <>{"重置于 "}{time}</>,
  elapsed: (progress: string) => `周期已过 ${progress}`,
  pace: { fast: "偏快", onTrack: "正常", comfortable: "充裕" },
  untilReset: "预计可撑到重置",
  remaining: (time: string) => `预计还可用 ${time}`,
  due: "可能已用完，请查看最新读数",
  stale: "读数较旧，暂不预测",
  early: "周期刚开始，暂不预测",
  unused: "尚无用量记录",
};

export const quotaText = messages({ "zh-CN": zhCN, en });
