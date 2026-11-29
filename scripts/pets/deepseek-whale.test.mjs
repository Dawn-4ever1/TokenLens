import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";
import {
  WHALE_CELL_HEIGHT,
  WHALE_CELL_WIDTH,
  WHALE_COLUMNS,
  WHALE_PROVENANCE,
  WHALE_ROWS,
} from "./characters/deepseek-whale.mjs";
import { decodeRgbaPng } from "./deepseek-whale-raster.mjs";

const standalone = fileURLToPath(new URL("./generate-deepseek-whale.mjs", import.meta.url));
const shared = fileURLToPath(new URL("./generate.mjs", import.meta.url));
const shippedDir = new URL("../../app/src/assets/pets/official/deepseek-whale/", import.meta.url);
const root = mkdtempSync(join(tmpdir(), "tokenlens-whale-"));

before(() => {
  execFileSync(process.execPath, [standalone, "--out", join(root, "alone1"), "--previews", join(root, "previews1")]);
  execFileSync(process.execPath, [standalone, "--out", join(root, "alone2"), "--previews", join(root, "previews2")]);
  execFileSync(process.execPath, [shared, "--out", join(root, "shared")]);
});
after(() => rmSync(root, { recursive: true, force: true }));

function extractCell(decoded, row, col) {
  const out = Buffer.alloc(WHALE_CELL_WIDTH * WHALE_CELL_HEIGHT * 4);
  for (let y = 0; y < WHALE_CELL_HEIGHT; y++) {
    const src = ((row * WHALE_CELL_HEIGHT + y) * decoded.width + col * WHALE_CELL_WIDTH) * 4;
    decoded.pixels.copy(out, y * WHALE_CELL_WIDTH * 4, src, src + WHALE_CELL_WIDTH * 4);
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
  let minX = WHALE_CELL_WIDTH;
  let maxX = -1;
  let minY = WHALE_CELL_HEIGHT;
  let maxY = -1;
  let semiAlpha = 0;
  for (let y = 0; y < WHALE_CELL_HEIGHT; y++) {
    for (let x = 0; x < WHALE_CELL_WIDTH; x++) {
      const a = cell[(y * WHALE_CELL_WIDTH + x) * 4 + 3];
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

test("standalone whale generator is byte-for-byte deterministic and matches shared generator", () => {
  for (const name of ["pet.json", "spritesheet.png"]) {
    const a = readFileSync(join(root, "alone1/official/deepseek-whale", name));
    const b = readFileSync(join(root, "alone2/official/deepseek-whale", name));
    const c = readFileSync(join(root, "shared/official/deepseek-whale", name));
    assert.ok(a.equals(b), `${name} must regenerate byte-for-byte`);
    assert.ok(a.equals(c), `${name} must match generate.mjs output`);
    assert.ok(a.length < 200_000, `${name} exceeds 200 KB (${a.length} bytes)`);
  }
  for (const preview of ["deepseek-whale-contact.png", "deepseek-whale-states.png"]) {
    const p1 = readFileSync(join(root, "previews1", preview));
    const p2 = readFileSync(join(root, "previews2", preview));
    assert.ok(p1.equals(p2), `${preview} must regenerate byte-for-byte`);
  }
});

test("upgraded DeepSeek whale atlas uses high-res anti-aliased RGBA, clean margins and brand palette", () => {
  const manifest = JSON.parse(readFileSync(join(root, "alone1/official/deepseek-whale/pet.json"), "utf8"));
  const png = readFileSync(join(root, "alone1/official/deepseek-whale/spritesheet.png"));
  const decoded = decodeRgbaPng(png);

  assert.equal(manifest.id, "deepseek-whale");
  assert.equal(manifest.spriteVersionNumber, 2);
  assert.equal(manifest.tokenlens.sleepRow, 11);
  assert.equal(manifest.tokenlens.pixelArt, false);
  assert.ok(manifest.cellWidth > 24 && manifest.cellHeight > 26, "native resolution must exceed legacy 24x26");
  assert.equal(manifest.cellWidth * 13, manifest.cellHeight * 12, "cell aspect ratio must stay 12:13");
  assert.deepEqual([decoded.width, decoded.height], [WHALE_CELL_WIDTH * WHALE_COLUMNS, WHALE_CELL_HEIGHT * WHALE_ROWS]);

  // Verify DeepSeek primary brand blue (#4D6BFE) is present and anti-aliased partial-alpha edges exist.
  let brandBluePixels = 0;
  let totalSemiAlpha = 0;
  for (let row = 0; row < WHALE_ROWS; row++) {
    for (let col = 0; col < WHALE_COLUMNS; col++) {
      const cell = extractCell(decoded, row, col);
      const b = cellBounds(cell);
      totalSemiAlpha += b.semiAlpha;
      assert.ok(b.minX >= 2 && b.maxX <= WHALE_CELL_WIDTH - 3, `horizontal safe margin on (${col}, ${row})`);
      assert.ok(b.minY >= 2 && b.maxY <= WHALE_CELL_HEIGHT - 3, `vertical safe margin on (${col}, ${row})`);
      if (row === 0 && col === 0) {
        for (let i = 0; i < cell.length; i += 4) {
          if (cell[i] === 0x4d && cell[i + 1] === 0x6b && cell[i + 2] === 0xfe && cell[i + 3] === 255) {
            brandBluePixels += 1;
          }
        }
      }
    }
  }
  assert.ok(brandBluePixels > 1000, `expected DeepSeek #4D6BFE fill in idle frame, got ${brandBluePixels}`);
  assert.ok(totalSemiAlpha > 10_000, `expected smooth anti-aliased alpha edges, got ${totalSemiAlpha}`);
  assert.match(WHALE_PROVENANCE.primaryReference, /github\.com\/deepseek-ai\/DeepSeek-V2\/blob\/main\/figures\/logo\.svg/);
  assert.match(WHALE_PROVENANCE.referencedBy, /github\.com\/deepseek-ai\/DeepSeek-R1/);

  // Shipped files match generated output.
  assert.deepEqual(JSON.parse(readFileSync(new URL("pet.json", shippedDir), "utf8")), manifest);
  assert.deepEqual(decodeRgbaPng(readFileSync(new URL("spritesheet.png", shippedDir))), decoded);
});

test("resting, moving, expressive states, blinks and 16 gazes are visually distinct", () => {
  const decoded = decodeRgbaPng(readFileSync(join(root, "alone1/official/deepseek-whale/spritesheet.png")));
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
  assert.ok(cellDiffRatio(idle0, idleBlinkWeb) > 0.005, "web idle blink (col 2) must differ from idle col 0");
  assert.ok(cellDiffRatio(idle0, idleBlinkMac) > 0.005, "macOS idle blink (col 6) must differ from idle col 0");

  // Clear resting vs moving separation, and mirrored swimming directions.
  assert.ok(cellDiffRatio(idle0, runLeft0) > 0.12, "running-left must clearly differ from idle");
  assert.ok(cellDiffRatio(idle0, runRight0) > 0.12, "running-right must clearly differ from idle");
  assert.ok(cellDiffRatio(runLeft0, runRight0) > 0.25, "running-right and running-left must face opposite directions");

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

  // Jumping apex actually lifts significantly higher than grounded idle.
  const idleBounds = cellBounds(idle0);
  const apexBounds = cellBounds(jumpApex);
  assert.ok(apexBounds.maxY <= idleBounds.maxY - 12, "jumping apex must visibly lift off the ground");

  // Sleeping has distinct breathing frames for both col 3 (tests) and col 4 (macOS).
  assert.ok(cellDiffRatio(sleep0, sleep3) > 0.02, "sleeping col 3 must show breathing change");
  assert.ok(cellDiffRatio(sleep0, sleep4) > 0.02, "sleeping col 4 must show breathing change");

  // All 16 gaze frames are distinct from each other.
  const gazeHexes = new Set();
  for (const row of [9, 10]) {
    for (let col = 0; col < WHALE_COLUMNS; col++) {
      gazeHexes.add(extractCell(decoded, row, col).toString("hex"));
    }
  }
  assert.equal(gazeHexes.size, 16);
});
