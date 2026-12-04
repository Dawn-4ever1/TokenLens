import { losslessWebp } from "../webp.mjs";
import { glanceRow, tapClips, tapFrameCount } from "../tap-art.mjs";
import {
  ACTIVITIES, bowl, breath, cup, cushion, laptop, pen, pillow, quilt, reach, scoop, sip, sleepBreath, spoon, tide, yawn,
} from "../activity-art.mjs";
// DeepSeek Whale desktop pet character & high-resolution anti-aliased renderer.
//
// Primary visual references & provenance:
// - Official DeepSeek GitHub SVG banner (embedded in deepseek-ai/DeepSeek-R1 README.md):
//   https://github.com/deepseek-ai/DeepSeek-V2/blob/main/figures/logo.svg
//   (commit da42dcd40b41803c68a712ddd210eeb10e71e598, brand fill #4D6BFE)
// - Official DeepSeek website header brand mark (identical whale geometry):
//   https://www.deepseek.com/ (inline <svg> clip0_logo)
//
// This module is a fan-made animated tribute redraw for TokenLens; the DeepSeek
// whale design and trademarks belong to Hangzhou DeepSeek Artificial Intelligence
// Co., Ltd. No official affiliation or endorsement is implied.

import {
  Canvas,
  composeRgbaSheet,
  ellipsePoly,
  encodeIndexedRgbaPng,
  linearGradient,
  parseSvgPath,
  radialGradient,
  resampleRgba,
  roundedRectPoly,
  sampleCubicCurve,
  sampleQuadCurve,
  solid,
  transformPoly,
} from "../deepseek-whale-raster.mjs";

// 5× the legacy 24×26 grid (exact 12:13 cell aspect ratio, 960×2600 atlas).
// Crisp at Small (72×78), Medium (96×104), Large (120×130) and 2× gallery/Retina
// while keeping decoded RGBA memory (~9.5 MiB) and PNG size compact.
export const WHALE_CELL_WIDTH = 120;
export const WHALE_CELL_HEIGHT = 130;
export const WHALE_COLUMNS = 8;
export const WHALE_ROWS = 27;

export const WHALE_PROVENANCE = {
  primaryReference: "https://github.com/deepseek-ai/DeepSeek-V2/blob/main/figures/logo.svg",
  referencedBy: "https://github.com/deepseek-ai/DeepSeek-R1/blob/main/README.md",
  referenceCommit: "da42dcd40b41803c68a712ddd210eeb10e71e598",
  websiteReference: "https://www.deepseek.com/",
  brandColor: "#4D6BFE",
};

// Official DeepSeek whale vector subpaths from deepseek-ai/DeepSeek-V2 figures/logo.svg
// (viewBox origin [0..56.24] x [0..41.36]).
// Subpath 0: outer silhouette (broad rounded head, swept dorsal fin, upturned split tail,
//            curved lower body and trailing lower-right flipper).
const LOGO_OUTER_D =
  "M55.6128 3.47119C55.0175 3.17944 54.7611 3.73535 54.413 4.01782C54.2939 4.10889 54.1932 4.22729 54.0924 4.33667" +
  "C53.2223 5.26587 52.2057 5.87646 50.8776 5.80347C48.9359 5.69409 47.2781 6.30469 45.8126 7.78979" +
  "C45.5012 5.9585 44.4663 4.86499 42.8909 4.16357C42.0667 3.79907 41.2332 3.43457 40.6561 2.64185" +
  "C40.2532 2.07715 40.1432 1.44849 39.9418 0.828857C39.8135 0.455322 39.6853 0.0725098 39.2548 0.00878906" +
  "C38.7877 -0.0639648 38.6045 0.327637 38.4213 0.655762C37.6886 1.99512 37.4047 3.47119 37.4321 4.96533" +
  "C37.4962 8.32739 38.9159 11.0059 41.7369 12.9102C42.0575 13.1289 42.1399 13.3474 42.0392 13.6665" +
  "C41.8468 14.3225 41.6178 14.9602 41.4164 15.6162C41.2881 16.0354 41.0957 16.1265 40.647 15.9441" +
  "C39.0991 15.2974 37.7618 14.3406 36.5803 13.1836C34.5745 11.2429 32.761 9.10181 30.4988 7.42529" +
  "C29.9675 7.03345 29.4363 6.66919 28.8867 6.32275C26.5786 4.08154 29.189 2.24097 29.7935 2.02246" +
  "C30.4254 1.79468 30.0133 1.01099 27.9708 1.02026C25.9283 1.0293 24.0599 1.71265 21.6786 2.62378" +
  "C21.3306 2.7605 20.9641 2.8606 20.5886 2.94263C18.4271 2.53271 16.1831 2.44141 13.8384 2.70581" +
  "C9.42371 3.19775 5.89758 5.28418 3.30554 8.84668C0.191406 13.1289 -0.54126 17.9941 0.356323 23.0691" +
  "C1.29968 28.4172 4.02905 32.8452 8.22388 36.3076C12.5745 39.8972 17.5845 41.6558 23.2997 41.3186" +
  "C26.771 41.1182 30.6361 40.6536 34.9958 36.9636C36.0948 37.5103 37.2489 37.7288 39.1632 37.8928" +
  "C40.6378 38.0295 42.0575 37.8201 43.1565 37.5923C44.8784 37.2278 44.7594 35.6333 44.1366 35.3418" +
  "C39.09 32.9912 40.1981 33.9478 39.1907 33.1733C41.7552 30.1394 45.6204 26.9868 47.1316 16.7732" +
  "C47.2506 15.9624 47.1499 15.4521 47.1316 14.7961C47.1224 14.3953 47.214 14.2405 47.672 14.1948" +
  "C48.9359 14.0491 50.1632 13.7029 51.2898 13.0833C54.5596 11.2976 55.8784 8.36377 56.1898 4.84692" +
  "C56.2357 4.30933 56.1807 3.75342 55.6128 3.47119Z";

// Subpath 1: sweeping open-smile / lower-left jaw and belly cavity with inner fin tuck.
const LOGO_SMILE_D =
  "M27.119 35.123C22.2281 31.2783 19.856 30.0117 18.8759 30.0664C17.96 30.1211 18.1249 31.1689 18.3263 31.8523" +
  "C18.537 32.5264 18.8118 32.9912 19.1964 33.5833C19.462 33.9751 19.6453 34.5581 18.9309 34.9956" +
  "C17.3555 35.9705 14.6169 34.6675 14.4886 34.6038C11.3014 32.7268 8.63611 30.2485 6.75842 26.8594" +
  "C4.94495 23.5974 3.89172 20.0989 3.71765 16.3633C3.67188 15.4614 3.9375 15.1423 4.83508 14.9785" +
  "C6.0166 14.7598 7.23474 14.7141 8.41626 14.8872C13.408 15.6162 17.6577 17.8484 21.2206 21.3835" +
  "C23.2539 23.397 24.7926 25.8025 26.3772 28.1531C28.0624 30.6494 29.8759 33.0276 32.184 34.9773" +
  "C32.9991 35.6606 33.6494 36.1799 34.2722 36.5627C32.3947 36.7722 29.2622 36.8179 27.119 35.123Z";

// Subpath 3: signature curved white eye-accent crescent behind/above the eye.
const LOGO_EYE_CRESCENT_D =
  "M36.7452 23.7798C36.2781 23.9712 35.811 24.135 35.3622 24.1533C34.6661 24.1897 33.9059 23.9072 33.4938 23.561" +
  "C32.8527 23.0234 32.3947 22.7229 32.2023 21.7844C32.1199 21.3835 32.1656 20.7639 32.239 20.4087" +
  "C32.4038 19.6433 32.2206 19.1514 31.6803 18.7048C31.2406 18.3403 30.6819 18.2402 30.0682 18.2402" +
  "C29.8392 18.2402 29.6287 18.1399 29.4729 18.0579C29.2164 17.9304 29.0059 17.6116 29.2073 17.2197" +
  "C29.2714 17.0923 29.5829 16.7825 29.6561 16.7278C30.4896 16.2539 31.4513 16.4089 32.3397 16.7642" +
  "C33.1641 17.1013 33.7869 17.7209 34.6844 18.5955C35.6003 19.6523 35.7651 19.9441 36.2872 20.7366" +
  "C36.6995 21.3562 37.075 21.9939 37.3314 22.7229C37.4871 23.1785 37.2856 23.552 36.7452 23.7798Z";

// Upper-lip curve of the open smile for crisp smile definition at small sizes.
const LOGO_UPPER_LIP_D =
  "M4.1 15.25C5.9 14.8 7.3 14.78 8.42 14.92C13.41 15.65 17.66 17.88 21.22 21.42" +
  "C23.25 23.43 24.79 25.84 26.38 28.19C28.06 30.68 29.88 33.06 32.18 35.01";

