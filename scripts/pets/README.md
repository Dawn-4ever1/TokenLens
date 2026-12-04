# Pixel pets

Run from the repository root with Node ≥ 20. Whale art generation uses the libwebp CLI tools `cwebp` and `dwebp` on PATH (encoding and test decoding).

```sh
node scripts/pets/generate.mjs
node scripts/pets/generate.mjs --previews ./pet-previews
node scripts/pets/generate-deepseek-whale.mjs --previews ./pet-previews
node --test scripts/pets/*.test.mjs
```

The generator writes the bundled assets to `app/src/assets/pets`. Handmade
curved characters use anti-aliased RGBA rendering. Clawd's imported 36×39
pixel frames use nearest-neighbour scaling. The Codex robot uses its own
96×104 atlas.
Previews are normalized to 96×104 per cell. Use `--out <directory>` to generate
into an isolated directory instead. The optional contact sheets show the whole
11-row main atlas at half Codex size (768×1144). Each state strip shows 96×104
cells on light (`#f4efe6`) and dark (`#1c1a17`) backgrounds, in this order:
idle, wave, jump, failed, waiting, working, review, sleeping.

## DeepSeek whale visual reference & provenance

`deepseek-whale` (`scripts/pets/characters/deepseek-whale.mjs`, rasterizer
`scripts/pets/deepseek-whale-raster.mjs`, standalone CLI
`scripts/pets/generate-deepseek-whale.mjs`) renders a smooth anti-aliased
120×130-per-cell (960×3510 sheet, lossless RGBA WebP, `tokenlens.pixelArt: false`) animated tribute redraw of the
official DeepSeek blue whale mark:

- **Primary GitHub reference**: `https://github.com/deepseek-ai/DeepSeek-V2/blob/main/figures/logo.svg`
  (commit `da42dcd40b41803c68a712ddd210eeb10e71e598`, brand fill `#4D6BFE`), which
  is the official banner logo embedded directly in
  `https://github.com/deepseek-ai/DeepSeek-R1/blob/main/README.md`.
- **Official website reference**: `https://www.deepseek.com/` header inline
  `<svg>` brand mark (`clip0_logo`), sharing the identical whale geometry.
- **Adaptation notes**: Preserves the broad sweeping head, swept dorsal fin,
  characteristic upturned split tail, curved open smile with lower-left fin
  tuck, trailing ventral flipper, and curved white eye-crescent highlight in
  DeepSeek's `#4D6BFE` blue palette, adapted into a solid mascot silhouette with
  smooth skeletal tail/fin articulation, adaptive dark/light outer contrast rim,
  the Codex v2 rows and the TokenLens activity poses, and Lv.1–Lv.5 overlay anchors (`hatY=78`,
  `eyeY=130`, `neckY=164`).
- **Rights & notice**: Design and trademarks belong to Hangzhou DeepSeek
  Artificial Intelligence Co., Ltd. This is a fan-made tribute redraw with no
  official affiliation or endorsement.

## Add a character

1. Copy a module in `characters/`, set the ID, display name, description and
   group (`own` or `official`), and add it to `characters` in `generate.mjs`.
   Use one-character palette keys and hex RGB colors; `.` is transparent.
   For a tribute, set `attribution: { owner, product, kind: "tribute" }` and
   update the official assets' `NOTICE.md`.
2. Author the shell as pixel rows, layer the face on it, and draw limbs/props
   separately in the module's `draw({ torso, stage }, pose)` function.
   `torso.grid(x, y, rows)` applies the shared bob, lean and squash to shell and
   face together; `stage.grid` keeps limbs and props at fixed stage coordinates.
   Both receive the shared jump and left-run mirror automatically. Use
   `pose.face`, `lookX/lookY`, `sprint/step`, `wave`, `ask`, and
   `work/review` to draw state-specific details; `console.mjs` is optional.
