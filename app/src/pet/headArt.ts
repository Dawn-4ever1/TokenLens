import type { PetLevel } from "../lib/types";
import hd from "../assets/pets/growth/hd.png?no-inline";
import pixel from "../assets/pets/growth/pixel.png?no-inline";
import type { PetCharacter } from "./manifest";
import { loadImage } from "./atlas";

export type HeadAnchors = ([number, number, number, number, number] | null)[][];
export type HeadArt = Awaited<ReturnType<typeof loadHeadArt>>;
const anchors = import.meta.glob<HeadAnchors>("../assets/pets/{own,official}/*/anchors.json", { import: "default" });
const stickers = new Map<string, ReturnType<typeof loadImage>>();

export async function loadHeadArt(character: PetCharacter) {
  const url = character.pixelArt ? pixel : hd;
  if (!stickers.has(url)) stickers.set(url, loadImage(url));
  const [sheet, rows] = await Promise.all([stickers.get(url), character.headAnchors ?? anchors[character.headAnchorPath ?? ""]?.()]);
  if (!sheet || !rows) return;
  return { sheet, rows, pixel: Boolean(character.pixelArt) };
}

type Prior = { art: HeadArt; row: number; col: number; x: number; angle: number };
const prior = new WeakMap<CanvasRenderingContext2D, Prior>();

/** Called only inside an existing sprite draw. A repeated static frame keeps its angle. */
export function drawHead(ctx: CanvasRenderingContext2D, art: NonNullable<HeadArt>, row: number, col: number,
  level: PetLevel, reduced: boolean) {
  const anchor = art.rows[row]?.[col];
  if (!anchor) return;
  const [x, y, angle, w, h] = anchor;
  const last = prior.get(ctx);
  const dx = last?.art === art ? (x - last.x) / w : 0;
  const swing = reduced || level !== 3 ? 0 : last?.art === art && last.row === row && last.col === col
    ? last.angle : Math.max(-8, Math.min(8, -dx * 32 + 4 * Math.sin(col * Math.PI / 4))) * Math.PI / 180;
  prior.set(ctx, { art, row, col, x, angle: swing });
  // Upright pixel stickers sit on whole cells so they share the sprite's grid.
  const snap = art.pixel && angle === 0;
  ctx.translate(snap ? Math.round(x) : x, snap ? Math.round(y) : y);
  ctx.rotate(angle);
  const tileHeight = art.sheet.naturalHeight / 5;
  const tile = (i: number) => ctx.drawImage(art.sheet, 0, tileHeight * i, art.sheet.naturalWidth, tileHeight,
    -0.75 * w, -1.25 * h, 1.5 * w, 2 * h);
  if (level === 3) {
    tile(1);
    ctx.rotate(swing);
    tile(2);
  } else tile(level === 2 ? 0 : level === 4 ? 3 : 4);
}