const BASE_OUTER = parseSvgPath(LOGO_OUTER_D, 14)[0];
const BASE_SMILE = parseSvgPath(LOGO_SMILE_D, 14)[0];
const BASE_EYE_CRESCENT = parseSvgPath(LOGO_EYE_CRESCENT_D, 12)[0];
const BASE_UPPER_LIP = parseSvgPath(LOGO_UPPER_LIP_D, 14)[0];

// Sculpted clean cel highlights & underside shadow clipped inside the whale silhouette.
const BASE_DOME_SHEEN = parseSvgPath(
  "M5.0 12.2C7.4 7.4 12.2 4.8 18.0 4.5C20.5 4.4 22.7 4.9 24.2 5.8" +
  "C21.5 6.8 18.6 7.4 15.3 8.2C11.4 9.1 8.0 10.6 5.0 12.2Z",
  12,
)[0];

const BASE_TAIL_SHEEN = parseSvgPath(
  "M39.3 2.0C40.1 4.1 41.7 5.4 44.3 6.9C42.0 7.6 40.3 6.8 39.2 4.9C38.7 3.9 38.8 2.8 39.3 2.0Z",
  10,
)[0];

const BASE_TAIL_RIGHT_SHEEN = parseSvgPath(
  "M54.3 5.1C52.8 6.8 50.6 7.5 48.0 7.7C50.0 9.0 52.3 8.5 53.9 6.8C54.4 6.2 54.6 5.5 54.3 5.1Z",
  10,
)[0];

const BASE_LOWER_SHADE = parseSvgPath(
  "M3.0 30.0C8.0 37.8 15.8 41.5 24.0 41.2C29.4 41.0 34.4 38.5 39.4 33.4" +
  "C42.0 30.4 45.2 26.2 46.8 18.5C47.8 26.8 45.8 36.2 44.2 38.2" +
  "C39.2 42.5 23.0 43.2 12.2 40.2C6.4 38.2 3.8 34.4 3.0 30.0Z",
  12,
)[0];

// Trace from the narrow notch where the peduncle meets the back, around the
// two flukes, and down to the lower tail root. The rest is the original body.
// Matching cubic anchors interpolate the silhouette, never just the outline.
const tailStart = [40.647, 15.9441];
const tailRest = [
  [41.5,16.4,41.6,14.8,42.04,13.67], [42.3,12.4,36.3,10,37.43,4.97],
  [37.5,2.6,38.1,.6,39.25,.01], [40.4,.1,39.6,2.4,42.89,4.16],
  [44.4,4.9,45.5,6.2,45.81,7.79], [48.9,4.1,51.5,7.8,54.41,4.02],
  [56.5,1.8,56.6,4.2,56.19,4.85], [55.6,11.9,51.7,14,47.67,14.19],
  [47.2,14.24,47.12,14.4,47.13,14.8],
];
const tailRaised = [
  [43,15.2,43.8,11,44,8], [42.2,6,39.5,2.1,40,.2],
  [40.2,-2.6,41.4,-6.4,43.3,-9], [43.8,-9.4,44.2,-7.6,45,-6],
  [47,-3.4,48,-2,48.3,.4], [49.8,-2.8,54.4,-4.6,55.8,-7.2],
  [57,-8.3,57,-5.6,56.9,-4.2], [57.6,1.2,53.3,5.8,50.7,7.7],
  [49.7,10.2,49.2,13.8,47.13,14.8],
];
const tailImpact = [
  [44,17.5,46.5,23.2,49.3,26], [50,23.5,48.8,19.9,50.4,18.9],
  [51,18.5,52,20.6,53.2,21.5], [55.8,23.8,56.4,26,56,28.2],
  [56,29.6,55.5,30.4,54.7,31], [56,31.9,58.3,32.5,59.2,32.1],
  [60.6,31.4,60.5,32.9,59.5,34.3], [56.4,37.7,51.2,35.4,49,32.3],
  [46,30.2,44.4,25.1,44.6,23.5],
];
const tailCurled = [
  [43,16.6,47.1,13.2,47.8,10.9], [45.2,10.3,42.4,9.5,41.6,7],
  [40.8,5.2,41.6,2.5,42.4,1.5], [43.2,2,43.7,3.7,45,4.3],
  [46.8,5,48.6,6.4,49.6,8.1], [50,6.3,53,4.4,54.6,2.5],
  [55.6,.9,56.4,2.7,56.3,4.5], [57.2,9.5,54.2,13.4,51.3,14.5],
  [50.5,16.6,49.3,20.4,47.13,21],
];
const backJoin = BASE_OUTER.findIndex(([x,y]) => Math.abs(x - tailStart[0]) < .001 && Math.abs(y - tailStart[1]) < .001);
const bellyJoin = BASE_OUTER.findIndex(([x,y]) => Math.abs(x - 39.1907) < .001 && Math.abs(y - 33.1733) < .001);
const trunk = BASE_OUTER.slice(backJoin, bellyJoin + 1);
const tuckedFin = parseSvgPath(
  "M-2.7 1.5 C-5.8 -2.6 -4.4 -10 -.8 -14.4 C.8 -16.4 3.7 -17.3 5.1 -16.7 " +
  "C6.5 -16 5.3 -13.2 5.1 -11.4 C4.9 -6.4 3.4 -.5 1.2 1.6 C-.3 2.6 -1.6 2.5 -2.7 1.5Z",
  12,
)[0];

function posedTail(target, t) {
  const curves = target.map((segment, i) => segment.map((value, j) => tailRest[i][j] + (value - tailRest[i][j]) * t));
  let from = tailStart;
  const tail = [];
  for (const seg of curves) {
    tail.push(...sampleCubicCurve(...from, ...seg, 12).slice(1));
    from = seg.slice(4);
  }
  // The last handle bends the broad underside back into the belly instead of
  // pulling the lower fork into a thin strap at impact.
  const root = sampleCubicCurve(39.1907,33.1733, 43,29.2, from[0]-1,from[1]+5, ...from, 16);
  return [...trunk, ...root.slice(1), ...tail.reverse().slice(1)];
}

// ---------- Math & skeletal articulation ----------

function smoothstep(edge0, edge1, x) {
  const t = Math.max(0, Math.min(1, (x - edge0) / (edge1 - edge0)));
  return t * t * (3 - 2 * t);
}

function rotateAround(x, y, px, py, rad) {
  if (Math.abs(rad) < 1e-6) return [x, y];
  const c = Math.cos(rad);
  const s = Math.sin(rad);
  const dx = x - px;
  const dy = y - py;
  return [px + dx * c - dy * s, py + dx * s + dy * c];
}

