export interface PetAnchorPoint {
  /** Normalized 0..1 position inside the character sprite cell. */
  x: number;
  y: number;
}

export interface PetAnchors {
  headTop: PetAnchorPoint;
  neck: PetAnchorPoint;
  eyes: PetAnchorPoint;
  badgeRight: PetAnchorPoint;
  badgeLeft: PetAnchorPoint;
}

export interface PetAttribution {
  kind?: string;
  owner: string;
  product: string;
}

/** TokenLens extras beside the Codex fields (written by scripts/pets). */
export interface PetTapClip {
  label: string;
  row: number;
  frames: number;
  fps: number;
}

export interface PetManifestExtras {
  /** Populated cells per row in a Codex sheet with transparent trailing cells. */
  frameCounts?: number[];
  tapClips?: PetTapClip[];
  /** Atlas row holding the sleeping loop (row 11 after the Codex v2 rows). */
  sleepRow?: number;
  /** Pixel art stored at its logical size: scale up without smoothing. */
  pixelArt?: boolean;
  /** Pixel offsets from the top of a 192×208 cell. */
  anchors?: { hatY?: number; neckY?: number; eyeY?: number };
  attribution?: PetAttribution;
}

export interface PetManifestRaw {
  id?: string;
  /** Codex field name. */
  displayName?: string;
  name?: string;
  spritesheetPath?: string;
  tokenlens?: PetManifestExtras;
  subtitle?: string;
  description?: string;
  spriteVersionNumber?: number;
  columns?: number;
  rows?: number;
  cellWidth?: number;
  cellHeight?: number;
  hasSleepRow?: boolean;
  placeholder?: boolean;
  license?: string;
  attribution?: PetAttribution;
  anchors?: Partial<PetAnchors>;
}

export type PetSource = "own" | "official" | "custom";

export interface PetCharacter {
  id: string;
  name: string;
  subtitle: string;
  description: string;
  source: PetSource;
  spriteVersionNumber: 1 | 2;
  columns: number;
  rows: number;
  cellWidth: number;
  cellHeight: number;
  hasSleepRow: boolean;
  placeholder: boolean;
  license?: string;
  attribution?: PetAttribution;
  anchors: PetAnchors;
  spritesheetUrl: string;
  thumbnailUrl?: string;
  frameCounts?: readonly number[];
  crownSpritesheetUrl?: string;
  tapClips?: readonly PetTapClip[];
  /** Nearest-neighbour upscaling (crisp pixel art). */
  pixelArt?: boolean;
}

export const DEFAULT_FALLBACK_PET_ID = "lensy";

export const DEFAULT_ANCHORS: PetAnchors = {
  headTop: { x: 0.5, y: 0.24 },
  neck: { x: 0.5, y: 0.76 },
  eyes: { x: 0.5, y: 0.52 },
  badgeRight: { x: 0.83, y: 0.24 },
  badgeLeft: { x: 0.17, y: 0.26 },
};

function mergeAnchors(raw?: Partial<PetAnchors>): PetAnchors {
  const anchors = { ...DEFAULT_ANCHORS };
  for (const key of Object.keys(anchors) as (keyof PetAnchors)[]) {
    anchors[key] = raw?.[key] ?? anchors[key];
  }
  return anchors;
}

/** Generator anchors are pixels from the top of a 192×208 cell, whatever size the atlas is stored at. */
const ANCHOR_CELL_HEIGHT = 208;

/** Converts generator pixel anchors into the renderer's 0..1 points. */
function anchorsFromExtras(raw: PetManifestRaw, cellHeight: number = ANCHOR_CELL_HEIGHT): Partial<PetAnchors> | undefined {
  const px = raw.tokenlens?.anchors;
  if (!px) return raw.anchors;
  const at = (y: number | undefined) => (typeof y === "number" && y > 0 && y < cellHeight ? y / cellHeight : undefined);
  const point = (y: number | undefined) => {
    const v = at(y);
    return v === undefined ? undefined : { x: 0.5, y: v };
  };
  const out: Partial<PetAnchors> = { ...raw.anchors };
  const head = point(px.hatY);
  const neck = point(px.neckY);
  const eyes = point(px.eyeY);
  if (head) out.headTop = head;
  if (neck) out.neck = neck;
  if (eyes) out.eyes = eyes;
  return out;
}

function parseFolderId(path: string): string | null {
  const match = path.match(/\/([^/]+)\/pet\.json$/);
  return match?.[1] ?? null;
}

export interface CatalogGlobInputs {
  ownMeta: Record<string, PetManifestRaw>;
  ownSheets: Record<string, string>;
  officialMeta: Record<string, PetManifestRaw>;
  officialSheets: Record<string, string>;
}

