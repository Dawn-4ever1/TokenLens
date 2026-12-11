import { en } from "../en/cloud";
import type { ReactNode } from "react";
import { messages } from "../locale";

const zhCN = {
  trackLocal: "记录当前电脑的 AI 用量",
  analytics: "完整的工具、模型与会话分析",
  localHistory: "本机历史，离线也能查看",
  noLogin: "无需登录即可使用",
  multiDevice: "不限设备数量，跨设备汇总同步",
  includesLocal: "包含全部本地版功能",
  sharedDashboard: "同一账号的设备共享看板",
  offlineSync: "本机继续记录，网络恢复后自动同步",
  privacy: "只同步数字统计、会话标题和项目名，不上传提示词、回答或代码",
  localIntro: "本地统计免费，云服务支持跨设备同步与历史管理。",
  cloudIntro: "推荐使用云服务，在多台电脑上用同一个账号查看完整用量。",
  localPlan: " 免费本地版",
  localDescription: "在自己的电脑上，完整记录和分析 AI 用量。",
  localStorage: "本机保留",
  current: "当前使用",
  free: "免费",
  localPrice: "完整本地功能，目前免费。",
  viewLocal: "查看本机设备 ",
  cloudPlan: " TokenLens 云服务",
  cloudDescription: "跨设备同步与用量历史，无需自行维护服务器。",
  recommended: "推荐",
  connected: "已连接",
  cloudPrice: "完整云端功能，目前免费。",
  manageDevices: "管理我的设备 ",
  connect: "免费使用云服务 ",
  hostedHelp: ({ server }: { server: ReactNode }) => <>当前已连接到自建服务器（{server}）。添加另一台电脑时，可在那台电脑打开登录窗口底部的「使用自己的服务器」，输入服务器地址和配对码。</>,
  hostedCloudHelp: "添加另一台电脑时，只需安装 TokenLens、选择云服务并用同一账号登录。GitHub、Google 或邮箱账号均可；无需复制服务器地址或配对码。",
};

export const cloudText = messages({ "zh-CN": zhCN, en });
