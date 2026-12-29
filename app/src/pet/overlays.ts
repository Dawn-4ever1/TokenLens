import type { PetActivity, PetBadges, PetLevel, PetLiveCounts, PetLivePose, PetState } from "../lib/types";
import { type ActivityPose, frameRect, levelBodyScale, type AtlasSpec } from "./atlas";
import type { PetCharacter } from "./catalog";

export interface PetRenderParams {
  ctx: CanvasRenderingContext2D;
  width: number;
  height: number;
  image: HTMLImageElement | null;
  character: PetCharacter;
  spec: AtlasSpec;
  row: number;
  col: number;
  state: PetState;
  livePose?: PetLivePose | null;
  liveCounts?: PetLiveCounts;
  hasSubagents?: boolean;
  level: PetLevel;
  growthDecorations?: boolean;
  head?: import("./atlas").HeadPainter;
  reducedMotion?: boolean;
  badges: PetBadges;
  sparkle: boolean;
  pose?: ActivityPose;
  hasActivity?: boolean;
  bottomInset?: number;
  characterHeightRatio?: number;
  /** Stable paint center of the neutral frame, normalized within its cell. */
  previewCenter?: SpriteCenter;
}

export interface SpriteCenter { x: number; y: number }

export interface CharacterBox {
  x: number;
  y: number;
  w: number;
  h: number;
}

// These side gutters are outside the entire atlas cell, including moving poses.
const GUTTER_RATIO = 0.17;

export function computeCharacterBox(
  width: number,
  height: number,
  level: PetLevel,
  spec: AtlasSpec,
  bottomInset = 6,
  characterHeightRatio = 0.62,
  previewCenter?: SpriteCenter,
): CharacterBox {
  const scale = levelBodyScale(level);
  const aspect = spec.cellWidth / spec.cellHeight;
  let baseH = Math.max(24, height * characterHeightRatio);
  let baseW = baseH * aspect;
  const centerX = previewCenter?.x ?? 0.5;
  const maxW = (width / 2 - width * GUTTER_RATIO) / Math.max(centerX, 1 - centerX);
  if (baseW > maxW) {
    baseW = maxW;
    baseH = baseW / aspect;
  }
  const w = baseW * scale;
  const h = baseH * scale;
  return {
    x: width / 2 - w * centerX,
    y: previewCenter ? height / 2 - h * previewCenter.y : height - bottomInset - h,
    w,
    h,
  };
}

const ptOf = (b: CharacterBox, p: { x: number; y: number }) => ({ x: b.x + b.w * p.x, y: b.y + b.h * p.y });
const TAU = Math.PI * 2;

/** Measure only the neutral frame so its alignment stays fixed as the sprite moves. */
export function measurePreviewCenter(image: HTMLImageElement, spec: AtlasSpec): SpriteCenter | undefined {
  const { sw, sh } = frameRect(spec, 0, 0);
  const sample = document.createElement("canvas");
  sample.width = sw;
  sample.height = sh;
  const ctx = sample.getContext("2d");
  if (!ctx) return;
  ctx.drawImage(image, 0, 0, sw, sh, 0, 0, sw, sh);
  const { data } = ctx.getImageData(0, 0, sw, sh);
  let left = sw, right = -1, top = sh, bottom = -1;
  for (let y = 0; y < sh; y++) {
    for (let x = 0; x < sw; x++) {
      if (data[(y * sw + x) * 4 + 3]! <= 20) continue;
      left = Math.min(left, x);
      right = Math.max(right, x);
      top = Math.min(top, y);
      bottom = Math.max(bottom, y);
    }
  }
  if (right < 0) return;
  return { x: (left + right + 1) / (2 * sw), y: (top + bottom + 1) / (2 * sh) };
}

function disc(ctx: CanvasRenderingContext2D, x: number, y: number, r: number, fill: string, stroke?: string, lw = 1.5) {
  ctx.beginPath();
  ctx.arc(x, y, r, 0, TAU);
  ctx.fillStyle = fill;
  ctx.fill();
  if (stroke) {
    ctx.strokeStyle = stroke;
    ctx.lineWidth = lw;
    ctx.stroke();
  }
}

type PropPainter = typeof import("./props").drawProp;
let drawProp: PropPainter | undefined;
let loadingProps: Promise<void> | undefined;

/** Authored atlas actions need no vector geometry. Load that layer once, on
 * the first fallback that uses it, then repaint the currently selected frame. */