// Maps logo coordinates [0..56.24] x [0..41.36] into cell coordinates with smooth
// anatomical articulation for the upturned split tail, dorsal fin, trailing flipper,
// breathing squash/stretch, pitch, lean, and jump lift.
function makeRig(W, H, pose) {
  // Exact 1.360 aspect fit inside the 12:13 cell with generous safe margin all around.
  const uScale = (W * 0.81) / 56.24;
  const baseLeft = W * 0.10;
  const groundY = H * 0.916;
  const baseTop = groundY - 41.36 * uScale;

  // Pivot for squash/stretch sits right on the whale's grounded chin bottom.
  const groundPivotX = baseLeft + 26.5 * uScale;
  const groundPivotY = groundY;
  // Center of mass for pitch/rotation.
  const bodyPivotX = baseLeft + 26.0 * uScale;
  const bodyPivotY = baseTop + 23.0 * uScale;

  const scaleX = pose.scaleX ?? 1;
  const scaleY = pose.scaleY ?? 1;
  const pitch = pose.pitch ?? 0;
  const tailAngle = pose.tailAngle ?? 0;
  const tailDrop = pose.tailDrop ?? 0;
  const backFinAngle = pose.backFinAngle ?? 0;
  const dorsalAngle = pose.dorsalAngle ?? 0;
  const dx = (pose.dx ?? 0) * (W / 120);
  const dy = (pose.dy ?? 0) * (H / 130);
  const jumpPx = (pose.jump ?? 0) * (H / 130);
  const leanX = (pose.lean ?? 0) * (W / 120);

  function deformLogo(lx, ly) {
    let x = lx;
    let y = ly;

    // 1. Upturned split tail rotation + optional droop around peduncle pivot (43.8, 16.4).
    //    Wide smoothstep blend keeps the tail peduncle completely kink-free.
    if (tailAngle !== 0 || tailDrop !== 0) {
      const tw = smoothstep(34.5, 41.8, x) * (1 - smoothstep(10.5, 19.0, y));
      if (tw > 1e-4) {
        if (tailAngle !== 0) [x, y] = rotateAround(x, y, 43.8, 16.4, tailAngle * tw);
        if (tailDrop !== 0) y += tailDrop * tw;
      }
    }

    // 2. Dorsal fin gentle tilt around (25.5, 5.2).
    if (dorsalAngle !== 0) {
      const dw = smoothstep(19.5, 22.5, x) * (1 - smoothstep(30.5, 33.0, x)) * (1 - smoothstep(4.2, 7.6, y));
      if (dw > 1e-4) [x, y] = rotateAround(x, y, 25.5, 5.2, dorsalAngle * dw);
    }

    // 3. Trailing lower-right pectoral flipper flex around (38.0, 34.4).
    if (backFinAngle !== 0) {
      const fw = smoothstep(35.2, 39.2, x) * smoothstep(31.2, 34.2, y);
      if (fw > 1e-4) [x, y] = rotateAround(x, y, 38.0, 34.4, backFinAngle * fw);
    }

    // Map into cell coordinates.
    let cx = baseLeft + x * uScale;
    let cy = baseTop + y * uScale;

    // 4. Squash & stretch anchored at the ground line so grounded poses stay planted.
    cx = groundPivotX + (cx - groundPivotX) * scaleX;
    cy = groundPivotY + (cy - groundPivotY) * scaleY;

    // 5. Gentle top-body shear for directional lean / gaze.
    if (leanX !== 0) {
      const topBias = smoothstep(groundY, baseTop, cy);
      cx += leanX * topBias;
    }

    // 6. Body pitch around center of mass.
    if (pitch !== 0) {
      [cx, cy] = rotateAround(cx, cy, bodyPivotX, bodyPivotY, pitch);
    }

    // 7. Pose translation & jump lift.
    cx += dx;
    cy += dy - jumpPx;
    return [cx, cy];
  }

  return {
    uScale,
    baseLeft,
    baseTop,
    groundY,
    map: deformLogo,
    poly: (pts) => transformPoly(pts, deformLogo),
  };
}

// ---------- Pose components ----------

function drawPectoralFlipper(canvas, rig, pose, colors, layer) {
  const { waveAngle, askRaise, swimPaddle, failedSplay } = pose;

  // Back layer (drawn behind outer body so waving/asking fin emerges cleanly from the side!).
  if (layer === "back") {
    if (waveAngle !== undefined) {
      // Friendly rounded whale flipper extending OUTWARD to the left from the cheek/shoulder!
      const pivot = [3.6, 22.8];
      const fin = parseSvgPath(
        "M4.2 24.4C-0.4 22.6 -4.6 18.2 -5.0 13.8C-5.3 11.4 -3.1 10.6 -1.2 11.8" +
        "C2.0 13.8 4.0 18.0 5.4 21.4Z",
        12,
      )[0];
      const moved = fin.map(([x, y]) => rotateAround(x, y, pivot[0], pivot[1], waveAngle));
      const pts = rig.poly(moved);
      canvas.stroke(pts, rig.uScale * 1.55, solid(colors.outline), { closed: true });
      canvas.fill(pts, linearGradient(pts[4][0], pts[4][1], pts[0][0], pts[0][1], [
        [0, colors.bodyLight],
        [0.6, colors.bodyMid],
        [1, colors.bodyDeep],
      ]));
      return;
    }
    if (askRaise) {
      // Flipper raised cleanly UP and OUT on the left side, clear of forehead & face.
      const pivot = [3.8, 20.6];
      const fin = parseSvgPath(
        "M4.6 22.2C0.0 18.8 -3.6 11.2 -2.4 5.8C-1.8 3.6 0.4 3.2 1.8 5.0" +
        "C4.2 8.2 5.6 14.0 6.2 19.4Z",
        12,
      )[0];
      const moved = fin.map(([x, y]) => rotateAround(x, y, pivot[0], pivot[1], pose.askSway ?? 0));
      const pts = rig.poly(moved);
      canvas.stroke(pts, rig.uScale * 1.55, solid(colors.outline), { closed: true });
      canvas.fill(pts, linearGradient(pts[4][0], pts[4][1], pts[0][0], pts[0][1], [
        [0, colors.bodyLight],
        [0.6, colors.bodyMid],
        [1, colors.bodyDeep],
      ]));
      return;
    }
    return;
  }

  // Front layer (paddling fin when swimming, or splayed fin when exhausted).
  if (failedSplay) {
    const raw = parseSvgPath(
      "M14.0 34.8C10.0 35.8 6.4 38.2 5.0 40.4C4.6 41.0 5.4 41.6 6.8 41.5C10.4 41.2 14.2 39.6 17.0 37.2Z",
      10,
    )[0];
    const pts = rig.poly(raw);
    canvas.stroke(pts, rig.uScale * 1.45, solid(colors.outline), { closed: true });
    canvas.fill(pts, solid(colors.bodyDeep));
    return;
  }

  if (swimPaddle !== undefined) {
    // Sleek hydrodynamic pectoral fin positioned cleanly aft of the open smile curve.
    const raw = parseSvgPath(
      "M27.8 31.6C31.0 32.8 33.6 35.4 34.0 37.8C34.2 39.0 32.8 39.7 31.2 39.1C28.4 38.0 26.2 35.4 25.8 32.6Z",
      10,
    )[0];
    const rotated = raw.map(([x, y]) => rotateAround(x, y, 27.0, 32.4, swimPaddle));
    const pts = rig.poly(rotated);
    canvas.stroke(pts, rig.uScale * 1.35, solid(colors.outline), { closed: true });
    canvas.fill(pts, linearGradient(pts[0][0], pts[0][1], pts[6][0], pts[6][1], [
      [0, colors.bodyLight],
      [0.6, colors.bodyMid],
      [1, colors.bodyDeep],
    ]));
  }
}

function drawEyeAndExpression(canvas, rig, pose) {
  // Official DeepSeek whale eye anchor: white crescent [29..37.5] x [16.3..24.2],
  // pupil/catchlight pocket at (30.2, 20.1).
  const lookX = pose.lookX ?? 0;
  const lookY = pose.lookY ?? 0;

  const crescentPts = rig.poly(
    BASE_EYE_CRESCENT.map(([x, y]) => [x + lookX * 0.42, y + lookY * 0.36]),
  );
  const eyeCenter = rig.map(30.1 + lookX * 1.15, 20.3 + lookY * 1.05);
  const eyeR = rig.uScale * 2.62;

  if (pose.face === "dazed") {
    canvas.fill(crescentPts, solid("#D9E6FF", 0.72));
    const s = rig.uScale * 2.35;
    const [ex, ey] = rig.map(30.2, 20.1);
    const lw = rig.uScale * 1.2;
    canvas.stroke([[ex - s, ey - s], [ex + s, ey + s]], lw, solid("#131F4A"));
    canvas.stroke([[ex + s, ey - s], [ex - s, ey + s]], lw, solid("#131F4A"));
    const brow = rig.poly(sampleQuadCurve(26.8, 15.6, 30.8, 17.2, 34.4, 15.4, 12));
    canvas.stroke(brow, rig.uScale * 0.78, solid("#1E318A", 0.85));
    return;
  }

  // Luminous signature DeepSeek white crescent accent framing the expressive eye.
  canvas.fill(crescentPts, solid("#F7FAFF", 0.96));

  // Soft warm rosy cheek blush for joyful / waving / sleeping / celebrating poses.
  if (pose.blush) {
    const [bx, by] = rig.map(24.8, 23.0);
    canvas.fillCircle(
      bx,
      by,
      rig.uScale * 2.6,
      radialGradient(bx, by, rig.uScale * 2.6, rig.uScale * 1.7, [
        [0, "#FF8DB2", pose.blush],
        [0.65, "#FF9EBD", pose.blush * 0.4],
        [1, "#FF9EBD", 0],
      ]),
    );
  }

  if (pose.face === "sleeping") {
    // Cozy relaxed downward-curved sleeping eyelid.
    const lid = rig.poly(sampleQuadCurve(27.3, 19.7, 30.3, 22.4, 33.2, 19.8, 14));
    canvas.stroke(lid, rig.uScale * 1.2, solid("#121F4D"));
    return;
  }

  if (pose.face === "happy" || pose.face === "blink") {
    // Joyful upward-arched smiling eyelid (^).
    const lift = pose.face === "happy" ? 1.9 : 1.25;
    const lid = rig.poly(sampleQuadCurve(27.2, 21.1, 30.2, 20.6 - lift * 1.8, 33.3, 21.2, 14));
    canvas.stroke(lid, rig.uScale * 1.2, solid("#121F4D"));
    return;
  }

  // Open / Focused / Curious eye: crisp deep-navy pupil + luminous catchlight.
  const rx = eyeR * (pose.face === "curious" ? 1.12 : 1.0);
  const ry = eyeR * (pose.face === "focused" ? 0.88 : pose.face === "curious" ? 1.14 : 1.02);
  const eyePoly = ellipsePoly(eyeCenter[0], eyeCenter[1], rx, ry, 28);
  canvas.fill(eyePoly, solid("#132254"));

  // Subtle lower sky-blue iris glint.
  const lowerGlow = ellipsePoly(
    eyeCenter[0] + rx * 0.14,
    eyeCenter[1] + ry * 0.36,
    rx * 0.48,
    ry * 0.28,
    16,
  );
  canvas.fill(lowerGlow, solid("#7BA8FF", 0.58));

  // Signature crisp white catchlight dot (echoing official logo Subpath 2) with gaze parallax.
  const shineX = eyeCenter[0] - rx * 0.27 + lookX * rig.uScale * 0.22;
  const shineY = eyeCenter[1] - ry * 0.27 + lookY * rig.uScale * 0.22;
  canvas.fillCircle(shineX, shineY, rig.uScale * 0.92, solid("#FFFFFF", 0.99));

  // Secondary tiny twinkle dot.
  canvas.fillCircle(
    eyeCenter[0] + rx * 0.31,
    eyeCenter[1] + ry * 0.26,
    rig.uScale * 0.38,
    solid("#DCEEFF", 0.9),
  );

  if (pose.face === "focused") {
    const brow = rig.poly(sampleQuadCurve(26.9, 17.5, 30.1, 17.1, 33.4, 15.8, 12));
    canvas.stroke(brow, rig.uScale * 0.98, solid("#132254"));
  }
}

