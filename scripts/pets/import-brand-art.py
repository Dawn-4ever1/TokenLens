"""Repack the two upstream assets. Requires Python and Pillow only at import time."""
from argparse import ArgumentParser
from hashlib import sha256
import json
from pathlib import Path
import re
import subprocess

from PIL import Image


def verified(path, digest):
    data = path.read_bytes()
    if sha256(data).hexdigest() != digest:
        raise ValueError(f"Unrecognized upstream asset: {path.name}")
    return data


def core_frames(source, pose):
    # Only parse the signed application's Core sprite data, never execute app code.
    motion = re.search(re.escape(pose) + r':\{cat:"Core",(.*?)standMatch:[01]\}', source).group(1)
    width, height = map(int, re.match(r'w:(\d+),h:(\d+)', motion).groups())
    palette = json.loads(re.search(r'palette:(\[[^]]+\])', motion).group(1))
    base = list(re.search(r'base:"([.0-9a-z]+)"', motion).group(1))
    assert len(base) == width * height
    packed = re.search(r',deltas:(.*?),a0:', motion).group(1)
    if packed.startswith("["):
        deltas = json.loads(packed)
    else:
        tokens, delimiter = re.fullmatch(r'"([^"]*)"\.split\("(.)"\)', packed).groups()
        deltas = tokens.split(delimiter)
    ax, ay, aw, ah = json.loads(re.search(r'a0:(\[[^]]+\])', motion).group(1))
    colors = [bytes.fromhex(c[1:]) + b'\xff' for c in palette]
    frames = []
    for delta in ["", *deltas]:
        for diff in filter(None, delta.split(",")):
            base[int(diff[:-1], 36)] = diff[-1]
        rgba = b"".join(bytes(4) if p == "." else colors[int(p, 36)] for p in base)
        frame = Image.frombytes("RGBA", (width, height), rgba)
        canvas = Image.new("RGBA", (36, 39))
        canvas.paste(frame, (18 - ax - aw // 2, 36 - ay - ah))
        frames.append(canvas)
    return frames


def write_clawd(engine, folder, previews=None):
    source = verified(engine, "e2928cfd9d72833f417917eae24642f5ee55093478a2e1ef9a0d6713041cfcd2").decode()
    sheet = Image.new("RGBA", (36 * 8, 39 * 12))
    poses = ("LookingAroundEyesOnly", "Running", "Running", "Waving", "Jumping",
             "Disappointed", "Pointing", "CrabWalking", "LookingAround",
             "LookingAroundEyesOnly", "LookingAroundEyesOnly", "Meditating")
    # Choose the closest *existing* eye pose to each of the 16 gaze directions.
    gaze = core_frames(source, "LookingAroundEyesOnly")
    eye_centers = []
    for frame in gaze:
        points = [(x, y) for y in range(frame.height) for x in range(frame.width)
                  if frame.getpixel((x, y)) == (20, 20, 19, 255)]
        eye_centers.append((sum(x for x, _ in points)/len(points),
                            sum(y for _, y in points)/len(points)))
    from math import sin, cos, tau
    mid = [(max(v) + min(v)) / 2 for v in zip(*eye_centers)]
    span = [(max(v) - min(v)) / 2 for v in zip(*eye_centers)]
    for row, pose in enumerate(poses):
        frames = core_frames(source, pose)
        for col in range(8):
            frame = frames[min(len(frames) - 1, col * len(frames) // 8)]
            if row == 2:
                frame = frame.transpose(Image.Transpose.FLIP_LEFT_RIGHT)
            if row in (9, 10):
                angle = ((row - 9) * 8 + col) * tau / 16
                goal = (mid[0] + span[0] * sin(angle), mid[1] - span[1] * cos(angle))
                idx = min(range(len(gaze)), key=lambda i: sum((a-b)**2 for a,b in zip(goal,eye_centers[i])))
                frame = gaze[idx]
            sheet.paste(frame, (col * 36, row * 39))
    # Start each clip on a row boundary, preserving real consecutive upstream frames.
    # The longer breakdance and meditation use short excerpts at their original 12 fps.
    clips = [
        ("Waving", "挥手", None), ("DancingHappy", "开心摇摆", None),
        ("Jumping", "小跳", None), ("Facepalm", "捂脸", None),
        ("LookingAround", "四处张望", None), ("BreakDancing", "霹雳舞", slice(25, 61)),
        ("Dizzy", "晕头转向", None), ("Excited", "欢呼", None),
        ("Meditating", "盘腿冥想", slice(0, 36)),
    ]
    sequences = [(label, core_frames(source, name)[part or slice(None)]) for name, label, part in clips]
    rows = 12 + sum((len(frames) + 7) // 8 for _, frames in sequences)
    expanded = Image.new("RGBA", (sheet.width, 39 * rows))
    expanded.paste(sheet)
    row = 12
    manifest_clips = []
    for label, frames in sequences:
        manifest_clips.append({"label": label, "row": row, "frames": len(frames), "fps": 12})
        count = (len(frames) + 7) // 8
        for i in range(count * 8):
            expanded.paste(frames[min(i, len(frames) - 1)], (36 * (i % 8), 39 * (row + i // 8)))
        row += count
    expanded.save(folder / "spritesheet.png", optimize=True)
    manifest_file = Path(__file__).resolve().parents[2] / "app/src/assets/pets/official/clawd/pet.json"
    manifest = json.loads(manifest_file.read_text())
    manifest["rows"] = rows
    manifest["tokenlens"]["tapClips"] = manifest_clips
    (folder / "pet.json").write_text(json.dumps(manifest, ensure_ascii=False, indent=2) + "\n")

    subprocess.run(["node", str(Path(__file__).with_name("generate-clawd-activities.mjs")),
                    "--source", str(folder), "--out", str(folder)], check=True)

    if previews is not None:
        previews.mkdir(parents=True, exist_ok=True)
        contact = sheet.crop((0, 0, 36 * 8, 39 * 11))
        contact.resize((768, 1144), Image.Resampling.NEAREST).save(previews / "clawd-contact.png", optimize=True)
        strip = Image.new("RGB", (768, 208))
        for y, background in enumerate(("#f4efe6", "#1c1a17")):
            strip.paste(background, (0, y * 104, 768, (y + 1) * 104))
            for x, (row, col) in enumerate(((0, 0), (3, 2), (4, 3), (5, 2), (6, 0), (7, 2), (8, 3), (11, 0))):
                frame = sheet.crop((col * 36, row * 39, (col + 1) * 36, (row + 1) * 39))
                frame = frame.resize((96, 104), Image.Resampling.NEAREST)
                strip.paste(frame, (x * 96, y * 104), frame)
        strip.save(previews / "clawd-states.png", optimize=True)


def write_codey(source, folder):
    verified(source, "431a9680d6480c394a143db33bc3d47a9d90b55da04b7761d28ac7f2a000b203")
    image = Image.open(source).convert("RGBA")
    assert image.size == (1536, 1872)
    sheet = Image.new("RGBA", (96 * 8, 104 * 9))
    for row in range(9):
        frames = []
        for col in range(8):
            x, y = col * 192, row * 208
            crop = image.crop((x, y, x + 192, y + 208))
            if crop.getbbox():
                frames.append(crop.resize((96,104), Image.Resampling.LANCZOS))
        if not frames:
            raise ValueError(f"Empty upstream animation row {row}")
        # TokenLens plays eight slots per cycle. Repeat real frames for shorter clips.
        for col in range(8):
            sheet.paste(frames[col * len(frames) // 8], (col * 96, row * 104))
    folder.mkdir(parents=True, exist_ok=True)
    sheet.save(folder / "spritesheet.webp", lossless=True, method=6)


if __name__ == "__main__":
    parser = ArgumentParser(description=__doc__)
    parser.add_argument("--claude-engine", type=Path)
    parser.add_argument("--codey-webp", type=Path)
    parser.add_argument("--clawd-previews", type=Path, help="Refresh the two authoring preview sheets")
    parser.add_argument("--out", type=Path, default=Path(__file__).resolve().parents[2] / "app/src/assets/pets/official")
    args = parser.parse_args()
    if args.claude_engine:
        (args.out / "clawd").mkdir(parents=True, exist_ok=True)
        write_clawd(args.claude_engine, args.out / "clawd", args.clawd_previews)
    if args.codey_webp:
        write_codey(args.codey_webp, args.out / "codex")
