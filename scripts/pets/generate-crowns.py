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

# Hairline contact points in the photographed 192 x 208 cells. Each row has
# one tilt in degrees and one (x, y) per populated column. Silhouette peaks
# here can be a blanket, a white sock, or either hand of the overhead stretch.
GUGU_ACTIVITY_CROWNS = {
    11: (-51, [(43, 139)] * 6),  # sleep, cheek resting on the pillow
    12: (12, [(87, 65), (88, 65), (88, 65)] + [(87, 65)] * 5),  # work
    13: (15, [(93, 79), (93, 79), (92, 74), (92, 75), (93, 79), (93, 79)]),  # focus
    14: (0, [(92, 48), (92, 46), (92, 48), (92, 46), (92, 48), (92, 47)]),  # sit
    15: (0, [(70, 95), (70, 95), (69, 96), (70, 95), (70, 95), (70, 95)]),  # lie
    16: (4, [(94, 49)] * 2 + [(95, 50)] * 4 + [(94, 50)] * 2),  # eat
    17: (1, [(91, 49)] * 2 + [(92, 50)] * 3 + [(91, 49)]),  # drink
    18: (0, [(95, 24), (95, 23), (95, 23), (95, 24), (94, 23), (95, 23)]),  # stretch
    19: (2, [(97, 16), (96, 16), (97, 16), (97, 16), (96, 16), (96, 16)]),  # yawn
}

# Local scalp contacts (x, y, tilt) in the photographed interaction poses.
GUGU_TAP_CROWNS = {
    20: [(96, 16, 0), (97, 16, 0), (95, 16, 0), (96, 16, 0), (96, 16, 0), (96, 16, 0), (97, 16, 0), (96, 16, 0)],
    21: [(96, 16, 0), (95, 16, 0), (96, 17, 0), (96, 17, 0), (94, 17, 0), (94, 17, 0), (95, 16, 0), (96, 16, 0)],
    22: [(96, 16, 0), (96, 17, 0), (95, 17, 0), (96, 21, 0), (98, 14, 0), (96, 21, 0), (95, 17, 0), (96, 16, 0)],
    23: [(96, 16, 0), (97, 16, 0), (93, 22, -18), (98, 17, 0), (96, 22, 13), (98, 17, 0), (97, 16, 0), (96, 16, 0)],
    25: [(96, 16, 0), (96, 16, 0), (96, 16, 0), (96, 16, 0), (96, 16, 0), (96, 16, 0), (96, 16, 0), (96, 16, 0)],
    26: [(96, 16, 0), (96, 17, 0), (96, 30, 0), (92, 54, 0), (92, 54, 0), (92, 54, 0), (96, 30, 0), (96, 16, 0)],
}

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


def clawd_activity_anchor(frame):
    # Read the top edge of the terracotta shell in the new pixel drawings.
    # The two eye clusters set the center, away from laptop lids and raised arms.
    eyes = [(x, y) for y in range(frame.height) for x in range(frame.width)
            if frame.getpixel((x, y)) == (20, 20, 19, 255)]
    center = (min(x for x, _ in eyes) + max(x for x, _ in eyes)) // 2
    def roof(x):
        return next(y for y in range(frame.height)
                    if frame.getpixel((x, y)) == (217, 119, 87, 255))
    left, right = center - 4, center + 4
    return center + .5, roof(center) + .3, atan2(roof(right) - roof(left), right - left)


def position(frame, character, row, col, guides):
    if character == "gugu-gaga" and row in GUGU_TAP_CROWNS:
        x, y, tilt = GUGU_TAP_CROWNS[row][col]
        return x, y, radians(tilt)
    if character == "gugu-gaga" and row in GUGU_ACTIVITY_CROWNS:
        tilt, contacts = GUGU_ACTIVITY_CROWNS[row]
        x, y = contacts[col]
        return x, y, radians(tilt)
    if character == "clawd" and row >= 46:
        # In the new drawings and the reused meditation clip the eye clusters
        # sit only two pixels below the roof. Bed the gold band one pixel into
        # the shell even where that roof is stepped for a reclining pose.
        x, y, angle = clawd_activity_anchor(frame)
        return x, y - 1.45, angle
    if character not in guides:
        return projected_anchor(frame, character, row, col)
    (ax, ay), (bx, by) = guides[character][row][col]
    return ((ax+bx)/2, (ay+by)/2, atan2(by-ay, bx-ax))


