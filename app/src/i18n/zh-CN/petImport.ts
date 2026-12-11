import { en } from "../en/petImport";
import { messages } from "../locale";

const zhCN = {
  readFile: "无法读取文件，请重新选择 ZIP。",
  tooLarge: "ZIP 或其中的文件太大。请使用不超过 8 MB 的宠物包。",
  invalidZip: "无法读取宠物 ZIP。请确认压缩包完整，且没有加密。",
  missingFiles: "ZIP 应在根目录或同一个文件夹内包含 pet.json 和一张 spritesheet.webp 或 spritesheet.png。",
  invalidManifest: "pet.json 的名称、简介、形象 ID、版本或图集文件名不符合要求。",
  decode: "无法解码图集。请使用有效的透明 WebP 或 PNG 图片。",
  dimensions: "图集尺寸与声明版本不符。Codex v2 标准图集为 1536 × 2288 像素。",
  transparency: "图集没有透明背景。请保留透明像素和每行未用的空格。",
  frameLayout: "图集有空行，或有效帧中间有透明空格。每行的有效帧必须从第一格连续排列。",
  busy: "正在处理另一个宠物包，请稍后再试。",
  expired: "预览已失效，请重新选择 ZIP。",
  missing: "找不到这个自定义形象，请重新导入。",
  limit: "已达到 24 个自定义形象的上限。",
  save: "无法保存宠物包，请检查本机存储后重试。",
  remove: "无法删除这个自定义形象，请检查本机存储后重试。",
  unknown: "暂时无法完成宠物导入，请重试。",
};

export const petImportText = messages({ "zh-CN": zhCN, en });
