import { en } from "../en/api";
import { messages } from "../locale";

const zhCN = {
  notPaired: "这台电脑还没有配对。",
  unauthorized: "这台电脑的凭据已失效（可能已被吊销或轮换），需要重新配对。",
  network: "连不上服务器。请检查网络，或确认服务器是否在运行。",
  rateLimited: "请求太频繁，请稍后再试。",
  forbidden: "这个操作只能在那台设备自己的应用里进行。",
  notFound: "没有找到这条数据，可能已被删除。",
  badRequest: "筛选条件无效，请调整后重试。",
  keychain: "无法读取系统钥匙串中的凭据。",
  unavailable: "请在 TokenLens 应用中打开此页面。",
  badCode: "验证码不对或已过期，请重新获取。",
  accountMismatch: "这台电脑当前连接的是另一个账号的空间。请先断开服务器，再登录新账号；本机记录不会删除。",
  badEmail: "邮箱格式不对，请检查后重试。",
  notSignedIn: "请先登录账号。",
  invalidConfig: "目标工具的配置文件不是有效 JSON 或路径不受信任，TokenLens 未做修改，请先检查该配置文件。",
  hookIo: "无法读写本机工具配置或备份文件，请检查目录权限后重试。",
  hookNotInstalled: "当前配置文件里没有检测到可修复的 TokenLens 钩子。",
  hookConfigChanged: "写入时该配置文件刚被其他程序修改，已取消覆盖，请重试。",
  server: "服务器出错了，请稍后重试。",
};

export const apiText = messages({ "zh-CN": zhCN, en });