# Growth stickers on a pixel grid are drawn 1:1 from an 18 x 16 tile
# (1.5 x width by 2 x height), so the exported box must be whole pixels.
STICKER_SIZE = {"clawd": (12., 8.)}


def fitted_anchor(frame, character, row, col, guides, sticker=False):
    x, y, angle = position(frame, character, row, col, guides)
    width, height, _ = STYLE[character]
    if sticker:
        width, height = STICKER_SIZE.get(character, (width, height))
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

    return x, y, angle, width, height


def crown_for(frame, character, row, col, guides):
    x, y, angle, width, height = fitted_anchor(frame, character, row, col, guides)
    c, s = cos(angle), sin(angle)
    w, h = frame.size
    res = STYLE[character][2]

    def scaled(u, v):
        px, py = x + u*width*c - v*height*s, y + u*width*s + v*height*c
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


def bake(manifest, output, guides, anchors_only=False):
    config = json.loads(manifest.read_text())
    character = config["id"]
    with Image.open(manifest.parent / config["spritesheetPath"]) as file:
        sprite = file.convert("RGBA")
    cw, ch = config["cellWidth"], config["cellHeight"]
    columns, rem_x = divmod(sprite.width, cw)
    rows, rem_y = divmod(sprite.height, ch)
    if columns != 8 or rem_x or rem_y:
        raise ValueError(f"{character}: incompatible source grid")
    anchors = [[] for _ in range(rows)]
    result = None if anchors_only else Image.new("RGBA", sprite.size)
    frame_counts = config.get("tokenlens", {}).get("frameCounts", [columns] * rows)
    # Activities pack whole rows and may leave a transparent tail. Keep the
    # old tap clips' repeated end cells (including Clawd meditation) untouched.
    for activity in config["tokenlens"].get("activities", {}).values():
        if not activity.get("clip"):
            offset, remaining = activity["row"], activity["frames"]
            while remaining > 0:
                frame_counts[offset] = min(remaining, columns)
                remaining -= columns
                offset += 1
    for clip in config["tokenlens"].get("tapClips", []):
        if character in ("lensy", "deepseek-whale") and clip["row"] >= 20:
            frame_counts[clip["row"]] = clip["frames"]
    for row in range(rows):
        for col in range(frame_counts[row]):
            rect = (col*cw, row*ch, (col+1)*cw, (row+1)*ch)
            base = sprite.crop(rect)
            if anchors_only:
                anchors[row].append([round(n, 4) for n in fitted_anchor(base, character, row, col, guides, sticker=True)])
                continue
            decorated, paint = crown_for(base, character, row, col, guides)
            # In every pose the crown has an opaque contact with the actual
            # base silhouette. A fully detached or missing crown is an error.
            solid = [(a,b) for a,b in zip(paint.getchannel("A").get_flattened_data(),
                                          base.getchannel("A").get_flattened_data()) if a >= 128]
            if not solid or not any(b >= 128 for _,b in solid):
                raise ValueError(f"{character}: crown detached at {row}:{col}")
            result.paste(decorated, rect)
    folder = output / manifest.parent.relative_to(ART)
    if anchors_only:
        folder.mkdir(parents=True, exist_ok=True)
        (folder / "anchors.json").write_text(json.dumps(anchors, separators=(",", ":")) + "\n")
        return
    path = folder / "crown.png"
    path.parent.mkdir(parents=True, exist_ok=True)
    result.save(path, optimize=True)
    print(f"{character}: {sum(frame_counts)} composited frames; {result.width}x{result.height}; {path.stat().st_size} bytes")


def main():
    cli = argparse.ArgumentParser(description=__doc__)
    cli.add_argument("--out", type=Path, default=ART)
    cli.add_argument("--pet", action="append", choices=tuple(STYLE), help="Only bake this character (repeatable)")
    cli.add_argument("--anchors-only", action="store_true", help="Only export the fitted per-cell contact, radians, width and height")
    options = cli.parse_args()
    guides = rig_guides()
    for manifest in sorted(ART.glob("*/*/pet.json")):
        if manifest.parent.name in (options.pet or STYLE):
            bake(manifest, options.out, guides, options.anchors_only)


if __name__ == "__main__":
    main()