/** Pure builder used both by the Vite glob loader and unit tests. */
export function buildPetCatalog(inputs: CatalogGlobInputs): PetCharacter[] {
  const collect = (
    source: PetSource,
    metaMap: Record<string, PetManifestRaw>,
    sheetMap: Record<string, string>,
  ): PetCharacter[] => {
    const out: PetCharacter[] = [];
    for (const [metaPath, raw] of Object.entries(metaMap)) {
      const folder = parseFolderId(metaPath);
      if (!folder) continue;
      const sheetFile = (raw.spritesheetPath ?? "spritesheet.webp").replace(/^\.\//, "");
      if (sheetFile.includes("/") || sheetFile.includes("..")) continue;
      const sheetPath = metaPath.replace(/pet\.json$/, sheetFile);
      const spritesheetUrl = sheetMap[sheetPath];
      if (!spritesheetUrl) continue;
      const version: 1 | 2 = raw.spriteVersionNumber === 2 ? 2 : 1;
      const hasSleepRow = Boolean(raw.hasSleepRow || raw.tokenlens?.sleepRow === 11 || (raw.rows ?? 0) >= 12);
      const id = raw.id?.trim() || folder;
      if (id.startsWith("custom-")) continue;
      const attribution = raw.attribution ?? raw.tokenlens?.attribution;
      const cellHeight = raw.cellHeight || 208;
      const columns = raw.columns || 8;
      const rows = raw.rows || (version === 2 ? (hasSleepRow ? 12 : 11) : 9);
      const tapClips = raw.tokenlens?.tapClips?.filter(({ label, row, frames, fps }) =>
        typeof label === "string" && label.length > 0 && Number.isInteger(row) && row >= 12 &&
        Number.isInteger(frames) && frames > 0 && frames <= 240 &&
        row + Math.ceil(frames / columns) <= rows && Number.isInteger(fps) && fps >= 1 && fps <= 24,
      );
      out.push({
        id,
        name: raw.displayName?.trim() || raw.name?.trim() || id,
        subtitle:
          raw.subtitle?.trim() ||
          (source === "own" ? "TokenLens 自有形象" : attribution?.product ? `${attribution.product} 致敬形象` : "第三方致敬形象"),
        description: raw.description?.trim() || "",
        source,
        spriteVersionNumber: version,
        columns,
        rows,
        frameCounts: raw.tokenlens?.frameCounts,
        tapClips,
        cellWidth: raw.cellWidth || 192,
        cellHeight,
        hasSleepRow,
        placeholder: Boolean(raw.placeholder),
        license: raw.license,
        attribution,
        anchors: mergeAnchors(anchorsFromExtras(raw)),
        pixelArt: Boolean(raw.tokenlens?.pixelArt),
        spritesheetUrl,
        crownSpritesheetUrl: sheetMap[metaPath.replace(/pet\.json$/, "crown.png")],
      });
    }
    return out;
  };

  const own = collect("own", inputs.ownMeta, inputs.ownSheets);
  const official = collect("official", inputs.officialMeta, inputs.officialSheets);
  const rank = (item: PetCharacter): number => {
    if (item.id === "clawd") return 0;
    if (item.id === DEFAULT_FALLBACK_PET_ID) return 1;
    return item.source === "official" ? 2 : 3;
  };
  return [...official, ...own].sort((a, b) => rank(a) - rank(b) || a.id.localeCompare(b.id));
}

// Short relative keys keep the floating window bundle small as the catalog grows.
// Vite returns an empty map if official/ is removed.
const ownMeta = import.meta.glob<PetManifestRaw>("./*/pet.json", {
  base: "../assets/pets/own", eager: true, import: "default",
});
const ownSheets = import.meta.glob<string>("./*/{spritesheet.png,spritesheet.webp,crown.png}", {
  base: "../assets/pets/own",
  eager: true,
  query: "?no-inline",
  import: "default",
});
const officialMeta = import.meta.glob<PetManifestRaw>("./*/pet.json", {
  base: "../assets/pets/official",
  eager: true,
  import: "default",
});
const officialSheets = import.meta.glob<string>("./*/{spritesheet.png,spritesheet.webp,crown.png}", {
  base: "../assets/pets/official",
  eager: true,
  query: "?no-inline",
  import: "default",
});

export const PET_CATALOG: PetCharacter[] = buildPetCatalog({
  ownMeta,
  ownSheets,
  officialMeta,
  officialSheets,
});

/** Allows E2E tests to simulate a build with `official/` removed via `?pet-own-only`. */
export function isOwnOnlyPreview(): boolean {
  if (typeof location === "undefined") return false;
  return new URLSearchParams(location.search).has("pet-own-only");
}

export function getPetCatalog(options?: { includeOfficial?: boolean }): PetCharacter[] {
  const includeOfficial = options?.includeOfficial ?? !isOwnOnlyPreview();
  return includeOfficial ? PET_CATALOG : PET_CATALOG.filter((item) => item.source === "own");
}

export function hasOfficialCharacters(catalog: PetCharacter[] = getPetCatalog()): boolean {
  return catalog.some((item) => item.source === "official");
}

/**
 * Resolves a character id against the available catalog.
 * Unknown or removed ids fall back to `lensy` (or the first available character)
 * without altering saved settings or growth.
 */
export function resolvePetCharacter(
  id: string | null | undefined,
  catalog: PetCharacter[] = getPetCatalog(),
): PetCharacter {
  if (id) {
    const exact = catalog.find((item) => item.id === id);
    if (exact) return exact;
  }
  const fallback = catalog.find((item) => item.id === DEFAULT_FALLBACK_PET_ID);
  if (fallback) return fallback;
  if (catalog.length > 0) return catalog[0]!;
  throw new Error("Pet catalog is empty: own/lensy is required.");
}