3. Draw within a 24×26 grid. Keep a one-pixel clear perimeter in every pose,
   including the jump apex (3 px up), and align feet or belly to baseline y=23
   in grounded poses. Set `hatY`, `neckY` and `eyeY` relative to the top of the
   **192×208** neutral cell in `tokenlens.anchors` (multiply your logical
   coordinate by 8). Keep accessories out of the PNGs.
4. Generate, add an asset case to `generate.test.mjs`, and open both previews.
   Check the top gaze row's first cell looks **up**, not ahead. The layout is
   set by `frames.mjs`: nine animation rows, then 16 clockwise gazes beginning
   at up, then down at the start of the second gaze row. The sleeping loop is
   appended as row 11 (`tokenlens.sleepRow`); Codex only reads rows 0–10.

## Upstream pet art

Clawd and Codey ship as prebuilt atlases. To refresh them from the pinned originals, run
`python3 scripts/pets/import-brand-art.py --claude-engine <clawdQuestEngine-CmSbmscl.js> --codey-webp <codex-spritesheet.webp>`
with Pillow installed. Each input is checked against its SHA-256 before conversion.
The Clawd Core animation table is in the signed Claude 6.28899.6 macOS app's renderer assets.
The Codey file and rights information are listed in the pet artwork notice. Application builds use only the shipped atlases.

Clawd appends nine tap clips after the twelve standard rows. Each clip records the first row, frame count and source frame rate in `tokenlens.tapClips`. Extra cells repeat the final frame for packing and are excluded from playback.

### TokenLens activity art

Lensy and the whale use their original rigs for rows 11–19. Row 11 contains
eight breathing frames for existing sleep playback. The original activities occupy the first 20 rows. The Clawd importer runs `generate-clawd-activities.mjs` after assembling
the 51 signed-source rows. For a local redraw, use the bundled pixels as input:

```sh
node scripts/pets/generate-lensy.mjs
node scripts/pets/generate-deepseek-whale.mjs
node scripts/pets/generate-clawd-activities.mjs
python3 scripts/pets/generate-crowns.py --pet lensy --pet deepseek-whale --pet clawd
python3 scripts/pets/preview-activities.py --out out/pet-activities --pet lensy --pet deepseek-whale --pet clawd
```

Clawd's new rows start at 51. Its sitting activity uses the original 36-frame
meditation clip at row 46. Each activity declares its row, frame count, fps
and playback mode in `tokenlens.activities`. Spare cells in authored activity
rows are transparent in both atlases. The shared prop artwork is in
`activity-art.mjs`. The individual rigs supply the pose, grip and gaze.

Review PNGs contain every frame in playback order, with the base sequence
above the crowned sequence. The light/dark sheets show 96×104 cells. The
looping lossless WebPs show ordinary and crowned versions side by side.

### Tap art

Lensy, DeepSeek whale and Gugu each use 27 rows. The nine tap clips reference
rows 3, 20, 4, 21, 22, 23, 24, 25 and 26 in that order. Row 24 holds the old
left and right gazes (row 10 then row 9, column 4) for three exposures each at
10 fps. The last two cells are transparent. The other new clips use eight
frames at 6 fps. The procedural pets quantize against the palette of their
approved first 20 rows. A local pink palette is enabled only in each shy row.
The whale uses lossless WebP to hold the full legacy 256 colors plus these inks. Regenerate the two sheets with their standalone CLIs,
then run both crown passes for the changed pets:

```sh
python3 scripts/pets/generate-crowns.py --pet lensy --pet deepseek-whale --pet gugu-gaga
python3 scripts/pets/generate-crowns.py --anchors-only --pet lensy --pet deepseek-whale --pet gugu-gaga
```

### Level 5 crowns

Run `python3 scripts/pets/generate-crowns.py` after generating or replacing base art
(Pillow 12+ and Node installed). The four `crown.png` files share the normal
sheets' cell sizes, row order, and timings. The vector pets use their drawing rigs
to locate the crown. Clawd's roll uses authored angles for each pose, and the
upstream sheets use the visible head edge. The generator checks physical contact
in every cell. Keep the base and crown sheets together when replacing artwork.
