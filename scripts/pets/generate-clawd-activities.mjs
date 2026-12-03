// Extend the pinned Anthropic 36×39 sheet. Only read rows 0–50, so an upstream
// import and a shipped, already-extended atlas are equally valid source files.
import { createHash } from "node:crypto";
import { readFileSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { ACTIVITIES } from "./activity-art.mjs";
import { decodeRgbaPng, encodeRgbaPng } from "./deepseek-whale-raster.mjs";

const shipped = fileURLToPath(new URL("../../app/src/assets/pets/official/clawd/", import.meta.url));
const { values } = parseArgs({
  options: { source: { type: "string", default: shipped }, out: { type: "string", default: shipped } },
});
const manifest = JSON.parse(readFileSync(join(values.source, "pet.json")));
const source = decodeRgbaPng(readFileSync(join(values.source, "spritesheet.png")));
const W = 36,
  H = 39,
  columns = 8,
  upstreamRows = 51,
  stride = W * columns * 4;
const upstream = source.pixels.subarray(0, stride * H * upstreamRows);
if (
  source.width !== W * columns ||
  createHash("sha256").update(upstream).digest("hex") !==
    "850a89b5f8801f22ad1ba7f2e314b578f17397d48a5de928cc935ced51ce2fa1"
) {
  throw new Error("Unexpected Clawd Core source pixels. Check the pinned upstream import.");
}

const sourceColor = (r, c, x, y) => upstream.readUInt32BE(((r * H + y) * W * columns + c * W + x) * 4);
const shell = sourceColor(0, 0, 10, 20),
  shadow = sourceColor(48, 4, 12, 32),
  eye = sourceColor(0, 0, 12, 22);
const ink = 0x504943ff,
  cream = 0xffedceff,
  amber = 0xedb76bff,
  sage = 0x829e95ff;
const deep = 0x516e68ff,
  light = 0xc2d5bfff,
  glass = 0x344c4bff,
  rim = 0xc5aa8cff;
const bite = [0, 0, 1, 3, 4, 4, 2, 1],
  lift = [0, 1, 2, 3, 2, 1],
  reach = [0, 2, 5, 7, 5, 1];
const open = [0, 1, 3, 3, 2, 0],
  breathe = [0, 0, 1, 1, 0, 0, 0, 0];

// Stamp flat runs. Coordinates and clusters are always on the source pixel grid.
function frame(action, i) {
  const pixels = Buffer.alloc(W * H * 4);
  function dot(x, y, color) {
    if (!Number.isInteger(x) || !Number.isInteger(y) || x < 0 || y < 0 || x >= W || y >= H)
      throw new Error("Clawd activity pixel outside cell");
    pixels.writeUInt32BE(color, (y * W + x) * 4);
  }
  function rect(x, y, w, h, color) {
    for (let yy = y; yy < y + h; yy++) for (let xx = x; xx < x + w; xx++) dot(xx, yy, color);
  }
  function stamp(x, y, rows, palette) {
    rows.forEach((row, dy) =>
      [...row].forEach((key, dx) => {
        if (key !== ".") dot(x + dx, y + dy, palette[key]);
      }),
    );
  }
  function limb(x0, y0, x1, y1, thickness = 2) {
    const n = Math.max(1, Math.abs(x0 - x1), Math.abs(y0 - y1));
    for (let k = 0; k <= n; k++) {
      const x = Math.round(x0 + ((x1 - x0) * k) / n),
        y = Math.round(y0 + ((y1 - y0) * k) / n);
      rect(x, y, thickness, thickness, shell);
      dot(x, y + thickness - 1, shadow);
    }
  }
  const sleeping = action === "sleep",
    lying = action === "lie",
    typing = action === "work",
    focus = action === "focus";
  let bodyX = 10,
    top = 21,
    height = 11;
  if (sleeping) {
    bodyX = 6;
    height = 7;
    top = 23; // The pillow holds the head still while the quilt breathes.
  } else if (lying) {
    bodyX = 6;
    top = 24 - breathe[i];
    height = 9;
  } else if (typing || focus) {
    bodyX = typing ? 4 : 5 + breathe[i];
    top += typing ? Number(i === 2 || i === 6) : breathe[i];
  } else if (action === "stretch") {
    top -= Math.round(reach[i] / 3);
    height = 12;
  }
  function facePoint(x, y) {
    const tilt = focus ? Math.floor(x / 6) : -Number(lying && x >= 8);
    return [bodyX + x, top + y + tilt];
  }
  // Rest the cheek inside a broad pillow, with a pinched corner and piped edge.
  if (sleeping || lying) {
    if (sleeping) {
      rect(3, 34, 29, 2, rim);
      rect(4, 36, 27, 1, ink);
    }
    stamp(1, 29, [
      ".kkk.......kkk.",
      "kpppkkkkkkkpppk",
      "kppppppppppppwk",
      ".kppppppppppwk.",
      "kpppppppppwwwk.",
      "kppwwwwwwwwwwk.",
      ".kkkkkkkkkkkk..",
    ], { k: ink, p: cream, w: rim });
    if (lying) {
      stamp(20, 29, [".ssss....", "sshhsss..", "sshhsssss", ".ssss..ss"], { s: shell, h: shadow });
    }
  } else if (action === "stretch") {
    for (const x of [10, 14, 20, 24]) rect(x, 29, 2, 7, shell);
  } else {
    const footX = focus ? 4 : bodyX;
    for (let y = 32; y <= 35; y++)
      for (let x = 8; x <= 27; x++) {
        const c = sourceColor(48, 4, x, y);
        if (c & 255) dot(x + footX - 10, y, c);
      }
  }
  // 16 solid columns and square eye clusters are the distinctive Core face.
  for (let x = 0; x < 16; x++) {
    const [px, py] = facePoint(x, 0);
    rect(px, py, 1, height, shell);
  }
  const closed =
    sleeping ||
    (action === "yawn" && open[i] > 0) ||
    (action === "stretch" && i === 3);
  for (const x of [2, 12]) {
    if (closed) {
      const [px, py] = facePoint(x, 3);
      dot(px - 1, py - 1, eye);
      rect(px, py, 2, 1, eye);
      dot(px + 2, py - 1, eye);
    } else {
      const [px, py] = facePoint(x + (typing || focus ? 1 : 0), focus ? 3 : 2);
      rect(px, py, 2, 2, eye);
      if (focus) dot(px - 1, py - 1, eye);
    }
  }
  if (sleeping) {
    // The collar tucks under both eyelids, then turns up beside the cheek.
    // Only its chest end rises. The far hem and mattress stay planted.
    const quilt = [
      "...............kkkkkkk....",
      ".............kkaaasssskk..",
      "...........kkaasssssssssk.",
      ".........kkaassssssssssssk",
      "..kkkkkkkaassssssssssssssk",
      ".kaaaaaaassssssssssssssssd",
      ".kssssssssssssssssLssssssd",
      ".ksssssLsssssssssLLLsssssd",
      ".dssssLLLsssssssssLssssdd.",
      "..ddddddddddddddddddddd...",
    ];
    // Raise a few more columns as the breath travels across the chest. The
    // last row stretches to meet the mattress so the bottom never slides.
    const span = [0, 8, 14, 14, 8, 0][i];
    const palette = { k: deep, a: amber, s: sage, d: deep, L: light };
    quilt.forEach((row, y) => {
      [...row].forEach((key, x) => {
        if (key === ".") return;
        const lift = Number(x >= 2 && x < span);
        dot(7 + x, 26 + y - lift, palette[key]);
        if (lift && y === quilt.length - 1) dot(7 + x, 26 + y, palette[key]);
      });
    });
  } else if (lying) {
    limb(8, 31, 5, 33);
    limb(18, 31, 16 + Number(i === 1 || i === 4), 33);
  } else if (typing || focus) {
    // Front-facing glass, one-pixel bezel and hinge. The keyboard projects
    // towards the viewer and left, leaving both the face and display clear.
    rect(22, 21, 13, 10, ink);
    rect(23, 22, 11, 8, deep);
    const lineY = 23 + (focus && (i === 1 || i === 2) ? 1 : 0);
    rect(24, lineY, 5, 1, cream);
    rect(26, lineY + 2, 6, 1, light);
    rect(24, lineY + 4, 3, 1, amber);
    stamp(17, 31, [
      "....kkgrrrrrrrrggk",
      "..krrgsgsgsgsgsrrk",
      ".krrgsgsgsgsgsrrk.",
      "krrrrrrssrrrrrrk..",
      ".kkkkkkkkkkkkkk...",
    ], { k: ink, r: rim, s: light, g: glass });
    if (typing) {
      const nearDown = i % 4 < 2;
      limb(5, 28, 9, 32, 2);
      limb(9, 32, 21, nearDown ? 33 : 32, 2);
      limb(17, 28, 26, nearDown ? 31 : 32, 2);
    } else {
      // One hand under the cheek, the other parked on the nearest keys.
      limb(6, 30, 8, 32, 2);
      limb(8, 32, 11 + breathe[i], 27 + breathe[i], 2);
      limb(19, 29, 22, 32, 2);
    }
  } else if (action === "eat") {
    stamp(
      11,
      28,
      [
        "..kkkkkkkkk..",
        ".kccaccaccak.",
        "kcrrcrrcrrcck",
        "kccccccccccck",
        ".kaaacaaaaak.",
        "..kaaaaaaak..",
        "...kkaaaak...",
        ".....kkkk....",
      ],
      { k: ink, c: cream, a: amber, r: shadow },
    );
    const b = bite[i],
      ty = 29 - b;
    // Raise the spoon bowl to the central mouth before returning for more.
    rect(17, 26, 2, 1, eye);
    for (let k = 0; k < 5; k++) dot(19 + k, ty + Math.floor(k / 2), ink);
    rect(17, ty, 3, 2, ink);
    rect(17, ty, 3, 1, i >= 1 && i <= 4 ? cream : rim);
    limb(10, 27, 12, 31);
    limb(25, 26, 23, ty + 1);
  } else if (action === "drink") {
    const y = 29 - Math.round(lift[i] * 0.66),
      x = 17;
    stamp(x, y, [".kkkkkk.", "kppppppk", ".kssssk.", ".kcppck.", ".kcppck.", ".kssssk.", "..kkkk.."], {
      k: ink,
      s: sage,
      c: cream,
      p: amber,
    });
    rect(x + 3, y - 1, 1, 2, ink);
    rect(x, y - 1, 4, 1, ink);
    limb(10, 27, x, y + 4);
    limb(25, 27, x + 5, y + 3);
  } else if (action === "stretch") {
    const n = reach[i];
    limb(10, top + 5, 6, top + 4 - n, 3);
    limb(24, top + 5, 27, top + 4 - n, 3);
    rect(6, top + 2 - n, 3, 3, shell);
    rect(27, top + 2 - n, 3, 3, shell);
  } else if (action === "yawn") {
    const a = open[i];
    if (a) {
      rect(17, top + 5, 2, a + 1, eye);
      if (a >= 2) dot(18, top + 5 + a, shadow);
    }
    limb(10, top + 6, 8 + a, top + 7 - a, 3);
    limb(24, top + 6, 24 - 2 * a, top + 8 - Math.floor(a / 2), 3);
  }
  return pixels;
}

const sitClip = manifest.tokenlens.tapClips.find((c) => c.label === "盘腿冥想");
let next = upstreamRows;
const activities = {};
for (const [key, spec] of Object.entries(ACTIVITIES)) {
  if (key === "sit") {
    // The meditation clip spends its first row standing up and sitting down.
    // Start one row later so the resting "breathe" frame is already seated.
    activities.sit = {
      row: sitClip.row + 1,
      frames: sitClip.frames - columns,
      fps: 8,
      loop: "breathe",
    };
  } else {
    activities[key] = { ...spec, row: next++, frames: key === "sleep" ? 6 : spec.frames };
  }
}
const pixels = Buffer.alloc(stride * H * next);
upstream.copy(pixels);
for (const [key, { row, frames }] of Object.entries(activities)) {
  if (key === "sit") continue; // Reuses the original meditation frames; never draw over them.
  for (let i = 0; i < frames; i++) {
    const tile = frame(key, i);
    for (let y = 0; y < H; y++)
      tile.copy(pixels, (row * H + y) * stride + i * W * 4, y * W * 4, (y + 1) * W * 4);
  }
}
manifest.rows = next;
manifest.tokenlens.activities = activities;
mkdirSync(values.out, { recursive: true });
writeFileSync(
  join(values.out, "spritesheet.png"),
  encodeRgbaPng({ width: W * columns, height: H * next, pixels }),
);
writeFileSync(join(values.out, "pet.json"), JSON.stringify(manifest, null, 2) + "\n");
