"""Bake original Level 5 crowns into the shipped sprite cells using Pillow."""
import argparse
from collections import deque
import json
from math import atan2, cos, hypot, radians, sin
from pathlib import Path
import statistics
import subprocess

from PIL import Image, ImageDraw

ROOT = Path(__file__).resolve().parents[2]
ART = ROOT / "app/src/assets/pets"
# Breakdance has a body roll. Angles are clockwise from upright. The last
# four cells repeat the last real pose to fill the last atlas row.
CLAWD_ROLL = (
    0, 0, 0, -14, -21, -16, -10, 18,
    79, 85, 87, 91, 92, 90, 89, 90,
    89, 91, 93, 85, 78, 14, 16, 160,
    163, 198, 198, 180, 180, 180, 180, 180,
    180, 180, 180, 180,
)

# Different cel/source art, same warm gold palette. Clawd stays on its native
# pixel grid; the other crowns use higher-resolution linework.
STYLE = {
    "clawd": (11.5, 6.3, 1),
    "lensy": (27., 15., 4),
    "gugu-gaga": (24., 12., 4),
    "deepseek-whale": (24., 13., 4),
    "codex": (22., 12.5, 4),
}
SHAPE = [(-.46, .19), (-.56, -.76), (-.24, -.40), (0., -1.),
         (.24, -.40), (.56, -.76), (.46, .19)]


def rig_guides():
    source = """
import { lensyCrownGuides } from './scripts/pets/characters/lensy.mjs';
import { whaleCrownGuides } from './scripts/pets/characters/deepseek-whale.mjs';
console.log(JSON.stringify({ lensy: lensyCrownGuides(), 'deepseek-whale': whaleCrownGuides() }));
"""
    return json.loads(subprocess.check_output(
        ["node", "--input-type=module", "-e", source], cwd=ROOT,
    ))


def body_pixels(frame):
    """Use the largest connected shape so detached sparks cannot become anchors."""
    alpha = frame.getchannel("A").point(lambda a: 255 if a >= 128 else 0)
    width, height = alpha.size
    active = {(x, y) for y in range(height) for x in range(width) if alpha.getpixel((x, y))}
    largest = []
    while active:
        start = min(active)
        active.remove(start)
        todo = deque([start])
        component = []
        while todo:
            x, y = todo.popleft()
            component.append((x, y))
            for neighbor in ((x-1, y), (x+1, y), (x, y-1), (x, y+1)):
                if neighbor in active:
                    active.remove(neighbor)
                    todo.append(neighbor)
        if len(component) > len(largest):
            largest = component
    if not largest:
        raise ValueError("Cannot locate body in atlas cell")
    return largest


def projected_anchor(frame, character, row, col):
    """A contact point on the head edge, as viewed in the pose's own axes."""
    body = body_pixels(frame)
    roll_index = min(35, (row - 32) * 8 + col)
    angle = radians(CLAWD_ROLL[roll_index]) if character == "clawd" and 32 <= row <= 36 else 0.
    c, s = cos(angle), sin(angle)
    def project(x, y):
        return (c * (x+.5) + s * (y+.5), -s * (x+.5) + c * (y+.5))

    surface = [project(x, y) for x, y in body]
    tangent_min = min(x for x, _ in surface)
    tangent_max = max(x for x, _ in surface)
    center = (tangent_min + tangent_max) / 2
    if character == "clawd":
        pixels = frame.load()
        eyes = [project(x, y) for x, y in body if max(pixels[x, y][:3]) <= 32]
        if len(eyes) >= 6:
            eye_span = max(p[0] for p in eyes) - min(p[0] for p in eyes)
            if eye_span >= 5:
                center = (min(p[0] for p in eyes) + max(p[0] for p in eyes)) / 2
    else:
        # Locate the head across the upper edge of the silhouette.
        highest = min(y for _, y in surface)
        head = [x for x, y in surface if y <= highest + 13]
        center = (min(head) + max(head)) / 2
    # Take several central columns instead of the peak of an ear or hand.
    roof = []
    for shift in (-2., 0., 2.):
        line = [y for x, y in surface if abs(x - center - shift) <= .8]
        if line:
            roof.append(min(line))
    if not roof:
        raise ValueError("Cannot locate attachment point")
    y = statistics.median(roof)
    return (center*c-y*s, center*s+y*c, angle)


