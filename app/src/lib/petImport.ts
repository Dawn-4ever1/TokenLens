import { petImportText } from "../i18n/zh-CN/petImport";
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
  get pet_zip_read() { return petImportText().readFile; },
  get pet_zip_size() { return petImportText().tooLarge; },
  get pet_zip_invalid() { return petImportText().invalidZip; },
  get pet_zip_layout() { return petImportText().missingFiles; },
  get pet_zip_manifest() { return petImportText().invalidManifest; },
  get pet_zip_image() { return petImportText().decode; },
  get pet_zip_grid() { return petImportText().dimensions; },
  get pet_zip_alpha() { return petImportText().transparency; },
  get pet_zip_frames() { return petImportText().frameLayout; },
  get pet_import_busy() { return petImportText().busy; },
  get pet_preview_missing() { return petImportText().expired; },
  get pet_pack_missing() { return petImportText().missing; },
  get pet_pack_limit() { return petImportText().limit; },
  get pet_pack_save() { return petImportText().save; },
  get pet_pack_delete() { return petImportText().remove; },
};

export function petImportError(reason: unknown, fallback = petImportText().unknown): string {
  const kind = reason && typeof reason === "object" && "kind" in reason ? reason.kind : null;
  return typeof kind === "string" && Object.hasOwn(IMPORT_ERRORS, kind)
    ? IMPORT_ERRORS[kind]!
    : fallback;
}
