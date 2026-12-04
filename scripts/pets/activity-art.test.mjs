import { decodeAtlas } from "./webp.mjs";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { decodeRgbaPng } from "./deepseek-whale-raster.mjs";

const bundled = fileURLToPath(new URL("../../app/src/assets/pets/", import.meta.url));
const budgets = {
  "own/lensy": [292966, 1042286],
  "official/deepseek-whale": [229107, 835455],
  "official/clawd": [17661, 31361],
};
const names = ["sleep", "work", "focus", "sit", "lie", "eat", "drink", "stretch", "yawn"];
const loops = ["breathe", "loop", "breathe", "breathe", "breathe", "loop", "loop", "once", "once"];

function tile(atlas, row, index, width, height) {
  const x = (index % 8) * width;
  const y = (row + Math.floor(index / 8)) * height;
  const rows = Array.from({ length: height }, (_, dy) => {
    const start = ((y + dy) * atlas.width + x) * 4;
    return atlas.pixels.subarray(start, start + width * 4);
  });
  return Buffer.concat(rows);
}

for (const [path, sizes] of Object.entries(budgets)) {
  test(`${path} declares playable activities, aligned crowns and transparent padding within the growth limit`, () => {
    const folder = join(bundled, path);
    const cfg = JSON.parse(readFileSync(join(folder, "pet.json")));
    const clawd = cfg.id === "clawd";
    const { activities } = cfg.tokenlens;
    const { cellWidth: w, cellHeight: h } = cfg;
    const [normal, crown] = [cfg.spritesheetPath, "crown.png"].map((file, index) => {
      const png = readFileSync(join(folder, file));
      assert.ok(png.length <= (clawd ? 2 : 1.6) * sizes[index], `${file}: ${png.length} bytes`);
      const img = decodeAtlas(png);
      assert.deepEqual([img.width, img.height], [w * 8, h * cfg.rows]);
      return img;
    });
    assert.equal(cfg.rows, clawd ? 59 : 27);
    if (!clawd) {
      const clips = cfg.tokenlens.tapClips;
      assert.deepEqual(clips.map(c => c.row), [3,20,4,21,22,23,24,25,26]);
      for (const atlas of [normal, crown]) {
        for (let col = 0; col < 8; col++) {
          const glance = tile(atlas, 24, col, w, h);
          if (col < 6) assert.deepEqual(glance, tile(atlas, col < 3 ? 10 : 9, 4, w, h));
          else assert.ok(glance.every(byte => byte === 0));
        }
      }
    }
    assert.equal(cfg.tokenlens.sleepRow, 11);
    assert.deepEqual(Object.keys(activities).sort(), [...names].sort());
    let next = clawd ? 51 : 11;
    for (const [j, key] of names.entries()) {
      const { row, frames, fps, loop, clip } = activities[key];
      assert.equal(loop, loops[j]);
      if (clawd && key === "sit") {
        // Seated part of the meditation clip: skip its first (standing) row.
        const original = cfg.tokenlens.tapClips.find((c) => c.label === "盘腿冥想");
        assert.deepEqual([row, frames, clip], [original.row + 1, original.frames - 8, undefined]);
        assert.equal(fps, 8);
      } else {
        assert.equal(row, next++);
        assert.ok(Number.isInteger(frames) && frames >= 6 && frames <= 8);
        assert.ok(Number.isInteger(fps) && fps > 0 && fps <= 6);
      }
      const distinct = new Set();
      for (let i = 0; i < (clip ? frames : 8); i++) {
        const a = tile(normal, row, i, w, h);
        const b = tile(crown, row, i, w, h);
        if (i >= frames) {
          assert.ok(a.every((n) => !n) && b.every((n) => !n), `${key} padding ${i}`);
          continue;
        }
        distinct.add(createHash("sha256").update(a).digest("hex"));
        let touches = 0;
        for (let offset = 0; offset < b.length; offset += 4) {
          if (a.readUInt32BE(offset) === b.readUInt32BE(offset)) continue;
          if (a[offset + 3] > 128 && b[offset + 3] > 128) touches++;
          if (clawd)
            assert.notEqual(
              a.readUInt32BE(offset),
              0x141413ff,
              `${key} crown overlaps Clawd's eye in frame ${i}`,
            );
        }
        assert.ok(touches >= 2, `${key} ${i} crown must touch the pet`);
        for (const cell of [a, b]) {
          // All newly authored cells and their crowns have a clear perimeter.
          for (let x = 0; x < w; x++) {
            assert.equal(cell[x * 4 + 3], 0);
            assert.equal(cell[((h - 1) * w + x) * 4 + 3], 0);
          }
          for (let y = 0; y < h; y++) {
            assert.equal(cell[y * w * 4 + 3], 0);
            assert.equal(cell[(y * w + w - 1) * 4 + 3], 0);
          }
        }
      }
      assert.ok(distinct.size >= 3, `${key} needs distinct phases`);
    }
  });
}