function drawWorkConsole(canvas, W, H, pose) {
  // Sleek DeepSeek-styled mini laptop/terminal resting cleanly at lower-left front.
  const s = W / 120;
  const review = Boolean(pose.review);
  const bx = 13 * s;
  const by = (review ? 88 : 90) * (H / 130);
  const key = pose.i % 4;
  const tap = pose.i % 2;

  const screenOuter = roundedRectPoly(bx + 3 * s, by, 38 * s, 24 * s, 4.5 * s);
  canvas.stroke(screenOuter, 2.2 * s, solid("#172646"), { closed: true });
  canvas.fill(screenOuter, solid("#25395C"));

  const screenInner = roundedRectPoly(bx + 6 * s, by + 3 * s, 32 * s, 18 * s, 2.5 * s);
  canvas.fill(screenInner, solid(review ? "#152B4E" : "#10213D"));

  const line1 = review ? "#FFD470" : "#6CE0FF";
  const line2 = review ? "#7AE8FF" : "#97C4FF";
  const line3 = review ? "#A8F0D1" : "#64B5FF";
  const w1 = (16 + (key % 2) * 5) * s;
  const w2 = (11 + ((key + 1) % 3) * 4) * s;
  const w3 = (8 + (key % 3) * 4) * s;
  canvas.stroke([[bx + 9 * s, by + 7.5 * s], [bx + 9 * s + w1, by + 7.5 * s]], 2.0 * s, solid(line1));
  canvas.stroke([[bx + 9 * s, by + 12 * s], [bx + 9 * s + w2, by + 12 * s]], 1.9 * s, solid(line2));
  canvas.stroke([[bx + 9 * s, by + 16.5 * s], [bx + 9 * s + w3, by + 16.5 * s]], 1.9 * s, solid(line3));

  canvas.fillCircle(
    bx + 11.5 * s + w3,
    by + 16.5 * s,
    1.25 * s,
    solid(review ? "#FFE28A" : "#A6F4FF", key % 2 === 0 ? 1 : 0.35),
  );

  const basePoly = [
    [bx + 1.5 * s, by + 23.5 * s],
    [bx + 42.5 * s, by + 23.5 * s],
    [bx + 46.5 * s, by + 29.5 * s],
    [bx - 1.5 * s, by + 29.5 * s],
  ];
  canvas.stroke(basePoly, 2.1 * s, solid("#172646"), { closed: true });
  canvas.fill(basePoly, solid("#3F5B88"));

  for (let k = 0; k < 4; k++) {
    const kx = bx + (6 + k * 9) * s;
    const active = k === key;
    canvas.stroke(
      [[kx, by + 26.5 * s], [kx + 5 * s, by + 26.5 * s]],
      1.6 * s,
      solid(active ? (review ? "#FFD470" : "#7AE8FF") : "#9AB8DE", active ? 1 : 0.72),
    );
  }

  // Two cute little blue whale flippers tapping the keyboard alternately.
  const leftY = by + (22.5 + tap * 2.2) * s;
  const rightY = by + (24.7 - tap * 2.2) * s;
  const leftFin = ellipsePoly(bx + 12 * s, leftY, 5.2 * s, 3.0 * s, 18, 0.25);
  const rightFin = ellipsePoly(bx + 35 * s, rightY, 5.4 * s, 3.0 * s, 18, -0.25);
  for (const fin of [leftFin, rightFin]) {
    canvas.stroke(fin, 1.8 * s, solid("#1D318E"), { closed: true });
    canvas.fill(fin, solid("#5A78FF"));
  }
}

function drawMotionEffects(canvas, W, H, pose) {
  const s = W / 120;

  // 1. Crisp swimming slipstream bubbles & wake droplets behind the swishing tail (rows 1 & 2).
  if (pose.sprint) {
    const phase = pose.i / 8;
    const bubbles = [
      { x: 103.5 + Math.sin(phase * Math.PI * 2) * 3.0, y: 74 - (pose.i % 4) * 3.0, r: 3.3 },
      { x: 110.5 - (pose.i % 3) * 1.8, y: 61 + Math.cos(phase * Math.PI * 2) * 2.8, r: 2.3 },
      { x: 106.5 + ((pose.i + 1) % 3) * 1.4, y: 86 - (pose.i % 3) * 2.2, r: 1.9 },
    ];
    for (const b of bubbles) {
      const bx = b.x * s;
      const by = b.y * (H / 130);
      const br = b.r * s;
      canvas.stroke(ellipsePoly(bx, by, br, br, 16), 1.3 * s, solid("#3B5CE8", 0.8), { closed: true });
      canvas.fillCircle(bx, by, br, solid("#9ED8FF", 0.92));
      canvas.fillCircle(bx - br * 0.3, by - br * 0.3, br * 0.38, solid("#FFFFFF", 0.96));
    }
    const wakeY = (82 + (pose.i % 2) * 2.5) * (H / 130);
    const wake = sampleQuadCurve(95 * s, wakeY, 102 * s, wakeY - 1.5 * s, 109 * s, wakeY + 1 * s, 10);
    canvas.stroke(wake, 1.9 * s, solid("#4D79FF", 0.85));
    canvas.stroke(wake, 1.0 * s, solid("#BCE6FF", 0.95));
  }

  // 2. Exuberant twin water-fountain spout arcs during celebration breach (row 4).
  if (pose.spout > 0) {
    const originX = 48 * s;
    const originY = (46 - (pose.jump ?? 0)) * (H / 130);
    const k = pose.spout;
    const leftArc = sampleCubicCurve(
      originX, originY,
      originX - 4 * s * k, originY - 11.5 * s * k,
      originX - 14.5 * s * k, originY - 14.5 * s * k,
      originX - 20 * s * k, originY - 7.5 * s * k,
      16,
    );
    const rightArc = sampleCubicCurve(
      originX, originY,
      originX + 4 * s * k, originY - 12 * s * k,
      originX + 14 * s * k, originY - 15 * s * k,
      originX + 19.5 * s * k, originY - 8 * s * k,
      16,
    );
    for (const arc of [leftArc, rightArc]) {
      canvas.stroke(arc, 3.2 * s * k, solid("#2B4BC4", 0.55));
      canvas.stroke(arc, 2.0 * s * k, solid("#74C2FF", 0.98));
    }
    for (const [dx, dy, r] of [[-21, -5.5, 2.2], [20.5, -6, 2.1], [-10, -14.5, 1.8], [9.5, -15, 1.8], [0, -13, 1.9]]) {
      const px = originX + dx * s * k;
      const py = originY + dy * s * k;
      canvas.fillCircle(px, py, r * s * k, solid("#78C6FF", 0.96));
      canvas.fillCircle(px - 0.5 * s, py - 0.5 * s, r * 0.45 * s * k, solid("#FFFFFF", 0.98));
    }
  }

  // 3. Cheerful little wave mist droplets on peak greeting frames (row 3).
  if (pose.waveMist) {
    const ox = 52 * s;
    const oy = 39 * (H / 130);
    for (const [dx, dy, r] of [[-5, -5, 2.0], [5, -6, 1.8], [0, -10, 1.6]]) {
      canvas.fillCircle(ox + dx * s, oy + dy * s, r * s, solid("#7BC8FF", 0.92));
      canvas.fillCircle(ox + (dx - 0.5) * s, oy + (dy - 0.5) * s, r * 0.42 * s, solid("#FFFFFF", 0.96));
    }
  }

  // 4. Floating DeepSeek thinking sparkles during review / deep reasoning (row 8).
  if (pose.review) {
    const step = pose.i;
    const lift = (step % 4) * 2.0;
    const stars = [
      { x: 35 * s, y: (31 - lift) * (H / 130), r: step % 2 === 0 ? 4.4 * s : 3.4 * s, color: "#FFD66B" },
      { x: 52 * s, y: (24 - ((step + 2) % 4) * 1.6) * (H / 130), r: step % 2 === 1 ? 3.8 * s : 2.8 * s, color: "#7CE5FF" },
    ];
    for (const st of stars) {
      const starPoly = [
        [st.x, st.y - st.r],
        [st.x + st.r * 0.28, st.y - st.r * 0.28],
        [st.x + st.r, st.y],
        [st.x + st.r * 0.28, st.y + st.r * 0.28],
        [st.x, st.y + st.r],
        [st.x - st.r * 0.28, st.y + st.r * 0.28],
        [st.x - st.r, st.y],
        [st.x - st.r * 0.28, st.y - st.r * 0.28],
      ];
      canvas.stroke(starPoly, 1.35 * s, solid("#1E3184", 0.8), { closed: true });
      canvas.fill(starPoly, solid(st.color, 0.98));
    }
  }

  // 5. Classic translucent breathing sleep bubble floating near the front snout (row 11; no Zzz).
  if (pose.sleepBubble > 0) {
    const bx = 13.5 * s;
    const by = (76 - pose.sleepBubble * 2.0) * (H / 130);
    const br = (3.4 + pose.sleepBubble * 2.7) * s;
    canvas.stroke(ellipsePoly(bx, by, br, br, 20), 1.35 * s, solid("#3B5EE8", 0.72), { closed: true });
    canvas.fillCircle(bx, by, br, radialGradient(bx - br * 0.25, by - br * 0.25, br, br, [
      [0, "#FFFFFF", 0.94],
      [0.55, "#BBE4FF", 0.76],
      [1, "#79B0FF", 0.58],
    ]));
    canvas.fillCircle(bx - br * 0.3, by - br * 0.3, br * 0.28, solid("#FFFFFF", 0.98));
  }

  // 6. Subtle pulsing attention sparkle above the raised asking flipper (row 6).
  if (pose.askPulse > 0) {
    const ax = 15 * s;
    const ay = (37 - pose.askPulse * 2.2) * (H / 130);
    const ar = (2.2 + pose.askPulse * 0.9) * s;
    canvas.stroke(ellipsePoly(ax, ay, ar, ar, 14), 1.1 * s, solid("#2B4BC4", 0.75), { closed: true });
    canvas.fillCircle(ax, ay, ar, solid("#84CEFF", 0.95));
    canvas.fillCircle(ax - 0.5 * s, ay - 0.5 * s, ar * 0.4, solid("#FFFFFF", 0.98));
  }
}

