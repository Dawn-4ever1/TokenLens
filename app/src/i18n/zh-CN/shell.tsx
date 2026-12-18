import { en } from "../en/shell";
import { messages } from "../locale";

const zhCN = {
  navigation: "主导航",
  signIn: "登录 TokenLens",
  accountExpired: "登录已过期，云端同步已暂停",
  signInAgain: "重新登录",
  googleAccount: ({ name }: { name: string | null | undefined }) => `Google 账号 ${name}`,
  githubAccount: ({ name }: { name: string | null | undefined }) => `GitHub 账号 ${name}`,
  account: ({ name }: { name: string | null | undefined }) => `账号 ${name}`,
  openAccount: "打开账号菜单",
  signOut: "退出登录",
  signOutHint: "退出后，这台电脑会继续采集用量，看板只显示本机数据，并停止同步到这个云端账号。云端设备与历史不会删除；重新登录会重新连接云端，显示云端当时的设备与用量。退出登录不会退出排行榜。",
  cancel: "取消",
  syncHint: "登录后可在多台电脑之间同步用量",
  signInForSync: "登录，同步多台设备",
  signInAndSync: "登录 / 同步多台设备",
  notPaired: "未配对",
  reading: "读取中",
  paused: "采集已暂停",
  scanError: "采集出错",
  notRunning: "采集未运行",
  syncError: "服务器同步出错，本机继续记录",
  revoked: "凭据失效，需重新配对",
  upgrade: "需要升级应用",
  localRejected: "本机数据库拒绝写入",
  remoteRejected: "上传被服务器拒绝",
  retryWrite: "等待重试写入",
  retryUpload: "等待重试上传",
  tracking: "后台采集中",
  pendingWrite: ({ backlog }: { backlog: number }) => `待写入 ${backlog} 条`,
  pendingUpload: ({ backlog }: { backlog: number }) => `待上传 ${backlog} 条`,
  lastSync: ({ age }: { age: string }) => <>{"最后同步："}{age}</>,
  syncedAt: ({ age }: { age: string }) => `同步于${age}`,
};

export const shellText = messages({ "zh-CN": zhCN, en });
