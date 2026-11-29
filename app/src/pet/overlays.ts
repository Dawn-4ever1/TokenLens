import type { PetBadges, PetLevel, PetState } from "../lib/types";
import { frameRect, levelBodyScale, type AtlasSpec } from "./atlas";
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
  level: PetLevel;
  badges: PetBadges;
  sparkle: boolean;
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

export function computeCharacterBox(
  width: number,
  height: number,
  level: PetLevel,
  spec: AtlasSpec,
  bottomInset = 6,
  characterHeightRatio = 0.62,
): CharacterBox {
  const scale = levelBodyScale(level);
  const aspect = spec.cellWidth / spec.cellHeight;
  let baseH = Math.max(24, height * characterHeightRatio);
  let baseW = baseH * aspect;
  const maxW = Math.max(24, width * 0.78);
  if (baseW > maxW) {
    baseW = maxW;
    baseH = baseW / aspect;
  }
  const w = baseW * scale;
  const h = baseH * scale;
  return { x: (width - w) / 2, y: height - bottomInset - h, w, h };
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

function poly(ctx: CanvasRenderingContext2D, pts: [number, number][], fill: string, stroke: string, lw: number) {
  ctx.beginPath();
  pts.forEach(([x, y], i) => (i ? ctx.lineTo(x, y) : ctx.moveTo(x, y)));
  ctx.closePath();
  ctx.fillStyle = fill;
  ctx.fill();
  ctx.strokeStyle = stroke;
  ctx.lineWidth = lw;
  ctx.stroke();
}

export function drawPetFrame(params: PetRenderParams): CharacterBox {
  const { ctx, width, height, image, character, spec, row, col, state, level, badges, sparkle, bottomInset = 6, characterHeightRatio = 0.62, previewCenter } = params;
  ctx.clearRect(0, 0, width, height);
  const box = computeCharacterBox(width, height, level, spec, bottomInset, characterHeightRatio);
  if (previewCenter) {
    box.x = width / 2 - box.w * previewCenter.x;
    box.y = height / 2 - box.h * previewCenter.y;
  }
  const u = box.w / 96;
  const cx = box.x + box.w / 2;

  // Lv.5 golden halo glow behind the character.
  if (level >= 5) {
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

  if (image && image.complete && image.naturalWidth > 0) {
    const r = frameRect(spec, row, col);
    ctx.imageSmoothingEnabled = !character.pixelArt;
    ctx.drawImage(image, r.sx, r.sy, r.sw, r.sh, box.x, box.y, box.w, box.h);
  } else {
    disc(ctx, cx, box.y + box.h * 0.56, box.w * 0.28, "rgba(229,129,63,.35)");
  }

  ctx.save();
  ctx.lineCap = "round";
  ctx.lineJoin = "round";

  // Stage accessories: Lv.2 sprout, Lv.3 scarf, Lv.4 glasses, Lv.5 crown + glow.
  const sleepDrop = state === "sleeping" && spec.hasSleepRow ? 0.08 : 0;
  const headAnchor = { x: character.anchors.headTop.x, y: character.anchors.headTop.y + sleepDrop };
  if (level === 2) {
    const p = ptOf(box, headAnchor);
    ctx.beginPath();
    ctx.moveTo(p.x, p.y + 4 * u);
    ctx.quadraticCurveTo(p.x - u, p.y - 5 * u, p.x, p.y - 11 * u);
    ctx.strokeStyle = "#2b4d25";
    ctx.lineWidth = Math.max(2, 3.2 * u);
    ctx.stroke();
    ctx.strokeStyle = "#62b554";
    ctx.lineWidth = Math.max(1.2, 1.8 * u);
    ctx.stroke();
    for (const d of [-1, 1]) {
      ctx.beginPath();
      ctx.moveTo(p.x, p.y - 8 * u);
      ctx.quadraticCurveTo(p.x + d * 10 * u, p.y - 16 * u, p.x + d * 12 * u, p.y - 7 * u);
      ctx.quadraticCurveTo(p.x + d * 5 * u, p.y - 4 * u, p.x, p.y - 8 * u);
      ctx.fillStyle = "#5cbf4e";
      ctx.fill();
      ctx.strokeStyle = "#254a20";
      ctx.lineWidth = Math.max(1, 1.4 * u);
      ctx.stroke();
    }
  } else if (level === 3) {
    const p = ptOf(box, character.anchors.neck);
    const w = 44 * u;
    const h = 9 * u;
    const y = p.y - h / 2;
    const lw = Math.max(1, 1.4 * u);
    poly(ctx, [[p.x + 8 * u, y + h - 2 * u], [p.x + 17 * u, y + h - u], [p.x + 14 * u, y + h + 13 * u], [p.x + 6 * u, y + h + 11 * u]], "#c84630", "#5c1b10", lw);
    poly(ctx, [[p.x - w / 2, y], [p.x + w / 2, y], [p.x + w / 2, y + h], [p.x - w / 2, y + h]], "#e0583c", "#5c1b10", lw);
    ctx.fillStyle = "#f9d69b";
    ctx.fillRect(p.x - 10 * u, y + 1.5 * u, 4 * u, h - 3 * u);
    ctx.fillRect(p.x + 8 * u, y + h + 5 * u, 7 * u, 2.5 * u);
  } else if (level === 4) {
    const p = ptOf(box, character.anchors.eyes);
    const r = 9 * u;
    const gap = 11.5 * u;
    for (const ex of [p.x - gap, p.x + gap]) {
      disc(ctx, ex, p.y, r, "rgba(235,248,255,.28)", "#26201b", Math.max(1.5, 2.2 * u));
      disc(ctx, ex - 3 * u, p.y - 3 * u, 2 * u, "rgba(255,255,255,.72)");
    }
    ctx.strokeStyle = "#26201b";
    ctx.lineWidth = Math.max(1.5, 2 * u);
    ctx.beginPath();
    ctx.moveTo(p.x - gap + r, p.y);
    ctx.lineTo(p.x + gap - r, p.y);
    ctx.stroke();
  } else if (level >= 5) {
    const p = ptOf(box, headAnchor);
    const by = p.y + 3 * u;
    poly(
      ctx,
      [
        [p.x - 14 * u, by],
        [p.x - 16 * u, by - 12 * u],
        [p.x - 6 * u, by - 6 * u],
        [p.x, by - 16 * u],
        [p.x + 6 * u, by - 6 * u],
        [p.x + 16 * u, by - 12 * u],
        [p.x + 14 * u, by],
      ],
      "#f5bd38",
      "#7a4f0a",
      Math.max(1.2, 1.6 * u),
    );
    disc(ctx, p.x, by - 4.5 * u, 2.2 * u, "#fff5d6");
  }

  // Right overlay: Zzz (sleeping) or sweat (quotaWarn / exhausted).
  const rp = ptOf(box, character.anchors.badgeRight);
  if (state === "sleeping") {
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    for (const [ch, dx, dy, sz] of [["z", -4, 4, 11], ["Z", 6, -6, 14]] as const) {
      ctx.font = `700 ${Math.round(sz * u)}px -apple-system,sans-serif`;
      ctx.strokeStyle = "#1f1b18";
      ctx.lineWidth = Math.max(2.2, 3 * u);
      ctx.strokeText(ch, rp.x + dx * u, rp.y + dy * u);
      ctx.fillStyle = "#f7f2e7";
      ctx.fillText(ch, rp.x + dx * u, rp.y + dy * u);
    }
  } else if (badges.quotaWarn || state === "exhausted") {
    const sx = rp.x + 2 * u;
    const sy = rp.y + 4 * u;
    ctx.beginPath();
    ctx.moveTo(sx, sy - 9 * u);
    ctx.bezierCurveTo(sx + 7 * u, sy, sx + 7 * u, sy + 8 * u, sx, sy + 8 * u);
    ctx.bezierCurveTo(sx - 7 * u, sy + 8 * u, sx - 7 * u, sy, sx, sy - 9 * u);
    ctx.fillStyle = "#52b6f5";
    ctx.fill();
    ctx.strokeStyle = "#194366";
    ctx.lineWidth = Math.max(1.2, 1.5 * u);
    ctx.stroke();
    disc(ctx, sx - 2 * u, sy + 2 * u, 1.8 * u, "#e8f7ff");
  }

  // Left overlay: paused or offline badge.
  const lp = ptOf(box, character.anchors.badgeLeft);
  if (badges.paused || state === "paused") {
    disc(ctx, lp.x, lp.y, 9.5 * u, "#2b2622", "#f6f1e7", Math.max(1.2, 1.5 * u));
    ctx.fillStyle = "#f6f1e7";
    ctx.fillRect(lp.x - 3.6 * u, lp.y - 4.2 * u, 2.5 * u, 8.4 * u);
    ctx.fillRect(lp.x + 1.1 * u, lp.y - 4.2 * u, 2.5 * u, 8.4 * u);
  } else if (badges.offline) {
    disc(ctx, lp.x, lp.y, 9.5 * u, "#3c2a14", "#f3b04c", Math.max(1.2, 1.6 * u));
    ctx.strokeStyle = "#f3b04c";
    ctx.lineWidth = Math.max(1.4, 1.8 * u);
    ctx.beginPath();
    ctx.arc(lp.x, lp.y, 4 * u, 0, TAU);
    ctx.moveTo(lp.x - 5 * u, lp.y + 5 * u);
    ctx.lineTo(lp.x + 5 * u, lp.y - 5 * u);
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
