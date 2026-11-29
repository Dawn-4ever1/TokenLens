import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";
import {
  LENSY_ANCHORS,
  LENSY_CELL_HEIGHT,
  LENSY_CELL_WIDTH,
  LENSY_COLUMNS,
  LENSY_ROWS,
} from "./characters/lensy.mjs";
import { decodeRgbaPng } from "./deepseek-whale-raster.mjs";

const standalone = fileURLToPath(new URL("./generate-lensy.mjs", import.meta.url));
const shared = fileURLToPath(new URL("./generate.mjs", import.meta.url));
const shippedDir = new URL("../../app/src/assets/pets/own/lensy/", import.meta.url);
const root = mkdtempSync(join(tmpdir(), "tokenlens-lensy-"));

before(() => {
  execFileSync(process.execPath, [standalone, "--out", join(root, "alone1"), "--previews", join(root, "previews1")]);
  execFileSync(process.execPath, [standalone, "--out", join(root, "alone2"), "--previews", join(root, "previews2")]);
  execFileSync(process.execPath, [shared, "--out", join(root, "shared")]);
});
after(() => rmSync(root, { recursive: true, force: true }));

function extractCell(decoded, row, col) {
  const out = Buffer.alloc(LENSY_CELL_WIDTH * LENSY_CELL_HEIGHT * 4);
  for (let y = 0; y < LENSY_CELL_HEIGHT; y++) {
    const src = ((row * LENSY_CELL_HEIGHT + y) * decoded.width + col * LENSY_CELL_WIDTH) * 4;
    decoded.pixels.copy(out, y * LENSY_CELL_WIDTH * 4, src, src + LENSY_CELL_WIDTH * 4);
  }
  return out;
}

function cellDiffRatio(a, b) {
  let diff = 0;
  const total = a.length / 4;
  for (let i = 0; i < a.length; i += 4) {
    if (a[i] !== b[i] || a[i + 1] !== b[i + 1] || a[i + 2] !== b[i + 2] || a[i + 3] !== b[i + 3]) {
      diff += 1;
    }
  }
  return diff / total;
}

