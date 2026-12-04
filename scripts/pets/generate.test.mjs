import { decodeAtlas } from "./webp.mjs";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";
import { inflateSync } from "node:zlib";
import { WHALE_CELL_HEIGHT, WHALE_CELL_WIDTH } from "./characters/deepseek-whale.mjs";
import { LENSY_CELL_HEIGHT, LENSY_CELL_WIDTH } from "./characters/lensy.mjs";
import { decodeRgbaPng } from "./deepseek-whale-raster.mjs";
import { sheet } from "./frames.mjs";
import { indexedPng } from "./png.mjs";

const generator = fileURLToPath(new URL("./generate.mjs", import.meta.url));
const bundled = new URL("../../app/src/assets/pets/", import.meta.url);
const paths = {
  "own/lensy": ["小镜", LENSY_CELL_WIDTH, LENSY_CELL_HEIGHT],
  "official/deepseek-whale": ["DeepSeek 小鲸鱼", WHALE_CELL_WIDTH, WHALE_CELL_HEIGHT],
};
const root = mkdtempSync(join(tmpdir(), "tokenlens-pets-"));

before(() => {
  for (const run of ["first", "second"]) {
    execFileSync(process.execPath, [generator, "--out", join(root, run), "--previews", join(root, run, "previews")]);
  }
});
after(() => rmSync(root, { recursive: true, force: true }));

function decodePng(file) {
  const chunks = new Map();
  assert.equal(file.subarray(0, 8).toString("hex"), "89504e470d0a1a0a");
  for (let offset = 8; offset < file.length;) {
    const length = file.readUInt32BE(offset);
    chunks.set(file.toString("ascii", offset + 4, offset + 8), file.subarray(offset + 8, offset + 8 + length));
    offset += length + 12;
  }
  assert.deepEqual([...chunks.keys()], ["IHDR", "PLTE", "tRNS", "IDAT", "IEND"]);
  const header = chunks.get("IHDR");
  const width = header.readUInt32BE(0);
  const height = header.readUInt32BE(4);
  assert.deepEqual([...header.subarray(8)], [8, 3, 0, 0, 0]);
  assert.deepEqual([...chunks.get("tRNS")], [0]);
  const scanlines = inflateSync(chunks.get("IDAT"));
  const pixels = Buffer.alloc(width * height);
  assert.equal(scanlines.length, (width + 1) * height);
  for (let y = 0; y < height; y++) {
    const start = y * (width + 1);
    assert.equal(scanlines[start], 0);
    scanlines.copy(pixels, y * width, start + 1, start + 1 + width);
  }
  return { width, height, pixels, palette: chunks.get("PLTE") };
}

function generated(relative) {
  const first = readFileSync(join(root, "first", relative));
  const second = readFileSync(join(root, "second", relative));
  assert.ok(first.equals(second), `${relative} must regenerate byte-for-byte`);
  if (relative.startsWith("previews/")) assert.ok(first.length < 200_000, `${relative} exceeds 200 KB`);
  return first;
}

function rgbaCells(png, counts, cellWidth, cellHeight) {
  assert.equal(png.width, cellWidth * 8);
  assert.equal(png.height, cellHeight * counts.length);
  return Array.from({ length: counts.length }, (_, row) =>
    Array.from({ length: 8 }, (_, col) => {
      const sprite = Buffer.alloc(cellWidth * cellHeight * 4);
      let bottom = -1;
      for (let y = 0; y < cellHeight; y++) {
        for (let x = 0; x < cellWidth; x++) {
          const src = ((row * cellHeight + y) * png.width + col * cellWidth + x) * 4;
          const dst = (y * cellWidth + x) * 4;
          const a = png.pixels[src + 3];
          if (x === 0 || x === cellWidth - 1 || y === 0 || y === cellHeight - 1) {
            assert.equal(a, 0, `transparent cell margin at (${col}, ${row}) pixel (${x}, ${y})`);
          }
          if (a > 0) bottom = y;
          sprite[dst] = png.pixels[src];
          sprite[dst + 1] = png.pixels[src + 1];
          sprite[dst + 2] = png.pixels[src + 2];
          sprite[dst + 3] = a;
        }
      }
      if (col >= counts[row]) assert.equal(bottom, -1, `transparent padding at ${col},${row}`);
      else assert.ok(bottom > Math.floor(cellHeight * 0.6), `cell (${col}, ${row}) must be nonempty`);
      return sprite;
    }));
}

