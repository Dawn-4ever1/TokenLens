import { invoke } from "@tauri-apps/api/core";
import type { ImportPreview, ImportedPack, ImportedSprite } from "../pet/imported";
import type { PetSettings } from "./types";

const MAX_ZIP_BYTES = 8 * 1024 * 1024;

function archiveBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject({ kind: "pet_zip_read" });
    reader.onabort = reader.onerror;
    reader.onload = () => {
      if (typeof reader.result !== "string") {
        reject({ kind: "pet_zip_read" });
        return;
      }
      resolve(reader.result.slice(reader.result.indexOf(",") + 1));
    };
    reader.readAsDataURL(file);
  });
}

async function readArchive(file: File): Promise<string> {
  if (file.size > MAX_ZIP_BYTES) throw { kind: "pet_zip_size" };
  return archiveBase64(file);
}

export async function previewPetArchive(file: File): Promise<ImportPreview> {
  return invoke<ImportPreview>("pet_import_archive_preview", { archive: await readArchive(file) });
}

export async function importPetArchive(file: File, key: string): Promise<PetSettings> {
  return invoke<PetSettings>("pet_import_archive_commit", { key, archive: await readArchive(file) });
}
export const importedPetCatalog = () => invoke<ImportedPack[]>("pet_import_catalog");
export const importedPetSprite = (key: string) => invoke<ImportedSprite>("pet_import_sprite", { key });
export const deleteImportedPet = (key: string) => invoke<PetSettings>("pet_import_delete", { key });

const IMPORT_ERRORS: Readonly<Record<string, string>> = {
  pet_zip_read: "无法读取文件，请重新选择 ZIP。",
  pet_zip_size: "ZIP 或其中的文件太大。请使用不超过 8 MB 的宠物包。",
  pet_zip_invalid: "无法读取宠物 ZIP。请确认压缩包完整，且没有加密。",
  pet_zip_layout: "ZIP 应在根目录或同一个文件夹内包含 pet.json 和一张 spritesheet.webp 或 spritesheet.png。",
  pet_zip_manifest: "pet.json 的名称、简介、形象 ID、版本或图集文件名不符合要求。",
  pet_zip_image: "无法解码图集。请使用有效的透明 WebP 或 PNG 图片。",
  pet_zip_grid: "图集尺寸与声明版本不符。Codex v2 标准图集为 1536 × 2288 像素。",
  pet_zip_alpha: "图集没有透明背景。请保留透明像素和每行未用的空格。",
  pet_zip_frames: "图集有空行，或有效帧中间有透明空格。每行的有效帧必须从第一格连续排列。",
  pet_import_busy: "正在处理另一个宠物包，请稍后再试。",
  pet_preview_missing: "预览已失效，请重新选择 ZIP。",
  pet_pack_missing: "找不到这个自定义形象，请重新导入。",
  pet_pack_limit: "已达到 24 个自定义形象的上限。",
  pet_pack_save: "无法保存宠物包，请检查本机存储后重试。",
  pet_pack_delete: "无法删除这个自定义形象，请检查本机存储后重试。",
};

export function petImportError(reason: unknown, fallback = "暂时无法完成宠物导入，请重试。"): string {
  const kind = reason && typeof reason === "object" && "kind" in reason ? reason.kind : null;
  return typeof kind === "string" && Object.hasOwn(IMPORT_ERRORS, kind)
    ? IMPORT_ERRORS[kind]!
    : fallback;
}