function cellBounds(cell) {
  let minX = LENSY_CELL_WIDTH;
  let maxX = -1;
  let minY = LENSY_CELL_HEIGHT;
  let maxY = -1;
  let semiAlpha = 0;
  for (let y = 0; y < LENSY_CELL_HEIGHT; y++) {
    for (let x = 0; x < LENSY_CELL_WIDTH; x++) {
      const a = cell[(y * LENSY_CELL_WIDTH + x) * 4 + 3];
      if (a > 0 && a < 255) semiAlpha += 1;
      if (a > 0) {
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
    }
  }
  return { minX, maxX, minY, maxY, semiAlpha };
}

test("standalone lensy generator is byte-for-byte deterministic and matches shared generator", () => {
  for (const name of ["pet.json", "spritesheet.png"]) {
    const a = readFileSync(join(root, "alone1/own/lensy", name));
    const b = readFileSync(join(root, "alone2/own/lensy", name));
    const c = readFileSync(join(root, "shared/own/lensy", name));
    assert.ok(a.equals(b), `${name} must regenerate byte-for-byte`);
    assert.ok(a.equals(c), `${name} must match generate.mjs output`);
    assert.ok(a.length < 200_000, `${name} exceeds 200 KB (${a.length} bytes)`);
  }
  for (const preview of ["lensy-contact.png", "lensy-states.png"]) {
    const p1 = readFileSync(join(root, "previews1", preview));
    const p2 = readFileSync(join(root, "previews2", preview));
    assert.ok(p1.equals(p2), `${preview} must regenerate byte-for-byte`);
  }
});

test("upgraded lensy atlas uses high-res anti-aliased RGBA, clean margins, anchors and signature palette", () => {
  const manifest = JSON.parse(readFileSync(join(root, "alone1/own/lensy/pet.json"), "utf8"));
  const png = readFileSync(join(root, "alone1/own/lensy/spritesheet.png"));
  const decoded = decodeRgbaPng(png);

  assert.equal(manifest.id, "lensy");
  assert.equal(manifest.displayName, "小镜");
  assert.equal(manifest.spriteVersionNumber, 2);
  assert.equal(manifest.spritesheetPath, "spritesheet.png");
  assert.equal(manifest.tokenlens.sleepRow, 11);
  assert.equal(manifest.tokenlens.pixelArt, false);
  assert.equal(manifest.tokenlens.attribution, undefined);
  assert.deepEqual(manifest.tokenlens.anchors, LENSY_ANCHORS);
  const { hatY, eyeY, neckY } = manifest.tokenlens.anchors;
  assert.ok([hatY, eyeY, neckY].every(Number.isInteger));
  assert.ok(0 < hatY && hatY < eyeY && eyeY < neckY && neckY < 208);

  assert.ok(manifest.cellWidth > 24 && manifest.cellHeight > 26, "native resolution must exceed legacy 24x26");
  assert.equal(manifest.cellWidth * 13, manifest.cellHeight * 12, "cell aspect ratio must stay 12:13");
  assert.deepEqual([decoded.width, decoded.height], [LENSY_CELL_WIDTH * LENSY_COLUMNS, LENSY_CELL_HEIGHT * LENSY_ROWS]);

  // Verify warm amber glass eye, warm cream bezel, matte graphite housing, and smooth AA alpha.
  let amberPixels = 0;
  let creamPixels = 0;
  let graphitePixels = 0;
  let totalSemiAlpha = 0;
  for (let row = 0; row < LENSY_ROWS; row++) {
    for (let col = 0; col < LENSY_COLUMNS; col++) {
      const cell = extractCell(decoded, row, col);
      const b = cellBounds(cell);
      totalSemiAlpha += b.semiAlpha;
      assert.ok(b.minX >= 2 && b.maxX <= LENSY_CELL_WIDTH - 3, `horizontal safe margin on (${col}, ${row}): [${b.minX}, ${b.maxX}]`);
      assert.ok(b.minY >= 2 && b.maxY <= LENSY_CELL_HEIGHT - 3, `vertical safe margin on (${col}, ${row}): [${b.minY}, ${b.maxY}]`);
      if (row === 0 && col === 0) {
        for (let i = 0; i < cell.length; i += 4) {
          const [r, g, bl, a] = [cell[i], cell[i + 1], cell[i + 2], cell[i + 3]];
          if (a < 240) continue;
          if (r > 180 && g > 70 && g < 190 && bl < 120 && r - bl > 90) amberPixels += 1;
          else if (r > 200 && g > 185 && bl > 160) creamPixels += 1;
          else if (r < 75 && g < 70 && bl < 65) graphitePixels += 1;
        }
      }
    }
  }
  assert.ok(amberPixels > 700, `expected strong warm amber glass eye in idle frame, got ${amberPixels}`);
  assert.ok(creamPixels > 300, `expected warm cream bezel in idle frame, got ${creamPixels}`);
  assert.ok(graphitePixels > 1000, `expected matte graphite housing in idle frame, got ${graphitePixels}`);
  assert.ok(totalSemiAlpha > 10_000, `expected smooth anti-aliased alpha edges, got ${totalSemiAlpha}`);

  // Previews match expected layout & light/dark backgrounds.
  const contact = decodeRgbaPng(readFileSync(join(root, "previews1/lensy-contact.png")));
  assert.deepEqual([contact.width, contact.height], [768, 1144]);
  const strip = decodeRgbaPng(readFileSync(join(root, "previews1/lensy-states.png")));
  assert.deepEqual([strip.width, strip.height], [768, 208]);
  assert.equal(strip.pixels.subarray(0, 3).toString("hex"), "f4efe6");
  assert.equal(strip.pixels.subarray(768 * 104 * 4, 768 * 104 * 4 + 3).toString("hex"), "1c1a17");

  // Shipped files match generated output.
  assert.deepEqual(JSON.parse(readFileSync(new URL("pet.json", shippedDir), "utf8")), manifest);
  assert.deepEqual(decodeRgbaPng(readFileSync(new URL("spritesheet.png", shippedDir))), decoded);
});

test("resting, moving, expressive states, blinks, sleep alignment and 16 gazes are visually distinct", () => {
  const decoded = decodeRgbaPng(readFileSync(join(root, "alone1/own/lensy/spritesheet.png")));
  const idle0 = extractCell(decoded, 0, 0);
  const idleBlinkWeb = extractCell(decoded, 0, 2);
  const idleBlinkMac = extractCell(decoded, 0, 6);
  const runRight0 = extractCell(decoded, 1, 0);
  const runLeft0 = extractCell(decoded, 2, 0);
  const wave2 = extractCell(decoded, 3, 2);
  const jumpApex = extractCell(decoded, 4, 3);
  const failed2 = extractCell(decoded, 5, 2);
  const waiting0 = extractCell(decoded, 6, 0);
  const work2 = extractCell(decoded, 7, 2);
  const review3 = extractCell(decoded, 8, 3);
  const sleep0 = extractCell(decoded, 11, 0);
  const sleep3 = extractCell(decoded, 11, 3);
  const sleep4 = extractCell(decoded, 11, 4);

  // Idle blinks for both Web (col 2) and macOS (col 6).
  assert.ok(cellDiffRatio(idle0, idleBlinkWeb) > 0.02, "web idle blink (col 2) must clearly differ from idle col 0");
  assert.ok(cellDiffRatio(idle0, idleBlinkMac) > 0.02, "macOS idle blink (col 6) must clearly differ from idle col 0");

  // Clear resting vs moving separation, and mirrored running directions.
  assert.ok(cellDiffRatio(idle0, runRight0) > 0.10, "running-right must clearly differ from idle");
  assert.ok(cellDiffRatio(idle0, runLeft0) > 0.10, "running-left must clearly differ from idle");
  assert.ok(cellDiffRatio(runLeft0, runRight0) > 0.12, "running-right and running-left must face opposite directions");

  // Key expressive states are all clearly distinct from resting idle.
  for (const [label, cell] of [
    ["waving", wave2],
    ["jumping", jumpApex],
    ["failed", failed2],
    ["waiting", waiting0],
    ["working", work2],
    ["review", review3],
    ["sleeping", sleep0],
  ]) {
    assert.ok(cellDiffRatio(idle0, cell) > 0.08, `${label} must be visually distinct from idle`);
  }

  // Jumping apex lifts noticeably off the ground.
  const idleBounds = cellBounds(idle0);
  const apexBounds = cellBounds(jumpApex);
  assert.ok(apexBounds.maxY <= idleBounds.maxY - 12, "jumping apex must visibly lift off the ground");

  // Sleeping settles lower so host sleepDrop (0.08 * 130 ≈ 10px) keeps sprout/crown seated on head.
  const sleepBounds = cellBounds(sleep0);
  assert.ok(
    sleepBounds.minY >= idleBounds.minY + 6 && sleepBounds.minY <= idleBounds.minY + 14,
    `sleeping head crown should drop ~9-10px to match host sleepDrop (idle minY=${idleBounds.minY}, sleep minY=${sleepBounds.minY})`,
  );

  // Sleeping has distinct breathing frames for both col 3 (tests) and col 4 (macOS).
  assert.ok(cellDiffRatio(sleep0, sleep3) > 0.02, "sleeping col 3 must show breathing change");
  assert.ok(cellDiffRatio(sleep0, sleep4) > 0.02, "sleeping col 4 must show breathing change");

  // All 16 gaze frames are distinct from each other, and UP (row 9 col 0) differs from DOWN (row 10 col 0).
  const gazeHexes = new Set();
  for (const row of [9, 10]) {
    for (let col = 0; col < LENSY_COLUMNS; col++) {
      gazeHexes.add(extractCell(decoded, row, col).toString("hex"));
    }
  }
  assert.equal(gazeHexes.size, 16);
  assert.ok(cellDiffRatio(extractCell(decoded, 9, 0), extractCell(decoded, 10, 0)) > 0.05);
});