for (const [path, [displayName, cellWidth, cellHeight]] of Object.entries(paths)) {
  const id = path.split("/").at(-1);
  const files = ["pet.json", id === "deepseek-whale" ? "spritesheet.webp" : "spritesheet.png"];
  test(`${id}: manifest, 88 standard cells and nine activity rows`, () => {
    const bytes = files.map((name) => generated(`${path}/${name}`));
    const manifest = JSON.parse(bytes[0]);
    const atlas = decodeAtlas(bytes[1]);
    assert.equal(manifest.id, id);
    assert.equal(manifest.displayName, displayName);
    assert.ok(manifest.description.trim());
    assert.equal(manifest.spriteVersionNumber, 2);
    assert.equal(manifest.spritesheetPath, files[1]);
    assert.equal(manifest.tokenlens.sleepRow, 11);
    assert.deepEqual([manifest.cellWidth, manifest.cellHeight], [cellWidth, cellHeight]);
    assert.equal(manifest.tokenlens.pixelArt, false);
    const { hatY, eyeY, neckY } = manifest.tokenlens.anchors;
    assert.ok([hatY, eyeY, neckY].every(Number.isInteger));
    assert.ok(0 < hatY && hatY < eyeY && eyeY < neckY && neckY < 208);
    if (id === "deepseek-whale") assert.deepEqual(manifest.tokenlens.attribution, {
      owner: "Hangzhou DeepSeek Artificial Intelligence Co., Ltd.", product: "DeepSeek", kind: "tribute",
    });
    else assert.equal(manifest.tokenlens.attribution, undefined);
    assert.equal(manifest.rows, 27);
    const counts = Array(manifest.rows).fill(8);
    for (const {row, frames} of Object.values(manifest.tokenlens.activities)) counts[row] = frames;
    for (const {row, frames} of manifest.tokenlens.tapClips) counts[row] = frames;
    const frames = rgbaCells(atlas, counts, cellWidth, cellHeight);
    assert.equal(new Set(frames.slice(9, 11).flat().map((frame) => frame.toString("hex"))).size, 16);
    const sleepFrames = frames[11];
    assert.notDeepEqual(sleepFrames[0], frames[0][0], "sleep is not the open-eyed idle pose");
    assert.notDeepEqual(sleepFrames[0], sleepFrames[3], "sleep has a breathing frame");

    // Check shipped assets too, allowing different zlib builds to encode the
    // same image data differently without failing the stale-art check.
    const shipped = files.map((name) => readFileSync(new URL(`${path}/${name}`, bundled)));
    assert.deepEqual(JSON.parse(shipped[0]), manifest);
    assert.deepEqual(decodeAtlas(shipped[1]), atlas);
  });

  test(`${id}: half-size contact sheet and light/dark state strip`, () => {
    const contact = decodeRgbaPng(generated(`previews/${id}-contact.png`));
    assert.deepEqual([contact.width, contact.height], [768, 1144]);
    const strip = decodeRgbaPng(generated(`previews/${id}-states.png`));
    assert.deepEqual([strip.width, strip.height], [768, 208]);
    const hexAt = (offset) => strip.pixels.subarray(offset, offset + 3).toString("hex");
    assert.equal(hexAt(0), "f4efe6");
    assert.equal(hexAt(768 * 104 * 4), "1c1a17");
  });
}

test("unoccupied slots are entirely transparent", () => {
  const frame = new Uint8Array(24 * 26);
  frame[23 * 24 + 22] = 1;
  const png = decodePng(indexedPng(sheet([[frame, null]], 8), ["#000000", "#ffffff"]));
  assert.equal(png.pixels[23 * 8 * png.width + 22 * 8], 1, "a pixel near the right edge survives scaling");
  for (let y = 0; y < 208; y++) {
    assert.ok(png.pixels.subarray(y * png.width + 192, (y + 1) * png.width).every((index) => index === 0));
  }
});

test("isolated generation includes the two upstream pets byte-for-byte", () => {
  for (const [id, sheet] of [["clawd", "spritesheet.png"], ["codex", "spritesheet.webp"]]) {
    for (const filename of ["pet.json", sheet]) {
      const relative = `official/${id}/${filename}`;
      assert.deepEqual(readFileSync(join(root, "first", relative)), readFileSync(new URL(relative, bundled)));
    }
  }
});
