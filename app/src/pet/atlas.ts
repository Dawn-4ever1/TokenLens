import type { PetActivity, PetLevel, PetLivePose, PetState } from "../lib/types";
import type { ActivityArt, ActivityClip, PetCharacter, PetTapClip } from "./catalog";

/** Codex sprite atlas rows (v1: 0..8, v2: 0..10, optional sleep row: 11). */
export const ATLAS_ROW = {
  idle: 0,
  runningRight: 1,
  runningLeft: 2,
  waving: 3,
  jumping: 4,
  failed: 5,
  waiting: 6,
  running: 7,
  review: 8,
  lookA: 9,
  lookB: 10,
  sleeping: 11,
} as const;

export interface AtlasSpec {
  activities?: ActivityArt;
  tapClips?: readonly PetTapClip[];
  frameCounts?: readonly number[];
  version: 1 | 2;
  columns: number;
  rows: number;
  cellWidth: number;
  cellHeight: number;
  hasSleepRow: boolean;
}

export interface SpriteRect {
  sx: number;
  sy: number;
  sw: number;
  sh: number;
}

export interface RowAnimationSpec {
  row: number;
  /** Whether this state plays a finite animation burst when entered/updated. */
  animated: boolean;
  /** Target frames per second during active burst (0 when static). */
  fps: number;
  /** Burst duration in milliseconds before settling to 0 fps; null if static. */
  burstMs: number | null;
  /** Frame column drawn when settled at 0 fps. */
  settledFrame: number;
  /** Whether idle blink timer (every 8-14 s for 0.5 s) should run when settled. */
  allowIdleBlink: boolean;
}

export function detectAtlasSpec(
  character: Pick<PetCharacter, "spriteVersionNumber" | "columns" | "rows" | "cellWidth" | "cellHeight" | "hasSleepRow" | "tapClips" | "frameCounts" | "activities">,
  naturalWidth?: number,
  naturalHeight?: number,
): AtlasSpec {
  const columns = character.columns > 0 ? character.columns : 8;
  let version: 1 | 2 = character.spriteVersionNumber === 2 ? 2 : 1;
  let cellWidth = character.cellWidth > 0 ? character.cellWidth : 192;
  let cellHeight = character.cellHeight > 0 ? character.cellHeight : 208;
  let rows = character.rows > 0 ? character.rows : version === 2 ? (character.hasSleepRow ? 12 : 11) : 9;

  if (naturalWidth && naturalHeight && naturalWidth > 0 && naturalHeight > 0) {
    cellWidth = Math.round(naturalWidth / columns);
    const inferredRows = Math.round(naturalHeight / cellHeight);
    if (inferredRows === 9 || inferredRows === 11 || inferredRows === 12) {
      rows = inferredRows;
      if (inferredRows >= 11) version = 2;
    } else if (rows > 0) {
      cellHeight = Math.round(naturalHeight / rows);
    }
  }

  const hasSleepRow = Boolean(character.hasSleepRow || rows >= 12);
  return { version, columns, rows, cellWidth, cellHeight, hasSleepRow, ...(character.activities ? { activities: character.activities } : {}), ...(character.tapClips?.length ? { tapClips: character.tapClips } : {}), ...(character.frameCounts ? { frameCounts: character.frameCounts } : {}) };
}

const STATE_MAP: Record<PetState, [row: number, fps: number, burstMs: number | null, blink?: boolean]> = {
  attention: [ATLAS_ROW.waiting, 8, 2400],
  exhausted: [ATLAS_ROW.failed, 8, 2000],
  paused: [ATLAS_ROW.idle, 0, null],
  celebrating: [ATLAS_ROW.jumping, 10, 2200],
  thinking: [ATLAS_ROW.review, 8, 3200],
  working: [ATLAS_ROW.running, 8, 3000],
  sleeping: [ATLAS_ROW.idle, 0, null],
  idle: [ATLAS_ROW.idle, 0, null, true],
};

/** Maps a PetSnapshot.state (and optional livePose override) to its atlas row and power-saving playback parameters (Plan §3 & §5). */
export function stateToRow(state: PetState, spec: AtlasSpec, livePose?: PetLivePose | null): RowAnimationSpec {
  if (livePose === "waiting") {
    return { row: ATLAS_ROW.waiting, animated: true, fps: 8, burstMs: 2400, settledFrame: 0, allowIdleBlink: false };
  }
  if (livePose === "error") {
    return { row: ATLAS_ROW.failed, animated: true, fps: 8, burstMs: 2000, settledFrame: 0, allowIdleBlink: false };
  }
  const [baseRow, fps, burstMs, blink] = STATE_MAP[state] ?? STATE_MAP.idle;
  const row = state === "sleeping" && spec.hasSleepRow && spec.rows > ATLAS_ROW.sleeping ? ATLAS_ROW.sleeping : baseRow;
  return { row, animated: fps > 0, fps, burstMs, settledFrame: 0, allowIdleBlink: Boolean(blink) };
}

export function rowFrameCount(spec: AtlasSpec, row: number): number {
  return spec.frameCounts?.[row] ?? spec.columns;
}

export function frameRect(spec: AtlasSpec, row: number, col: number): SpriteRect {
  const safeRow = Math.max(0, Math.min(spec.rows - 1, Math.floor(row)));
  const count = rowFrameCount(spec, safeRow);
  const safeCol = ((Math.floor(col) % count) + count) % count;
  return {
    sx: safeCol * spec.cellWidth,
    sy: safeRow * spec.cellHeight,
    sw: spec.cellWidth,
    sh: spec.cellHeight,
  };
}