// ---------- Single-frame renderer ----------

function activityPose(action, i) {
  const b = breath[i] ?? 0;
  switch (action) {
    case "sleep":
    case "lie": {
      const sleeping = action === "sleep";
      const inhale = sleeping ? sleepBreath[i] : b;
      return {
        scaleX: 0.98,
        scaleY: 0.8 + 0.018 * inhale,
        dx: -1,
        dy: 1,
        pitch: 0.2 - 0.018 * inhale,
        tailAngle: 0.39,
        tailDrop: 3.7,
        backFinAngle: 0.27,
        face: sleeping ? "sleeping" : "open",
        lookX: -0.8,
        lookY: -0.1,
      };
    }
    case "sit":
      return {
        dx: 1,
        dy: -3.5,
        scaleX: 0.89,
        scaleY: 0.98 + 0.014 * b,
        pitch: -0.19,
        tailAngle: -0.32 + b * 0.07,
        swimPaddle: 0.43 + b * 0.08,
        face: i === 4 ? "blink" : "open",
        lookX: -0.45 + b * 0.38,
        lookY: -0.45,
      };
    case "work":
      return {
        dx: 7,
        dy: -1,
        scaleX: 0.92,
        scaleY: 0.93,
        pitch: -0.065,
        tailAngle: -0.08 + 0.08 * Math.sin((i * Math.PI) / 4),
        lookX: -1.4,
        lookY: 1.3,
        face: "open",
      };
    case "focus":
      return {
        dx: 5 - b,
        scaleX: 0.92,
        scaleY: 0.94,
        pitch: -0.19 - 0.035 * b,
        tailAngle: -0.29 + 0.04 * b,
        lookX: -1.45,
        lookY: 1.2,
        face: "focused",
      };
    case "eat":
      return {
        dx: 5,
        scaleX: 0.94,
        scaleY: 0.94,
        pitch: -0.07 - 0.07 * scoop[i],
        tailAngle: -0.15 + 0.08 * scoop[i],
        lookX: -1.3,
        lookY: 1.15,
        face: i === 5 ? "happy" : "open",
      };
    case "drink":
      return {
        dx: 6,
        scaleX: 0.94,
        scaleY: 0.91,
        pitch: -0.09 - 0.08 * sip[i],
        tailAngle: -0.2 + 0.06 * sip[i],
        lookX: -1.2,
        lookY: 0.88,
        face: i === 3 ? "happy" : "open",
      };
    case "stretch":
      return {
        dx: 5.1,
        dy: -0.8,
        scaleX: 0.97,
        scaleY: 0.93 + 0.105 * reach[i],
        pitch: 0.09 + 0.12 * reach[i],
        tailAngle: -0.84 * reach[i],
        backFinAngle: -0.46 * reach[i],
        askRaise: true,
        askSway: -0.49 + 0.37 * reach[i],
        face: i === 3 ? "happy" : "open",
        lookY: -0.88,
      };
    case "yawn":
      return {
        dx: 2,
        scaleX: 0.96,
        scaleY: 0.91 + 0.04 * yawn[i],
        pitch: 0.14 * yawn[i],
        tailAngle: 0.12 * yawn[i],
        face: yawn[i] > 0.4 ? "sleeping" : "open",
        lookY: -0.45,
      };
  }
}

// Tapered, jointless flipper. The shoulder remains registered to the body
// while the narrow tip describes the spoon, cup or keyboard gesture.
function activeFin(p, root, tip, color, underside = false) {
  const dx = tip[0] - root[0],
    dy = tip[1] - root[1];
  const len = Math.hypot(dx, dy) || 1;
  const nx = -dy / len,
    ny = dx / len;
  const point = (t, offset) => [root[0] + dx * t + nx * offset, root[1] + dy * t + ny * offset].join(" ");
  p.path(
    `M${point(0, -2)} Q${point(0.36, -6)} ${point(0.9, -2.8)} Q${point(1.19, 0)} ${point(0.93, 2.4)} Q${point(0.46, 5.6)} ${point(0.07, 3.2)} Q${point(-0.12, 1)} ${point(0, -2)}Z`,
    underside ? color.bodyDeep : color.bodyMid,
    color.outline,
    2.1,
  );
  p.line(
    [
      [root[0] + dx * 0.26 + nx * -2.4, root[1] + dy * 0.26 + ny * -2.4],
      [root[0] + dx * 0.61 + nx * -2.2, root[1] + dy * 0.61 + ny * -2.2],
    ],
    1.3,
    color.bodyLight,
  );
}

