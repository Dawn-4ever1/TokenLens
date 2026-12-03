"""Render review sheets and desktop-size loops directly from shipped RGBA atlases."""
from argparse import ArgumentParser
import json
from pathlib import Path

from PIL import Image

ROOT = Path(__file__).resolve().parents[2]
PETS = ROOT / "app/src/assets/pets"
BACKGROUNDS = {"light": "#f4efe6", "dark": "#1c1a17"}


def tiles(atlas, row, count, width, height):
    for index in range(count):
        x = index % 8 * width
        y = (row + index // 8) * height
        yield atlas.crop((x, y, x + width, y + height))


def contact(rows, width, height, background=None):
    cols = min(8, len(rows[0]))
    strips = (len(rows[0]) + 7) // 8
    sheet = Image.new("RGBA", (width * cols, height * strips * len(rows)), background)
    for style, frames in enumerate(rows):
        for i, tile in enumerate(frames):
            sheet.alpha_composite(tile, (i % 8 * width, (style * strips + i // 8) * height))
    return sheet


def review(folder, output):
    manifest = json.loads((folder / "pet.json").read_text())
    extra = manifest["tokenlens"]
    out = output / manifest["id"]
    out.mkdir(parents=True, exist_ok=True)
    sizes = (manifest["cellWidth"], manifest["cellHeight"])
    filter_ = Image.Resampling.NEAREST if extra["pixelArt"] else Image.Resampling.LANCZOS
    with Image.open(folder / manifest["spritesheetPath"]) as normal, Image.open(folder / "crown.png") as crown:
        atlases = [normal.convert("RGBA"), crown.convert("RGBA")]
    for action, spec in extra["activities"].items():
        rows = [list(tiles(atlas, spec["row"], spec["frames"], *sizes)) for atlas in atlases]
        contact(rows, *sizes).save(out / f"{action}-native.png")
        display = [[tile.resize((96, 104), filter_) for tile in frames] for frames in rows]
        for name, bg in BACKGROUNDS.items():
            contact(display, 96, 104, bg).convert("RGB").save(out / f"{action}-{name}.png")
        loop = []
        for frames in zip(*display):
            pair = Image.new("RGBA", (192, 104), BACKGROUNDS["light"])
            pair.paste(BACKGROUNDS["dark"], (96, 0, 192, 104))
            for side, tile in enumerate(frames):
                pair.alpha_composite(tile, (side * 96, 0))
            loop.append(pair.convert("RGB"))
        # Millisecond rounding must not accumulate across long meditation clips.
        duration = [round((i + 1) * 1000 / spec["fps"]) - round(i * 1000 / spec["fps"]) for i in range(len(loop))]
        loop[0].save(out / f"{action}.webp", save_all=True, append_images=loop[1:],
                     duration=duration, loop=0, lossless=True, method=6)


if __name__ == "__main__":
    parser = ArgumentParser(description=__doc__)
    parser.add_argument("--out", type=Path, required=True)
    parser.add_argument("--pet", action="append", help="Select a pet by ID (repeatable)")
    args = parser.parse_args()
    for path in sorted(PETS.glob("*/*/pet.json")):
        if args.pet and path.parent.name not in args.pet:
            continue
        if json.loads(path.read_text())["tokenlens"].get("activities"):
            review(path.parent, args.out)