/**
 * Computes one of the 16 gaze frames in rows 9-10 for Codex v2 spritesheets.
 * Returns null for v1 atlases (which only have rows 0-8).
 */
export function lookFrameForVector(dx: number, dy: number, spec: AtlasSpec): { row: number; col: number } | null {
  if (spec.version < 2 || spec.rows < 11) return null;
  if (Math.hypot(dx, dy) < 2) return null;
  const twoPi = Math.PI * 2;
  // Start at straight up and advance clockwise, matching the atlas and Mac renderer.
  const angle = (Math.atan2(dx, -dy) + twoPi) % twoPi;
  const sector = Math.round(angle / (twoPi / 16)) % 16;
  const row = sector < 8 ? ATLAS_ROW.lookA : ATLAS_ROW.lookB;
  const col = sector % 8;
  return col < rowFrameCount(spec, row) ? { row, col } : null;
}

/** Body scale grows from 0.92x at Lv.1 to 1.0x at Lv.2+. */
export function levelBodyScale(level: PetLevel): number {
  return level <= 1 ? 0.92 : 1;
}

/** A level-five atlas has the same rows and columns as its base art. */
export function petSpriteUrl(character: PetCharacter, level: PetLevel): string {
  return (level === 5 && character.crownSpritesheetUrl) || character.spritesheetUrl;
}

export function loadImage(url: string): Promise<HTMLImageElement | null> {
  return new Promise((resolve) => {
    const image = new Image();
    image.decoding = "async";
    image.onerror = () => resolve(null);
    image.onload = () => {
      if (typeof image.decode === "function") void image.decode().then(() => resolve(image), () => resolve(null));
      else resolve(image);
    };
    image.src = url;
  });
}

export async function loadPetSprite(character: PetCharacter, url: string) {
  if (url === character.crownSpritesheetUrl) {
    const image = await loadImage(url);
    if (image?.naturalWidth === character.columns * character.cellWidth &&
        image.naturalHeight === character.rows * character.cellHeight) {
      return { image, crowned: true };
    }
  }
  return { image: await loadImage(character.spritesheetUrl), crowned: false };
}

/** Resolve artwork once on a look change, never inside the animation timer. */
export async function loadPetLook(character: PetCharacter, url: string, decorated: boolean) {
  const sprite = await loadPetSprite(character, url);
  if (!decorated || sprite.crowned) return { ...sprite, head: undefined };
  try {
    const { loadHeadArt, drawHead } = await import("./headArt");
    const art = await loadHeadArt(character);
    const head = art ? {
      has: (row: number, col: number) => Boolean(art.rows[row]?.[col]),
      draw: (ctx: CanvasRenderingContext2D, row: number, col: number, level: PetLevel, reduced: boolean) =>
        drawHead(ctx, art, row, col, level, reduced),
    } : undefined;
    return { ...sprite, head };
  } catch {
    return { ...sprite, head: undefined };
  }
}
export type HeadPainter = Awaited<ReturnType<typeof loadPetLook>>["head"];

export interface ActivityPose {
  row: number;
  col: number;
  prop?: PetActivity;
  phase: number;
  nextMs?: number;
}

function fallbackClip(a: PetActivity, spec: AtlasSpec, variant: number): ActivityClip {
  const clips = spec.tapClips;
  if (a === "play" && clips?.length) return { ...clips[variant % clips.length]!, loop: "once" };
  const fallback: Record<PetActivity, [number, number, ActivityClip["loop"]]> = {
    work: [7, 4, "loop"], focus: [8, 3, "breathe"], sit: [0, 1, "breathe"],
    eat: [0, 2, "loop"], drink: [0, 2, "loop"], lie: [5, 2, "breathe"],
    sleep: [spec.hasSleepRow ? 11 : 5, 2, "breathe"], stretch: [4, 4, "once"], yawn: [3, 3, "once"],
    play: [3 + variant % 2, 5, "once"], look: [spec.version === 2 ? 9 : 8, 3, "once"],
  };
  const [row, fps, loop] = fallback[a];
  let frames = rowFrameCount(spec, row);
  if (a === "sit") frames = 1;
  if (a === "eat" || a === "drink" || a === "sleep") frames = 4;
  if (a === "look" && spec.version === 2) frames = spec.columns * 2;
  return { row, frames, fps, loop };
}

/** Elapsed time, rather than a permanent interval, drives a bounded burst. */
export function activityPose(a: PetActivity, spec: AtlasSpec, elapsed: number, variant: number, animate: boolean): ActivityPose {
  const art = spec.activities?.[a];
  const clip = art ?? fallbackClip(a, spec, variant);
  const period = Math.ceil(1000 / Math.min(6, clip.fps));
  const slots = Math.min(clip.frames, Math.floor(4000 / period));
  const pass = slots * period;
  const burst = clip.loop === "loop" ? pass * Math.min(2, Math.floor(4000 / pass)) : pass;
  const cycle = burst + 10000 + variant % 10001;
  const t = clip.loop === "once" ? elapsed : (elapsed + (clip.loop === "breathe" ? burst : 0)) % cycle;
  let step = 0;
  let nextMs;
  if (animate && clip.frames > 1) {
    if (t < burst) {
      step = Math.floor(Math.floor((t % pass) / period) * (clip.frames - 1) / Math.max(1, slots - 1));
      nextMs = period - t % period;
    } else if (clip.loop === "once") step = clip.frames - 1;
    else nextMs = cycle - t;
  }
  const row = !art && (a === "eat" || a === "drink" || a === "sleep") ? clip.row : clip.row + Math.floor(step / spec.columns);
  return { row, col: (step % spec.columns) % rowFrameCount(spec, row), prop: art ? undefined : a, phase: step, nextMs };
}
