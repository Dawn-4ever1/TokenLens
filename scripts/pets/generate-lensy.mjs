// Standalone deterministic generator for the upgraded 小镜 (lensy) pet assets.
// Usage:
//   node scripts/pets/generate-lensy.mjs
//   node scripts/pets/generate-lensy.mjs --out <dir> --previews <dir>
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import lensy, { generateLensyAssets } from "./characters/lensy.mjs";

const { values } = parseArgs({
  options: {
    out: { type: "string", default: fileURLToPath(new URL("../../app/src/assets/pets/", import.meta.url)) },
    previews: { type: "string" },
  },
});

const { manifest, spritesheetPng, contactPng, statesPng } = generateLensyAssets();
const destination = join(values.out, lensy.group, lensy.id);
mkdirSync(destination, { recursive: true });
writeFileSync(join(destination, "pet.json"), JSON.stringify(manifest, null, 2) + "\n");
writeFileSync(join(destination, manifest.spritesheetPath), spritesheetPng);

if (values.previews) {
  mkdirSync(values.previews, { recursive: true });
  writeFileSync(join(values.previews, `${lensy.id}-contact.png`), contactPng);
  writeFileSync(join(values.previews, `${lensy.id}-states.png`), statesPng);
}