function drawActivity(canvas, rig, pose, colors, scale) {
  const { state, i } = pose;
  const stage = (x = 0, y = 0, direction = 1) => pen(canvas, scale, x, y, direction);
  const at = (x, y) => rig.map(x, y).map((n) => n / scale);
  const p = stage();
  const near = at(27, 30);
  const mouth = at(10, 16.2);
  if (state === "sleep") {
    quilt(pen(canvas, scale, 40, 94, 1, 0.66), tide, sleepBreath[i], true);
  } else if (state === "lie") {
    activeFin(p, near, at(17, 35), colors);
  } else if (state === "work" || state === "focus") {
    const focus = state === "focus";
    const tap = [0, 0.9, 0.3, 0.08, 0.7, 0.18, 1, 0.5][i] * 3.5;
    laptop(stage(41, 91, -1), tide, i, focus);
    activeFin(p, at(9, 29), [36, focus ? 111 : 109 + tap], colors, true);
    activeFin(p, near, focus ? at(19, 25) : [49, 117 - tap], colors);
  } else if (state === "eat") {
    const bite = scoop[i];
    const tip = [29 + (mouth[0] - 29) * bite, 100 + (mouth[1] - 100) * bite];
    const handle = [48 + 4 * bite, 105 - 16 * bite];
    activeFin(p, at(12, 30), [13, 106], colors, true);
    bowl(stage(29, 105), tide);
    spoon(p, tide, handle, tip, i >= 1 && i <= 4);
    activeFin(p, near, handle, colors);
  } else if (state === "drink") {
    const lift = sip[i];
    const x = 32 - 2 * lift,
      y = 96 - 3 * lift;
    activeFin(p, at(9, 29), [x - 10, y + 8], colors, true);
    cup(stage(x, y), tide, [mouth[0] - x - 2 * (1 - lift), mouth[1] - y + 2 * (1 - lift)]);
    activeFin(p, near, [x + 8, y + 10], colors);
  } else if (state === "stretch") {
    activeFin(p, near, at(33 + 6 * reach[i], 36 - 14 * reach[i]), colors);
  } else if (state === "yawn") {
    // One fin brushes the cheek while the open smile widens into a yawn.
    const open = yawn[i];
    if (open > 0.15) {
      // Open the blue/white lip seam itself. A detached oval on the white
      // belly looks like another eye when reduced to desktop size.
      const gap = parseSvgPath(
        `M4.6 15.25 Q9 ${14.2 - open} 15.7 18.1 Q13 ${18.5 + 5.2 * open} 8 ${17.6 + 4.1 * open} Q5.4 ${16.1 + 2.8 * open} 4.6 15.25Z`,
        10,
      )[0];
      canvas.fill(rig.poly(gap), solid(colors.lip));
      const tongue = rig.poly(
        sampleQuadCurve(8, 16.4 + 3.8 * open, 9.7, 17.2 + 4.1 * open, 11.7, 17.2 + 3.6 * open, 8),
      );
      canvas.stroke(tongue, scale * 1.7, solid("#DBA3AB"));
    }
    activeFin(p, near, at(24 + 4 * open, 34 - 11 * open), colors);
  }
}

function renderWhaleFrame(pose, W = WHALE_CELL_WIDTH, H = WHALE_CELL_HEIGHT) {
  const canvas = new Canvas(W, H);
  const rig = makeRig(W, H, pose);
  const exhausted = pose.face === "dazed";

  // Palette anchored directly to DeepSeek's brand blue (#4D6BFE), with crisp
  // dimensional cel shading, deep-cobalt contour and sticker-clean light outer rim.
  const colors = exhausted
    ? {
      bodyLight: "#7C91D8",
      bodyMid: "#5D72CC",
      bodyDeep: "#4053AB",
      outline: "#223070",
      smileTop: "#EDF3FD",
      smileBot: "#CFDDF8",
      lip: "#2A3E92",
    }
    : {
      bodyLight: "#6F8CFF",
      bodyMid: "#4D6BFE",
      bodyDeep: "#3652DB",
      outline: "#1D318E",
      smileTop: "#F6FAFF",
      smileBot: "#DBE9FF",
      lip: "#2741B8",
    };

  const outerPts = rig.poly(pose.flukes ? posedTail(pose.flukes, pose.flex) : BASE_OUTER);
  const smilePts = rig.poly(BASE_SMILE);
  const domeSheenPts = rig.poly(BASE_DOME_SHEEN);
  const tailSheenPts = rig.poly(BASE_TAIL_SHEEN);
  const tailRightSheenPts = rig.poly(BASE_TAIL_RIGHT_SHEEN);
  const lowerShadePts = rig.poly(BASE_LOWER_SHADE);
  const upperLipPts = rig.poly(BASE_UPPER_LIP);

  if (pose.state === "sleep" || pose.state === "lie") pillow(pen(canvas,W/120,6,92),tide);
  if (pose.state === "sit") cushion(pen(canvas,W/120,54,114),tide);

  // 0. Back-layer animated pectoral flipper (waving / asking emerges cleanly behind body edge).
  drawPectoralFlipper(canvas, rig, pose, colors, "back");

  // 1. Crisp deep-cobalt outer contour behind fill.
  canvas.stroke(outerPts, rig.uScale * 1.55, solid(colors.outline), { closed: true });

  // 2. Main DeepSeek brand blue silhouette (#4D6BFE) + crisp sculpted shading clipped inside body.
  const bodyMask = canvas.fill(outerPts, solid(colors.bodyMid));

  // Subtle lower-belly/tail ocean depth shade.
  canvas.fill(lowerShadePts, solid(colors.bodyDeep, 0.72), bodyMask);

  // Soft glossy sheen along forehead dome & upturned split tail flukes.
  if (!exhausted) {
    canvas.fill(domeSheenPts, solid("#92ACFF", 0.56), bodyMask);
    if (!pose.flukes) {
      canvas.fill(tailSheenPts, solid("#9EB5FF", 0.48), bodyMask);
      canvas.fill(tailRightSheenPts, solid("#92ACFF", 0.42), bodyMask);
    }
  }

  // 3. Iconic sweeping open smile / lower-left jaw-belly cavity (luminous ice-white fill
  //    so the whale reads clearly as a joyful mascot over both dark and light desktops).
  const smileTopPt = rig.map(10, 15);
  const smileBotPt = rig.map(20, 36);
  canvas.fill(
    smilePts,
    linearGradient(smileTopPt[0], smileTopPt[1], smileBotPt[0], smileBotPt[1], [
      [0, colors.smileTop],
      [0.72, colors.smileTop],
      [1, colors.smileBot],
    ]),
    bodyMask,
  );

  // Crisp upper smile lip accent along the sweeping cheek curve.
  if (exhausted) {
    const wavy = rig.poly(sampleCubicCurve(9.5, 16.2, 16.5, 19.6, 20.5, 22.8, 28.0, 31.2, 18));
    canvas.stroke(wavy, rig.uScale * 0.95, solid(colors.lip, 0.85), { clipMask: bodyMask });
  } else {
    canvas.stroke(upperLipPts, rig.uScale * 0.85, solid(colors.lip, 0.72), { clipMask: bodyMask });
  }

  // 4. Expressive DeepSeek eye + signature white crescent highlight.
  drawEyeAndExpression(canvas, rig, pose);

  // 5. Front-layer articulated pectoral flipper (swim paddle, exhausted splay).
  drawPectoralFlipper(canvas, rig, pose, colors, "front");

  // 6. Sleek mini terminal + tapping flippers for working / review poses.
  if (pose.work) {
    drawWorkConsole(canvas, W, H, pose);
  }

  if (whaleTapRows.some(([state]) => state === pose.state)) drawWhaleTap(canvas, rig, pose, colors, W/120);
  if (ACTIVITIES[pose.state]) drawActivity(canvas, rig, pose, colors, W/120);

  // 7. State-specific dynamic effects (water bubbles, spout, sparkles, sleep bubble).
  drawMotionEffects(canvas, W, H, pose);

  // 8. Crisp luminous icy-white outer contrast halo so the blue silhouette pops
  //    effortlessly against dark wallpapers while staying clean on light ones.
  canvas.addOuterRim(1.25 * (W / 120), "#F0F6FF", 0.92);

  // 9. Mirror horizontally for running-right so the whale always swims head-first.
  if (pose.mirror) {
    canvas.mirrorHorizontal();
  }

  return canvas.toRgbaBytes();
}

// ---------- Codex poses followed by TokenLens activities ----------

// 16 clockwise gaze directions beginning at UP (row 9 col 0), matching
// scripts/pets/frames.mjs and app/src-tauri/src/pet/render.rs.
const GAZE_DIRECTIONS = Array.from({ length: 16 }, (_, idx) => {
  const angle = (idx / 16) * Math.PI * 2;
  return [Math.sin(angle), -Math.cos(angle)];
});

const IDLE_BREATH = [0, 0.4, 0.8, 1.0, 0.8, 0.4, 0, -0.2];

function sprintPose(i, mirror) {
  const phase = (i / 8) * Math.PI * 2;
  const wave = Math.sin(phase);
  const bob = Math.cos(phase);
  return {
    mirror,
    sprint: true,
    pitch: -0.14 + wave * 0.035,
    tailAngle: wave * 0.24,
    backFinAngle: -wave * 0.24,
    dorsalAngle: wave * 0.08,
    swimPaddle: -0.15 + Math.sin(phase + 0.9) * 0.35,
    scaleX: 1.045,
    scaleY: 0.945,
    dx: -1.5,
    dy: -2.4 + bob * 2.2,
    lookX: -1.35,
    lookY: -0.15,
    face: "open",
  };
}

