// Standalone deterministic generator for the upgraded DeepSeek whale pet assets.
// Usage:
//   node scripts/pets/generate-deepseek-whale.mjs
//   node scripts/pets/generate-deepseek-whale.mjs --out <dir> --previews <dir>
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import deepseekWhale, { generateWhaleAssets } from "./characters/deepseek-whale.mjs";

const { values } = parseArgs({
  options: {
    out: { type: "string", default: fileURLToPath(new URL("../../app/src/assets/pets/", import.meta.url)) },
    previews: { type: "string" },
  },
});

const { manifest, spritesheetPng, contactPng, statesPng } = generateWhaleAssets();
const destination = join(values.out, deepseekWhale.group, deepseekWhale.id);
mkdirSync(destination, { recursive: true });
writeFileSync(join(destination, "pet.json"), JSON.stringify(manifest, null, 2) + "\n");
writeFileSync(join(destination, manifest.spritesheetPath), spritesheetPng);

if (values.previews) {
  mkdirSync(values.previews, { recursive: true });
  writeFileSync(join(values.previews, `${deepseekWhale.id}-contact.png`), contactPng);
  writeFileSync(join(values.previews, `${deepseekWhale.id}-states.png`), statesPng);
}
