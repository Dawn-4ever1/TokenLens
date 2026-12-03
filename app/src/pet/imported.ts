import { invoke } from "@tauri-apps/api/core";
import { DEFAULT_ANCHORS, type PetCharacter } from "./manifest";

interface ImportedAtlas {
  key: string;
  spriteVersionNumber: 1 | 2;
  frames: number[];
  headAnchors?: import("./headArt").HeadAnchors;
}

export interface ImportedPack extends ImportedAtlas {
  id: string;
  displayName: string;
  description: string;
  thumbnailUrl: string;
}

export interface ImportPreview {
  pack: ImportedPack;
  waveUrls: string[];
}

export interface ImportedSprite extends ImportedAtlas {
  spriteUrl: string;
}

export function importedCharacter(
  pack: ImportedAtlas & Partial<ImportedPack>,
  spritesheetUrl = "",
): PetCharacter {
  return {
    id: pack.key,
    name: pack.displayName ?? "",
    subtitle: pack.description ?? "",
    description: pack.description ?? "",
    source: "custom",
    spriteVersionNumber: pack.spriteVersionNumber,
    columns: 8,
    rows: pack.frames.length,
    cellWidth: 192,
    cellHeight: 208,
    hasSleepRow: pack.frames.length === 12,
    placeholder: false,
    anchors: DEFAULT_ANCHORS,
    spritesheetUrl,
    thumbnailUrl: pack.thumbnailUrl,
    frameCounts: pack.frames,
    headAnchors: pack.headAnchors,
  };
}

export async function loadSelectedImportedCharacter(id: string): Promise<PetCharacter | null> {
  const sprite = await invoke<ImportedSprite>("pet_selected_imported_sprite");
  return sprite.key === id ? importedCharacter(sprite, sprite.spriteUrl) : null;
}
