import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../../app/src/assets/pets/", import.meta.url));
const files = ["growth/hd.png", "growth/pixel.png"];
for (const source of ["own", "official"]) {
  for (const folder of readdirSync(join(root, source), { withFileTypes: true })) {
    if (folder.isDirectory()) files.push(source + "/" + folder.name + "/anchors.json");
  }
}

test("each authored frame has a finite fitted head contact and both sticker strips fit the resource budget", () => {
  let bytes = 0;
  for (const name of files) {
    const data = readFileSync(join(root, name));
    bytes += data.length;
    if (name.endsWith(".png")) {
      assert.deepEqual([data.readUInt32BE(16), data.readUInt32BE(20)], name.includes("pixel") ? [18, 80] : [60, 240]);
      continue;
    }
    const cfg = JSON.parse(readFileSync(join(root, name.replace("anchors.json", "pet.json"))));
    const rows = JSON.parse(data);
    const columns = cfg.columns ?? 8;
    const counts = Array.from(cfg.tokenlens.frameCounts ?? Array(cfg.rows).fill(columns));
    for (const {clip, row, frames} of Object.values(cfg.tokenlens.activities ?? {})) {
      if (!clip) for (let i = 0; i < frames; i += columns) counts[row + i / columns] = Math.min(columns, frames-i);
    }
    for (const clip of cfg.tokenlens.tapClips ?? []) {
      if (["lensy", "deepseek-whale"].includes(cfg.id)) counts[clip.row] = clip.frames;
    }
    assert.deepEqual(rows.map(r => r.length), counts);
    for (const [x,y,angle,w,h] of rows.flat()) {
      assert.ok(x >= 0 && x <= cfg.cellWidth && y >= 0 && y <= cfg.cellHeight);
      assert.ok(Number.isFinite(angle) && w > 0 && h > 0);
    }
  }
  assert.ok(bytes <= 300_000);
});

const python = process.env.PYTHON ?? "python3";
const pillow = spawnSync(python, ["-c", "from PIL import Image"]).status === 0;
test("regenerating fitted anchors and stickers reproduces every shipped byte", { skip: !pillow && "authoring test requires Pillow" }, () => {
  const out = mkdtempSync(join(tmpdir(), "growth-art-"));
  try {
    const script = name => fileURLToPath(new URL(name, import.meta.url));
    execFileSync(python, [script("generate-crowns.py"), "--anchors-only", "--out", out]);
    execFileSync(python, [script("generate-growth.py"), "--out", join(out, "growth")]);
    for (const file of files) assert.ok(readFileSync(join(out,file)).equals(readFileSync(join(root,file))), file);
  } finally { rmSync(out, { recursive: true, force: true }); }
});
