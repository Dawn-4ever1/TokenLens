import { currentLocale } from "../i18n/locale";
import { manifestText } from "../i18n/zh-CN/manifest";
import type { PetActivity } from "../lib/types";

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

export interface ActivityClip extends Omit<PetTapClip, "label"> {
  loop: "once" | "loop" | "breathe";
  clip?: string;
}
export type ActivityArt = Partial<Record<PetActivity, ActivityClip>>;

export interface PetManifestExtras {
  activities?: unknown;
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
  locales?: { en?: { displayName: string; subtitle?: string; description?: string; tapLabels?: string[] } };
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
  activities?: ActivityArt;
  crownSpritesheetUrl?: string;
  headAnchorPath?: string;
  headAnchors?: import("./headArt").HeadAnchors;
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

function activityArt(raw: unknown, rows: number, columns: number, counts?: number[], clips?: PetTapClip[]): ActivityArt | undefined {
  if (!raw || typeof raw !== "object") return;
  const art: ActivityArt = {};
  for (const key of ["work", "focus", "sit", "lie", "sleep", "eat", "drink", "stretch", "yawn"] as const) {
    const entry: unknown = (raw as Record<string, unknown>)[key];
    if (!entry || typeof entry !== "object") continue;
    const { row, frames, fps, loop, clip } = entry as ActivityClip;
    if (!Number.isSafeInteger(row) || row < 0 || !Number.isInteger(frames) || frames < 1 || frames > 240 ||
        row + Math.ceil(frames / columns) > rows || !Number.isInteger(fps) || fps < 1 || fps > 24 ||
        !["once", "loop", "breathe"].includes(loop)) continue;
    if (clip !== undefined && !clips?.some(c => c.label === clip && c.row === row && c.frames === frames)) continue;
    if (counts && Array.from({length: frames}, (_, i) => i).some(i => i % columns >= (counts[row + Math.floor(i / columns)] ?? 0))) continue;
    art[key] = { row, frames, fps, loop };
  }
  return art;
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
        typeof label === "string" && label.length > 0 && Number.isInteger(row) && (row === 3 || row === 4 || row >= 12) &&
        Number.isInteger(frames) && frames > 0 && frames <= 240 &&
        row + Math.ceil(frames / columns) <= rows && Number.isInteger(fps) && fps >= 1 && fps <= 24,
      );
      const english = () => currentLocale() === "en" ? raw.locales?.en : undefined;
      const displayClips = tapClips?.map(clip => {
        const index = raw.tokenlens!.tapClips!.indexOf(clip);
        return { ...clip, get label() { return english()?.tapLabels?.[index] ?? clip.label; } };
      });
      out.push({
        id,
        get name() { return english()?.displayName || raw.displayName?.trim() || raw.name?.trim() || id; },
        get subtitle() {
          return english()?.subtitle || raw.subtitle?.trim() ||
            (source === "own" ? manifestText().own : attribution?.product ? manifestText().tribute({ product: attribution.product }) : manifestText().thirdParty);
        },
        get description() { return english()?.description || raw.description?.trim() || ""; },
        source,
        spriteVersionNumber: version,
        columns,
        rows,
        frameCounts: raw.tokenlens?.frameCounts,
        tapClips: displayClips,
        activities: activityArt(raw.tokenlens?.activities, rows, columns, raw.tokenlens?.frameCounts, tapClips),
        cellWidth: raw.cellWidth || 192,
        cellHeight,
        hasSleepRow,
        placeholder: Boolean(raw.placeholder),
        license: raw.license,
        attribution,
        anchors: mergeAnchors(anchorsFromExtras(raw)),
        pixelArt: Boolean(raw.tokenlens?.pixelArt),
        spritesheetUrl,
        headAnchorPath: "../assets/pets/" + source + "/" + folder + "/anchors.json",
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
