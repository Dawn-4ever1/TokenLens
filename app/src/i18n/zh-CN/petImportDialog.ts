import { en } from "../en/petImportDialog";
import prompt from "./import-prompt.txt?raw";
import { messages } from "../locale";

const zhCN = {
  prompt,
  importZip: "导入 ZIP",
  introduction: "选择 Codex 宠物 ZIP（最大 8 MB）。形象仅保存在本机。",
  fileLabel: "宠物 ZIP 文件",
  validating: "正在验证…",
  chooseAgain: "重新选择 ZIP",
  chooseZip: "选择 ZIP",
  copied: "已复制",
  copyFailed: "复制失败，请重试",
  copyPrompt: "复制生成提示词",
  name: "名称",
  description: "简介",
  idle: "待机",
  playWave: "播放挥手",
  cancel: "取消",
  importing: "正在导入…",
  confirm: "导入并使用",
};

export const petImportDialogText = messages({ "zh-CN": zhCN, en });