test("Clawd regeneration from its original rows is idempotent and keeps all nine upstream clips", () => {
  const generator = fileURLToPath(new URL("./generate-clawd-activities.mjs", import.meta.url));
  const out = mkdtempSync(join(tmpdir(), "clawd-activities-"));
  try {
    const shipped = join(bundled, "official/clawd");
    execFileSync(process.execPath, [generator, "--source", shipped, "--out", out]);
    const files = ["pet.json", "spritesheet.png"];
    const first = files.map((file) => readFileSync(join(out, file)));
    execFileSync(process.execPath, [generator, "--source", out, "--out", out]);
    files.forEach((file, i) => assert.ok(readFileSync(join(out, file)).equals(first[i])));
    assert.deepEqual(JSON.parse(first[0]), JSON.parse(readFileSync(join(shipped, "pet.json"))));
    const generated = decodeRgbaPng(first[1]);
    assert.ok(generated.pixels.equals(decodeRgbaPng(readFileSync(join(shipped, files[1]))).pixels));
    const prefix = generated.pixels.subarray(0, 51 * 39 * generated.width * 4);
    assert.equal(
      createHash("sha256").update(prefix).digest("hex"),
      "850a89b5f8801f22ad1ba7f2e314b578f17397d48a5de928cc935ced51ce2fa1",
    );
  } finally {
    rmSync(out, { recursive: true, force: true });
  }
});

test("tap redraws preserve approved rows and expose pink cheeks in both sheets", () => {
  for (const [pet, edited, shy, digest] of [
    ["own/lensy", [20, 21, 23], 21, "054a26571452b0045c12c7ac3bceca25d1630f8e0780541217b30796a17f4068"],
    ["official/deepseek-whale", [22, 26], 26, "a9f035309b9bc3bbf691b13e959952f31bc430fa3d97148c86d3706b97b2d82c"],
  ]) {
    const dir = join(bundled, pet);
    const cfg = JSON.parse(readFileSync(join(dir, "pet.json")));
    for (const name of [cfg.spritesheetPath, "crown.png"]) {
      const sheet = decodeAtlas(readFileSync(join(dir, name)));
      const cell = tile(sheet, shy, 3, cfg.cellWidth, cfg.cellHeight);
      let pink = 0;
      for (let i = 0; i < cell.length; i += 4) {
        if (cell[i] > 225 && cell[i+1] < 160 && cell[i+2] > cell[i+1]+20 && cell[i+3] === 255) pink++;
      }
      assert.ok(pink >= 45, `${pet}/${name}: missing blush in the held pose`);
      if (name === cfg.spritesheetPath) {
        const hash = createHash("sha256");
        const stride = sheet.width * cfg.cellHeight * 4;
        for (let r = 0; r < cfg.rows; r++) {
          if (!edited.includes(r)) hash.update(sheet.pixels.subarray(r * stride, (r + 1) * stride));
        }
        assert.equal(hash.digest("hex"), digest);
      }
    }
  }
});
