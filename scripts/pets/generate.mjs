import { copyFileSync, existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import deepseekWhale from "./characters/deepseek-whale.mjs";
import lensy from "./characters/lensy.mjs";
import { renderPet, sheet } from "./frames.mjs";
import { indexedPng } from "./png.mjs";

const characters = [lensy, deepseekWhale];

const { values } = parseArgs({
  options: {
    out: { type: "string", default: fileURLToPath(new URL("../../app/src/assets/pets/", import.meta.url)) },
    previews: { type: "string" },
  },
});

for (const character of characters) {
  const { id, group, displayName, description, anchors, attribution } = character;
  const destination = join(values.out, group, id);
  mkdirSync(destination, { recursive: true });

  if (character.customRenderer) {
    const { manifest, spritesheetPng, contactPng, statesPng } = character.customRenderer();
    writeFileSync(join(destination, "pet.json"), JSON.stringify(manifest, null, 2) + "\n");
    writeFileSync(join(destination, manifest.spritesheetPath), spritesheetPng);
    if (values.previews) {
      mkdirSync(values.previews, { recursive: true });
      writeFileSync(join(values.previews, `${id}-contact.png`), contactPng);
      writeFileSync(join(values.previews, `${id}-states.png`), statesPng);
    }
    continue;
  }

  const palette = ["#000000", ...Object.values(character.palette)];
  const { main, sleeping } = renderPet(character);

  const manifest = {
    id, displayName, description, spriteVersionNumber: 2, spritesheetPath: "spritesheet.png",
    // Stored at the logical 24×26 grid: a 1536×2496 sheet decodes to ~15 MB
    // and WebKit's GPU process keeps several copies of it for a pet that is
    // drawn at 96×104. The renderer upscales without smoothing (pixelArt).
    cellWidth: 24, cellHeight: 26,
    // Row 11 holds the sleeping loop. Codex reads only rows 0-10 of a v2
    // atlas; TokenLens's renderer uses the extra row when it is present.
    tokenlens: { sleepRow: 11, pixelArt: true, anchors, ...(attribution ? { attribution } : {}) },
  };
  writeFileSync(join(destination, "pet.json"), JSON.stringify(manifest, null, 2) + "\n");
  writeFileSync(join(destination, manifest.spritesheetPath), indexedPng(sheet([...main, sleeping], 1), palette));

  if (values.previews) {
    mkdirSync(values.previews, { recursive: true });
    writeFileSync(join(values.previews, `${id}-contact.png`), indexedPng(sheet(main, 4), palette));
    // Idle / wave / jump / failed / waiting / working / review / sleeping.
    const strip = [main[0][0], main[3][2], main[4][3], main[5][2], main[6][0], main[7][2], main[8][3], sleeping[0]];
    const previewPalette = [...palette, "#f4efe6", "#1c1a17"];
    const keyStates = sheet([strip, strip], 4, [palette.length, palette.length + 1]);
    writeFileSync(join(values.previews, `${id}-states.png`), indexedPng(keyStates, previewPalette));
  }
}

// Upstream frames are checked in and separately refreshable with import-brand-art.py.
const bundled = fileURLToPath(new URL("../../app/src/assets/pets/", import.meta.url));
if (resolve(values.out) !== resolve(bundled)) {
  for (const [id, sheetName] of [["clawd", "spritesheet.png"], ["codex", "spritesheet.webp"]]) {
    const from = join(bundled, "official", id);
    if (!existsSync(join(from, "pet.json"))) continue;
    const to = join(values.out, "official", id);
    mkdirSync(to, { recursive: true });
    for (const filename of ["pet.json", sheetName]) copyFileSync(join(from, filename), join(to, filename));
  }
}

if (values.previews) {
  const source = join(bundled, "official/clawd");
  if (existsSync(join(source, "pet.json"))) {
    for (const suffix of ["contact", "states"]) {
      const name = `clawd-${suffix}.png`;
      copyFileSync(join(source, "previews", name), join(values.previews, name));
    }
  }
}
