import { en } from "../en/updateNotice";
import { messages } from "../locale";

const zhCN = {
  available: ({ version }: { version: string }) => `有新版本 ${version}`,
  installingRestart: "正在安装，完成后会自动重启…",
  downloadingProgress: ({ percent }: { percent: string }) => <>{"正在下载更新"}{percent}</>,
  progressLabel: "更新下载进度",
  versionTitle: ({ version }: { version: string }) => `更新到 ${version}`,
  installHint: "更新会保留配对、数据和设置。下载完成后会短暂停止采集，安装并自动重启。",
  noNotes: "这个版本没有提供更新说明。",
  close: "关闭",
  later: "稍后",
  installing: "正在安装",
  downloading: "正在下载",
  checking: "正在检查",
  install: "下载并更新",
};

export const updateNoticeText = messages({ "zh-CN": zhCN, en });