function workPose(i, review) {
  const tap = i % 2;
  const beat = Math.sin((i / 8) * Math.PI * 2);
  return {
    work: true,
    review,
    pitch: review ? -0.055 : -0.035,
    tailAngle: beat * (review ? 0.14 : 0.10),
    scaleX: 0.98,
    scaleY: 1.0 + (review && i % 4 >= 2 ? 0.025 : tap * 0.012),
    dx: 3.5,
    dy: review && i % 4 >= 2 ? -1.4 : 0,
    lookX: -1.15,
    lookY: 0.95,
    face: review ? "focused" : "open",
  };
}

function gazePose(idx) {
  const [gx, gy] = GAZE_DIRECTIONS[idx];
  return {
    lookX: gx * 2.1,
    lookY: gy * 1.9,
    lean: gx * 4.5,
    pitch: gx * 0.065,
    tailAngle: -gx * 0.12 + gy * 0.07,
    scaleY: 1 - gy * 0.028,
    dy: gy * 2.1,
    face: "open",
  };
}

const whaleTapNames = ["喷水花", "吐泡泡", "摆尾拍水", "开心摇摆", "翻个跟头", "害羞"];
const lift = [0,.4,.82,1,.84,.55,.25,0];
const twist = [0,-.45,-1,-.38,.5,1,.44,0];

const whaleTapRows = [
  ["fountain", i => ({
    spray: [0,0,.36,.88,1,.8,.39,0][i], scaleY: [1,.86,.96,1.05,1,1,1,1][i],
    jump: [0,0,2,7,8,4,1,0][i], face: lift[i] ? "happy" : "open",
  })],
  ["bubble-kiss", i => ({ bubbles: i, lookX: -1.2 * lift[i], pitch: -.07 * lift[i] })],
  ["tail-slap", i => ({
    flukes: i === 0 || i === 7 ? null : i < 4 ? tailRaised : tailImpact,
    flex: [0, .5, .91, 1, .37, 1, .48, 0][i],
    dx: [0,-1,-2,-2,-3,-6,-2,0][i], jump: [0,0,1,1,0,0,4,0][i],
    scaleX: 1 - .12 * lift[i], scaleY: [1,1,1.03,1.03,1,.88,.99,1][i],
    splash: [0,0,0,0,0,1,.70,0][i],
  })],
  ["fin-dance", i => ({
    scaleX: 1 - .16 * lift[i], dx: 4 * lift[i], pitch: .09 * twist[i], lean: 1.5 * twist[i], tailAngle: .23 * twist[i],
    waveAngle: lift[i] ? .08+.52*twist[i] : undefined, swimPaddle: lift[i] ? .5 * twist[i] : undefined,
    face: lift[i] ? "happy" : "open", blush: .8 * lift[i],
  })],
  glanceRow(gazePose),
  ["somersault", i => ({
    pitch: [0,.24,.98,2.2,3.42,4.82,5.94,2*Math.PI][i],
    jump: [0,2,15,22,18,18,7,0][i], scaleX: 1-.13*lift[i], scaleY: 1-.11*lift[i],
    tailAngle: -.18 * lift[i],
  })],
  ["shy-fin", i => ({
    shy: lift[i], flukes: lift[i] ? tailCurled : null, flex: lift[i], scaleY: 1-.08*lift[i],
    face: lift[i] > .4 ? "blink" : "open", blush: lift[i],
  })],
];

function drawWhaleTap(canvas, rig, pose, colors, scale) {
  const p = pen(canvas, scale);
  const at = (x,y) => rig.map(x,y).map(n => n / scale);
  function drop(x, y, r) {
    const shape = ellipsePoly(x*scale,y*scale,r*scale,(r+1)*scale);
    canvas.stroke(shape, 1.8*scale, solid("#3652AB"), {closed:true});
    canvas.fill(shape, solid("#8DE7FF"));
  }
  if (pose.spray) {
    const [x,y] = at(16,4), k = pose.spray;
    for (const d of [-1,1]) {
      const jet = sampleQuadCurve(x,y, x+d*4*k,y-42*k, x+d*19*k,y-24*k);
      for (const [w,c] of [[4.4,"#3652AB"],[2.7,"#8DE7FF"]]) p.line(jet,w,c);
      drop(x+d*(20*k + Math.max(0,pose.i-4)*3), y-23*k + Math.max(0,pose.i-4)*2, 1.8);
    }
  }
  if (pose.bubbles > 0 && pose.bubbles < 7) {
    for (let j=0;j<3;j++) {
      const age = pose.i - j;
      if (age < 1) continue;
      const x = 16 + 1.9*age + 5*Math.sin(j*2), y = 76 - 9.3*age;
      const r = 2.2 + j*1.1 + age*.52;
      if (pose.i === 6 && j === 2) {
        for(let n=0;n<5;n++) {
          const a = n*2*Math.PI/5;
          p.line([[x+Math.cos(a)*4,y+Math.sin(a)*4],[x+Math.cos(a)*7,y+Math.sin(a)*7]], 2, "#429BD1");
        }
      } else {
        const ring = ellipsePoly(x*scale,y*scale,r*scale,r*scale);
        canvas.fill(ring, solid("#A7ECFF",.66));
        canvas.stroke(ring, 1.5*scale, solid("#458BC3"), {closed:true});
        p.line([[x-r*.52,y-r*.1],[x-r*.18,y-r*.59]],1.5,"#FFFFFF");
      }
    }
  }
  if (pose.splash) {
    const spread = pose.i === 5 ? 1 : 1.3;
    const x = 90, y = pose.i === 5 ? 115 : 117, k = pose.splash;
    for (const side of [-1, 1]) {
      const water = pen(canvas, scale, x, y, side * spread, k);
      water.path("M0 1 C3 -2 8 -18 16 -17 C19 -16 19 -12 17 -12 C15 -11 15 -15 13 -13 C8 -9 8 -1 2 1Z",
        "#9ED8FF", "#2741B8", 1.9);
      drop(x+side*18*spread, y-21*k, 2.6*k);
      drop(x+side*12*spread, y-25*k, 1.5*k);
    }
  }
  if (pose.shy) {
    const k = pose.shy;
    const root = [29, 31];
    const place = ([x,y]) => {
      const [u,v] = rotateAround(x,y,0,0,2.35*(1-k)+.08);
      return [root[0]+u, root[1]+v];
    };
    const cheek = rig.poly(ellipsePoly(23,25.5,5.7*k,3.2*k,32,-.13));
    canvas.fill(cheek, solid("#F883A1"));
    const flipper = rig.poly(tuckedFin.map(place));
    canvas.stroke(flipper, rig.uScale*1.65, solid(colors.outline), {closed:true});
    canvas.fill(flipper, solid(colors.bodyLight));
    const seam = [[-2.3,-5.7],[-1.5,-8.5],[.2,-11.1]].map(place);
    canvas.stroke(rig.poly(seam), rig.uScale*1.3, solid("#A7BCFF"));
  }
}