export function prepareActivityProps(spec: AtlasSpec, a: PetActivity | null | undefined, redraw: () => void) {
  if (!a || spec.activities?.[a] || drawProp || !["work","focus","sit","lie","sleep","eat","drink"].includes(a)) return;
  loadingProps ??= import("./props").then(m => { drawProp = m.drawProp; });
  void loadingProps.then(redraw);
}

export function drawPetFrame(params: PetRenderParams): CharacterBox {
  const { ctx, width, height, image, character, spec, row, col, state, level, growthDecorations = true, badges, sparkle, bottomInset = 6, characterHeightRatio = 0.62, previewCenter } = params;
  ctx.clearRect(0, 0, width, height);
  const box = computeCharacterBox(width, height, level, spec, bottomInset, characterHeightRatio, previewCenter);
  const u = box.w / 96;
  const cx = box.x + box.w / 2;

  // Lv.5 golden halo glow behind the character.
  const source = frameRect(spec, row, col);
  const sourceRow = source.sy / source.sh, sourceCol = source.sx / source.sw;
  if (growthDecorations && level >= 5 && (character.source !== "custom" || params.head?.has(sourceRow, sourceCol))) {
    const gy = box.y + box.h * 0.56;
    const grad = ctx.createRadialGradient(cx, gy, box.w * 0.12, cx, gy, box.w * 0.56);
    grad.addColorStop(0, "rgba(246,198,72,.38)");
    grad.addColorStop(0.65, "rgba(246,198,72,.14)");
    grad.addColorStop(1, "rgba(246,198,72,0)");
    disc(ctx, cx, gy, box.w * 0.56, grad as unknown as string);
  }

  // Ground shadow.
  ctx.fillStyle = "rgba(20,16,12,.16)";
  ctx.beginPath();
  ctx.ellipse(cx, box.y + box.h - 3 * u, box.w * 0.32, Math.max(2.5, 4.5 * u), 0, 0, TAU);
  ctx.fill();

  const pose = params.pose;
  const under = pose?.prop === "sit" || pose?.prop === "lie";
  if (pose && under) drawProp?.(ctx, box, pose, character.anchors.neck.y);
  const nod = pose?.prop === "eat" && pose.phase % 2 === 1 ? 2 * u : 0;
  if (image && image.complete && image.naturalWidth > 0) {
    const r = source;
    ctx.imageSmoothingEnabled = !character.pixelArt;
    ctx.drawImage(image, r.sx, r.sy, r.sw, r.sh, box.x, box.y + nod, box.w, box.h);
    if (growthDecorations && level > 1 && params.head) {
      ctx.save();
      ctx.translate(box.x, box.y + nod);
      ctx.scale(box.w / r.sw, box.h / r.sh);
      params.head.draw(ctx, sourceRow, sourceCol, level, Boolean(params.reducedMotion));
      ctx.restore();
    }
  } else {
    disc(ctx, cx, box.y + box.h * 0.56, box.w * 0.28, "rgba(229,129,63,.35)");
  }

  ctx.save();
  ctx.lineCap = "round";
  ctx.lineJoin = "round";

  if (pose && !under) drawProp?.(ctx, box, pose, character.anchors.neck.y);
  const gutter = width * GUTTER_RATIO;
  const markerU = gutter / 26;
  const rightY = ptOf(box, character.anchors.badgeRight).y;
  const rp = { x: width - gutter / 2, y: rightY };
  const livePose = params.livePose ?? null;
  const liveCounts = params.liveCounts;
  const drawPill = (cxPill: number, cyPill: number, text: string, fill: string, stroke: string, ink: string) => {
    const h = 18 * markerU;
    const w = Math.max(h, (text.length > 1 ? 24 : 18) * markerU);
    const x = cxPill - w / 2;
    const y = cyPill - h / 2;
    const r = h / 2;
    ctx.beginPath();
    ctx.moveTo(x + r, y);
    ctx.arcTo(x + w, y, x + w, y + h, r);
    ctx.arcTo(x + w, y + h, x, y + h, r);
    ctx.arcTo(x, y + h, x, y, r);
    ctx.arcTo(x, y, x + w, y, r);
    ctx.closePath();
    ctx.fillStyle = fill;
    ctx.fill();
    ctx.strokeStyle = stroke;
    ctx.lineWidth = Math.max(1.2, 1.5 * markerU);
    ctx.stroke();
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.font = `700 ${Math.round((text.length > 1 ? 10 : 12) * markerU)}px -apple-system,sans-serif`;
    ctx.fillStyle = ink;
    ctx.fillText(text, cxPill, cyPill + 0.5 * markerU);
  };
  if (livePose === "waiting") {
    const count = liveCounts?.waiting ?? 1;
    drawPill(rp.x, rp.y, count > 1 ? `?${Math.min(count, 9)}` : "?", "#d97706", "#fef3c7", "#fffbeb");
  } else if (livePose === "error") {
    drawPill(rp.x, rp.y, "!", "#dc2626", "#fee2e2", "#fef2f2");
  } else if (liveCounts && (liveCounts.running >= 2 || (liveCounts.running >= 1 && params.hasSubagents))) {
    drawPill(rp.x, rp.y, `×${Math.min(liveCounts.running, 9)}`, "#1e3a5f", "#f6f1e7", "#faf7f2");
  } else if (pose?.prop === "sleep" || (state === "sleeping" && !params.hasActivity)) {
    const drift = pose ? pose.phase % 4 : 0;
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    for (const [ch, dx, dy, sz] of [["z", -3, 4, 10], ["Z", 3, -6, 13]] as const) {
      ctx.font = `700 ${Math.round(sz * markerU)}px -apple-system,sans-serif`;
      ctx.strokeStyle = "#1f1b18";
      ctx.lineWidth = Math.max(2.2, 3 * markerU);
      ctx.strokeText(ch, rp.x + (dx + drift * 0.4) * markerU, rp.y + (dy - drift) * markerU);
      ctx.fillStyle = "#f7f2e7";
      ctx.fillText(ch, rp.x + (dx + drift * 0.4) * markerU, rp.y + (dy - drift) * markerU);
    }
  } else if (badges.quotaWarn || state === "exhausted") {
    const sx = rp.x + 2 * markerU;
    const sy = rp.y + 4 * markerU;
    ctx.beginPath();
    ctx.moveTo(sx, sy - 9 * markerU);
    ctx.bezierCurveTo(sx + 7 * markerU, sy, sx + 7 * markerU, sy + 8 * markerU, sx, sy + 8 * markerU);
    ctx.bezierCurveTo(sx - 7 * markerU, sy + 8 * markerU, sx - 7 * markerU, sy, sx, sy - 9 * markerU);
    ctx.fillStyle = "#52b6f5";
    ctx.fill();
    ctx.strokeStyle = "#194366";
    ctx.lineWidth = Math.max(1.2, 1.5 * markerU);
    ctx.stroke();
    disc(ctx, sx - 2 * markerU, sy + 2 * markerU, 1.8 * markerU, "#e8f7ff");
  }

  // Left overlay: paused or offline badge.
  const lp = { x: gutter / 2, y: ptOf(box, character.anchors.badgeLeft).y };
  if (badges.paused || state === "paused") {
    disc(ctx, lp.x, lp.y, 9.5 * markerU, "#2b2622", "#f6f1e7", Math.max(1.2, 1.5 * markerU));
    ctx.fillStyle = "#f6f1e7";
    ctx.fillRect(lp.x - 3.6 * markerU, lp.y - 4.2 * markerU, 2.5 * markerU, 8.4 * markerU);
    ctx.fillRect(lp.x + 1.1 * markerU, lp.y - 4.2 * markerU, 2.5 * markerU, 8.4 * markerU);
  } else if (badges.offline) {
    disc(ctx, lp.x, lp.y, 9.5 * markerU, "#3c2a14", "#f3b04c", Math.max(1.2, 1.6 * markerU));
    ctx.strokeStyle = "#f3b04c";
    ctx.lineWidth = Math.max(1.4, 1.8 * markerU);
    ctx.beginPath();
    ctx.arc(lp.x, lp.y, 4 * markerU, 0, TAU);
    ctx.moveTo(lp.x - 5 * markerU, lp.y + 5 * markerU);
    ctx.lineTo(lp.x + 5 * markerU, lp.y - 5 * markerU);
    ctx.stroke();
  }

  if (sparkle) {
    for (const [fx, fy, fr] of [[0.25, 0.07, 5.5], [0.75, 0.07, 6.2], [0.5, 0.01, 4.8]] as const) {
      const sx = box.x + box.w * fx;
      const sy = box.y + box.h * fy;
      const r = fr * u;
      ctx.beginPath();
      ctx.moveTo(sx, sy - r);
      ctx.quadraticCurveTo(sx, sy, sx + r, sy);
      ctx.quadraticCurveTo(sx, sy, sx, sy + r);
      ctx.quadraticCurveTo(sx, sy, sx - r, sy);
      ctx.quadraticCurveTo(sx, sy, sx, sy - r);
      ctx.fillStyle = "#ffd95e";
      ctx.fill();
      ctx.strokeStyle = "#8a5a08";
      ctx.lineWidth = Math.max(0.8, u);
      ctx.stroke();
    }
  }
  ctx.restore();
  return box;
}
