import { en } from "../en/nativeErrors";
import { messages } from "../locale";

const zhCN = {
  ui_update_read: "暂时无法读取更新状态，请稍后再试。",
  ui_update_check: "暂时连不上更新服务，请稍后再试。",
  ui_update_install: "更新没有完成，原来的版本仍可使用，请稍后重试。",
  ui_update_settings: "没能保存自动检查设置，请稍后再试。",
  collector_scan_error: "读取本地 agent 日志失败，稍后会自动重试",
  collector_queue_error: "无法打开本地上传队列",
  collector_busy_error: "这台电脑上已有另一个采集程序（命令行 collector run）在运行，应用暂停采集；它退出后一分钟内自动接上",
  collector_keychain_error: "无法读取系统钥匙串中的凭据",
  collector_setup_error: "无法确定这台电脑的用户目录",
  collector_local_error: "无法打开这台电脑上的本机数据库",
  updater_check_error: "暂时连不上更新服务，请稍后再试",
  updater_mirror_behind: "更新源尚未同步到此版本，请稍后重试",
  updater_download_error: "更新包没能下载完成，请稍后重试",
  updater_verify_error: "更新包校验失败，没有安装；请稍后重试",
  updater_fallback_error: "更新服务提供的下载地址无效，没有安装",
  updater_install_error: "更新没能安装，请稍后重试",
  updater_settings_error: "没能保存自动检查设置，请再试一次",
};

const nativeErrors = messages({ "zh-CN": zhCN, en });

/** Legacy/free-form notices pass through. Never treat user text as a format string. */
export function nativeError(code: string): string {
  const table = nativeErrors();
  return Object.hasOwn(table, code) ? table[code as keyof typeof table] : code;
}
