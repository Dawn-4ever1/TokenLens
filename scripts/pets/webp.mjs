// Authoring tools only. The desktop app reads prebuilt assets.
import { execFileSync } from "node:child_process";
import { decodeRgbaPng } from "./deepseek-whale-raster.mjs";

const options = input => ({input, maxBuffer: 32 * 1024 * 1024});

export function losslessWebp(png) {
  return execFileSync("cwebp", ["-quiet", "-exact", "-lossless", "-m", "6", "-o", "-", "--", "-"], options(png));
}

export function decodeAtlas(bytes) {
  const png = bytes.toString("ascii", 8, 12) === "WEBP"
    ? execFileSync("dwebp", ["-quiet", "-o", "-", "--", "-"], options(bytes))
    : bytes;
  return decodeRgbaPng(png);
}
