import { en } from "../en/filterBar";
import type { ReactNode } from "react";
import { messages } from "../locale";

const zhCN = {
  devices: "设备",
  tools: "工具",
  models: "模型",
  projects: "项目",
  noProject: "未标记项目",
  range: "时间范围",
  editDate: "修改日期",
  localSuffix: "（本机）",
  currentDevice: "本机",
  selectedDevice: "已选设备",
  selectedDevices: ({ count }: { count: number }) => `已选 ${count} 台设备`,
  allDevices: "全账号",
  scopeWithName: ({ selectedLabel }: { selectedLabel: string }) => `设备范围：${selectedLabel}`,
  deviceScope: "设备范围",
  loadingDevices: "正在读取设备…",
  filter: "筛选",
  filterCount: ({ badge }: { badge: ReactNode }) => <>{"筛选"}{badge}</>,
  clearAll: "清除全部",
  loadingOptions: "正在读取可选项…",
  rangeUsage: ({ rangeLabel }: { rangeLabel: string }) => <>{"用量 · "}{rangeLabel}</>,
  loading: "读取中…",
  usageFailed: "用量读取失败，重试",
  all: "全部",
  empty: "暂无",
  truncated: ({ total }: { total: number }) => <>{"仅显示前 40 项（共 "}{total}{" 项）"}</>,
  updatedAt: ({ age }: { age: string }) => `更新于${age}`,
  refreshing: "加载中",
  refreshNow: "立即刷新",
  refresh: "刷新",
};

export const filterBarText = messages({ "zh-CN": zhCN, en });