export const WHALE_STATE_ROWS = [
  // Row 0: idle (col 0 = serene resting; col 2 = web blink; col 6 = macOS blink)
  ["idle", (i) => {
    const b = IDLE_BREATH[i];
    return {
      scaleX: 1 - b * 0.012,
      scaleY: 1 + b * 0.024,
      tailAngle: Math.sin((i / 8) * Math.PI * 2) * 0.055,
      face: i === 2 || i === 6 ? "blink" : "open",
    };
  }],
  // Row 1: running-right (swims head-first to the right)
  ["running-right", (i) => sprintPose(i, true)],
  // Row 2: running-left (swims head-first to the left)
  ["running-left", (i) => sprintPose(i, false)],
  // Row 3: waving (tap greeting with friendly outward-waving pectoral flipper)
  ["waving", (i) => {
    const waveSeq = [-0.26, 0.34, -0.22, 0.36, -0.22, 0.32, -0.18, -0.26];
    const peak = i >= 1 && i <= 6;
    return {
      dx: 1.8,
      pitch: peak ? 0.065 : 0.02,
      tailAngle: peak ? 0.11 + (i % 2) * 0.06 : 0.03,
      waveAngle: waveSeq[i],
      scaleX: 0.94,
      scaleY: peak ? 1.02 : 1.0,
      dy: peak ? -1.0 : 0,
      face: i >= 2 && i <= 5 ? "happy" : "open",
      blush: peak ? 0.44 : 0,
      waveMist: i === 2 || i === 4,
    };
  }],
  // Row 4: jumping (celebration breach with twin water fountain at apex)
  ["jumping", (i) => {
    const jumps = [0, 5.5, 12.5, 18.0, 18.0, 12.0, 5.0, 0];
    const sqY = [0.92, 1.05, 1.07, 1.04, 1.04, 1.02, 0.98, 0.91][i];
    const sqX = [1.04, 0.96, 0.95, 0.97, 0.97, 0.98, 1.01, 1.04][i];
    const pitch = [-0.04, 0.11, 0.13, 0.08, 0.04, -0.05, -0.08, -0.03][i];
    const tail = [-0.14, -0.16, -0.08, 0.14, 0.18, 0.06, -0.08, -0.10][i];
    const spout = [0, 0, 0.55, 1.0, 0.95, 0.45, 0, 0][i];
    return {
      jump: jumps[i],
      scaleX: sqX,
      scaleY: sqY,
      pitch,
      tailAngle: tail,
      spout,
      blush: i >= 2 && i <= 5 ? 0.45 : 0,
      face: i === 3 || i === 4 ? "happy" : i === 7 ? "blink" : "open",
    };
  }],
  // Row 5: failed (exhausted / quota 100% — slumped low with smooth droopy tail)
  ["failed", (i) => {
    const heave = [0, 0.5, 1.0, 0.7, 0.2, 0, 0.6, 0.9][i];
    return {
      scaleX: 1.04 + heave * 0.015,
      scaleY: 0.79 - heave * 0.035,
      pitch: -0.055,
      tailAngle: -0.18 - heave * 0.04,
      tailDrop: 2.8 + heave * 0.6,
      dorsalAngle: -0.16,
      failedSplay: true,
      dy: 1.0,
      face: "dazed",
    };
  }],
  // Row 6: waiting (attention / needs action — raised side flipper + curious gaze)
  ["waiting", (i) => {
    const b = IDLE_BREATH[i];
    const sway = Math.sin((i / 8) * Math.PI * 2) * 0.16;
    return {
      dx: 1.6,
      askRaise: true,
      askSway: sway,
      askPulse: 0.5 + 0.5 * Math.sin((i / 8) * Math.PI * 2),
      pitch: 0.065,
      tailAngle: 0.13 + b * 0.04,
      scaleX: 0.94,
      scaleY: 1.02 + b * 0.02,
      lookX: -0.7,
      lookY: -0.95,
      face: i === 6 ? "blink" : "curious",
    };
  }],
  // Row 7: running (working at mini terminal)
  ["running", (i) => workPose(i, false)],
  // Row 8: review (thinking deeply at mini terminal with glowing sparkles)
  ["review", (i) => workPose(i, true)],
  // Row 9: look-up-half (clockwise 0..7 starting at UP)
  ["look-up-half", (i) => gazePose(i)],
  // Row 10: look-down-half (clockwise 8..15 starting at DOWN)
  ["look-down-half", (i) => gazePose(i + WHALE_COLUMNS)],
  ...Object.keys(ACTIVITIES).map(action => [action, i => activityPose(action, i)]),
  ...whaleTapRows,
];

// The crown follows the same rig as the head. Each guide describes both ends
// of its attachment line in the existing cell's coordinate system.
export function whaleCrownGuides() {
  return WHALE_STATE_ROWS.map(([state, makePose]) =>
    Array.from({ length: WHALE_COLUMNS }, (_, i) => {
      if (i >= (ACTIVITIES[state]?.frames ?? tapFrameCount(state))) return null;
      const pose = makePose(i);
      const rig = makeRig(WHALE_CELL_WIDTH, WHALE_CELL_HEIGHT, pose);
      const point = (x) => {
        const [px, py] = rig.map(x, 3.0);
        return [pose.mirror ? WHALE_CELL_WIDTH - px : px, py];
      };
      const points = [point(17 - 3.5), point(17 + 3.5)];
      return pose.mirror ? points.reverse() : points;
    }),
  );
}

export function renderWhaleAtlas(cellWidth = WHALE_CELL_WIDTH, cellHeight = WHALE_CELL_HEIGHT) {
  const rows = WHALE_STATE_ROWS.map(([state, makePose]) =>
    Array.from({ length: WHALE_COLUMNS }, (_, i) =>
      i >= (ACTIVITIES[state]?.frames ?? tapFrameCount(state)) ? null :
        renderWhaleFrame({ state, i, ...makePose(i) }, cellWidth, cellHeight)),
  );
  return {
    cellWidth,
    cellHeight,
    rows,
    main: rows.slice(0, 11),
    sleeping: rows[11],
  };
}

export function buildWhaleManifest() {
  return {
    id: "deepseek-whale",
    displayName: "DeepSeek 小鲸鱼",
    description: "致敬 DeepSeek 标志性翘尾微笑蓝鲸形象，平滑曲线绘制，游动摆尾、抱终端工作。",
    spriteVersionNumber: 2,
    spritesheetPath: "spritesheet.webp",
    rows: WHALE_ROWS,
    cellWidth: WHALE_CELL_WIDTH,
    cellHeight: WHALE_CELL_HEIGHT,
    tokenlens: {
      sleepRow: 11,
      activities: ACTIVITIES,
      tapClips: tapClips(whaleTapNames),
      pixelArt: false,
      anchors: { hatY: 78, neckY: 164, eyeY: 130 },
      attribution: {
        owner: "Hangzhou DeepSeek Artificial Intelligence Co., Ltd.",
        product: "DeepSeek",
        kind: "tribute",
      },
    },
  };
}

const PINNED_WHALE_COLORS = [
  ...Object.values(tide),
  "#4D6BFE", "#3652DB", "#1D318E", "#132254", "#FFFFFF", "#F6FAFF", "#F7FAFF",
  "#DBE9FF", "#F0F6FF", "#92ACFF", "#FFD66B", "#7CE5FF", "#6CE0FF", "#74C2FF",
  "#9ED8FF", "#10213D", "#25395C", "#3F5B88", "#5D72CC", "#223070",
];

export function generateWhaleAssets() {
  const manifest = buildWhaleManifest();
  const atlas = renderWhaleAtlas(WHALE_CELL_WIDTH, WHALE_CELL_HEIGHT);
  const fullSheet = composeRgbaSheet(atlas.rows, WHALE_CELL_WIDTH, WHALE_CELL_HEIGHT);
  const spritesheetPng = encodeIndexedRgbaPng(fullSheet, 256, PINNED_WHALE_COLORS, 20 * WHALE_CELL_HEIGHT, {
    y: 26 * WHALE_CELL_HEIGHT, height: WHALE_CELL_HEIGHT, inks: ["#F883A1", "#E999AC", "#BC748B"],
  });

  // Previews sized cleanly to 96×104 per cell to match existing preview layout:
  // - contact sheet: 8 × 11 main rows (768 × 1144) on transparent background
  // - states strip:  8 key states × 2 rows (light #f4efe6 & dark #1c1a17, 768 × 208)
  const previewW = 96;
  const previewH = 104;
  const resizeCell = (cell) => resampleRgba(cell, WHALE_CELL_WIDTH, WHALE_CELL_HEIGHT, previewW, previewH);
  const contactRows = atlas.main.map((row) => row.map(resizeCell));
  const contactPng = encodeIndexedRgbaPng(composeRgbaSheet(contactRows, previewW, previewH), 256, PINNED_WHALE_COLORS);

  const keyCells = [
    atlas.rows[0][0],  // idle
    atlas.rows[3][2],  // waving
    atlas.rows[4][3],  // jumping apex
    atlas.rows[5][2],  // exhausted
    atlas.rows[6][0],  // waiting
    atlas.rows[7][2],  // working
    atlas.rows[8][3],  // thinking / review
    atlas.rows[11][0], // sleeping
  ].map(resizeCell);
  const statesPng = encodeIndexedRgbaPng(
    composeRgbaSheet([keyCells, keyCells], previewW, previewH, ["#f4efe6", "#1c1a17"]),
    256,
    ["#f4efe6", "#1c1a17", ...PINNED_WHALE_COLORS],
  );

  return {
    manifest,
    spritesheet: losslessWebp(spritesheetPng),
    contactPng,
    statesPng,
    atlas,
  };
}

export default {
  id: "deepseek-whale",
  group: "official",
  displayName: "DeepSeek 小鲸鱼",
  description: "致敬 DeepSeek 标志性翘尾微笑蓝鲸形象，平滑曲线绘制，游动摆尾、抱终端工作。",
  anchors: { hatY: 78, neckY: 164, eyeY: 130 },
  attribution: {
    owner: "Hangzhou DeepSeek Artificial Intelligence Co., Ltd.",
    product: "DeepSeek",
    kind: "tribute",
  },
  provenance: WHALE_PROVENANCE,
  customRenderer: generateWhaleAssets,
};