def position(frame, character, row, col, guides):
    if character not in guides:
        return projected_anchor(frame, character, row, col)
    (ax, ay), (bx, by) = guides[character][row][col]
    return ((ax+bx)/2, (ay+by)/2, atan2(by-ay, bx-ax))


def crown_for(frame, character, row, col, guides):
    x, y, angle = position(frame, character, row, col, guides)
    width, height, res = STYLE[character]
    c, s = cos(angle), sin(angle)
    w, h = frame.size

    def point(u, v):
        return (x + u*width*c - v*height*s, y + u*width*s + v*height*c)

    # Pose extremes may put the head close to a cell edge. Keep the crown's
    # attachment point and flatten the profile; recess the brim locally only
    # when even the small profile needs more room (for example a floor spin).
    for _ in range(5):
        polygon = [point(u, v) for u, v in SHAPE]
        if all(.75 <= px < w-.75 and .75 <= py < h-.75 for px, py in polygon):
            break
        height *= .80
        width *= .94
        x -= s * .65
        y += c * .65

    def scaled(u, v):
        px, py = point(u, v)
        return (round(px*res), round(py*res))

    paint = Image.new("RGBA", (w*res,h*res))
    draw = ImageDraw.Draw(paint)
    shape = [scaled(u, v) for u, v in SHAPE]
    draw.polygon(shape, fill="#f7bd43")
    draw.line(shape + [shape[0]], fill="#744318", width=max(1, round(res*1.4)), joint="curve")
    draw.line([scaled(-.36, .05), scaled(.36, .05)], fill="#d8892d", width=max(1, res))
    draw.line([scaled(-.30, -.10), scaled(-.08, -.10)], fill="#fff1b1", width=max(1, res))
    draw.polygon([scaled(0., -.54), scaled(.14, -.25), scaled(0., -.05), scaled(-.14, -.25)],
                 fill="#fff5d3")
    if res > 1:
        paint = paint.resize(frame.size, Image.Resampling.LANCZOS)
    # The photographed body and crown form one cell. No runtime positioning.
    return Image.alpha_composite(frame, paint), paint


def bake(manifest, output, guides):
    config = json.loads(manifest.read_text())
    character = config["id"]
    with Image.open(manifest.parent / config["spritesheetPath"]) as file:
        sprite = file.convert("RGBA")
    cw, ch = config["cellWidth"], config["cellHeight"]
    columns, rem_x = divmod(sprite.width, cw)
    rows, rem_y = divmod(sprite.height, ch)
    if columns != 8 or rem_x or rem_y:
        raise ValueError(f"{character}: incompatible source grid")
    result = Image.new("RGBA", sprite.size)
    frame_counts = config.get("tokenlens", {}).get("frameCounts", [columns] * rows)
    for row in range(rows):
        for col in range(frame_counts[row]):
            rect = (col*cw, row*ch, (col+1)*cw, (row+1)*ch)
            base = sprite.crop(rect)
            decorated, paint = crown_for(base, character, row, col, guides)
            # In every pose the crown has an opaque contact with the actual
            # base silhouette. A fully detached or missing crown is an error.
            solid = [(a,b) for a,b in zip(paint.getchannel("A").get_flattened_data(),
                                          base.getchannel("A").get_flattened_data()) if a >= 128]
            if not solid or not any(b >= 128 for _,b in solid):
                raise ValueError(f"{character}: crown detached at {row}:{col}")
            result.paste(decorated, rect)
    path = output / manifest.parent.relative_to(ART) / "crown.png"
    path.parent.mkdir(parents=True, exist_ok=True)
    result.save(path, optimize=True)
    print(f"{character}: {sum(frame_counts)} composited frames; {result.width}x{result.height}; {path.stat().st_size} bytes")


def main():
    cli = argparse.ArgumentParser(description=__doc__)
    cli.add_argument("--out", type=Path, default=ART)
    options = cli.parse_args()
    guides = rig_guides()
    for manifest in sorted(ART.glob("*/*/pet.json")):
        if json.loads(manifest.read_text())["id"] in STYLE:
            bake(manifest, options.out, guides)


if __name__ == "__main__":
    main()
