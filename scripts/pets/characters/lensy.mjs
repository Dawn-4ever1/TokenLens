import { glanceRow, tapClips, tapFrameCount } from "../tap-art.mjs";
import {
  ACTIVITIES, bowl, breath, cushion, laptop, mug, pen, pillow, quilt, reach, scoop, sip, sleepBreath, spoon, studio, yawn,
} from "../activity-art.mjs";
// TokenLens original desktop pet character: 小镜 (lensy)
// High-resolution anti-aliased vector renderer reusing the shared pure-Node
// rasterizer (../deepseek-whale-raster.mjs) and customRenderer pipeline.
//
// Design identity: friendly walking prime camera lens — matte graphite barrel
// with sculpted focus-grip lugs and lens-mount dot, broken warm-cream machined
// bezel ring, concentric multi-coated amber/orange glass eye with controlled
// optical speculars, expressive shutter eyelids and iris, and distinct stubby
// articulated feet/hands across Codex v2 poses and TokenLens activities.

import {
  Canvas,
  composeRgbaSheet,
  ellipsePoly,
  encodeIndexedRgbaPng,
  radialGradient,
  resampleRgba,
  roundedRectPoly,
  sampleQuadCurve,
  solid,
  transformPoly,
} from "../deepseek-whale-raster.mjs";

// 5× the legacy 24×26 grid (exact 12:13 cell aspect ratio, 960×2600 atlas).
// Renders 1:1 at Large (120×130) and downscales cleanly to Medium (96×104) and
// Small (72×78) while staying compact in memory (~9.5 MiB decoded) and on disk.
export const LENSY_CELL_WIDTH = 120;
export const LENSY_CELL_HEIGHT = 130;
export const LENSY_COLUMNS = 8;
export const LENSY_ROWS = 27;

// Anchors in 192×208 reference coordinates (divided by 208 by web & macOS renderers):
// - hatY 52  -> y ≈ 32.5 in 120×130 cell (top edge of lens barrel dome)
// - eyeY 108 -> y ≈ 67.5 in 120×130 cell (optical center of amber glass eye)
// - neckY 158 -> y ≈ 98.8 in 120×130 cell (lower housing collar just below bezel)
export const LENSY_ANCHORS = { hatY: 52, neckY: 158, eyeY: 108 };

// ---------- Geometry & rig helpers ----------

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

// Smooth superellipse / squircle-round lens barrel silhouette.
function superEllipsePoly(cx, cy, rx, ry, power = 2.16, segments = 64) {
  const pts = [];
  const exp = 2 / power;
  for (let i = 0; i < segments; i++) {
    const a = (i / segments) * Math.PI * 2;
    const ca = Math.cos(a);
    const sa = Math.sin(a);
    const x = Math.sign(ca) * Math.pow(Math.abs(ca), exp) * rx;
    const y = Math.sign(sa) * Math.pow(Math.abs(sa), exp) * ry;
    pts.push([cx + x, cy + y]);
  }
  return pts;
}

// Samples a circular/elliptical arc from angle a0 to a1 (in radians).
function arcPoints(cx, cy, rx, ry, a0, a1, steps = 20) {
  const pts = [];
  for (let i = 0; i <= steps; i++) {
    const a = a0 + ((a1 - a0) * i) / steps;
    pts.push([cx + Math.cos(a) * rx, cy + Math.sin(a) * ry]);
  }
  return pts;
}

// Builds a closed curved crescent/arc ribbon between two radii across [a0, a1].
function arcBandPoly(cx, cy, rxOuter, ryOuter, rxInner, ryInner, a0, a1, steps = 20) {
  const outer = arcPoints(cx, cy, rxOuter, ryOuter, a0, a1, steps);
  const inner = arcPoints(cx, cy, rxInner, ryInner, a1, a0, steps);
  return [...outer, ...inner];
}

// Builds a four-pointed star polygon for celebratory / thinking glints.
function sparklePoly(cx, cy, r, waist = 0.28) {
  return [
    [cx, cy - r],
    [cx + r * waist, cy - r * waist],
    [cx + r, cy],
    [cx + r * waist, cy + r * waist],
    [cx, cy + r],
    [cx - r * waist, cy + r * waist],
    [cx - r, cy],
    [cx - r * waist, cy - r * waist],
  ];
}

// Capsule-shaped shoe/foot polygon with a gently flattened sole.
function footPoly(cx, cy, rx, ry, tilt = 0) {
  const pts = [];
  const steps = 28;
  const cos = Math.cos(tilt);
  const sin = Math.sin(tilt);
  for (let i = 0; i < steps; i++) {
    const a = (i / steps) * Math.PI * 2;
    const ca = Math.cos(a);
    const sa = Math.sin(a);
    const sy = sa > 0 ? sa * 0.78 : sa * 1.05;
    const lx = ca * rx;
    const ly = sy * ry;
    pts.push([cx + lx * cos - ly * sin, cy + lx * sin + ly * cos]);
  }
  return pts;
}

// Base logical coordinate system is 120×130. All geometry scales proportionally.
function makeRig(W, H, pose) {
  const sx = W / 120;
  const sy = H / 130;
  const s = (sx + sy) * 0.5;

  const groundY = 120.0;
  const bodyCx = 60.0;
  const bodyCy = 67.5;

  const scaleX = pose.scaleX ?? 1;
  const scaleY = pose.scaleY ?? 1;
  const pitch = pose.pitch ?? 0;
  const leanX = pose.lean ?? 0;
  const dx = pose.dx ?? 0;
  const dy = pose.dy ?? 0;
  const jump = pose.jump ?? 0;

  // Torso mapping: squash/stretch anchored on the ground baseline, gentle top shear,
  // center-of-mass pitch, translation, and jump lift.
  function mapBody(bx, by) {
    let x = bx;
    let y = by;
    x = bodyCx + (x - bodyCx) * scaleX;
    y = groundY + (y - groundY) * scaleY;
    if (leanX !== 0) {
      const topBias = smoothstep(groundY, 30, y);
      x += leanX * topBias;
    }
    if (pitch !== 0) {
      [x, y] = rotateAround(x, y, bodyCx, bodyCy + 6, pitch);
    }
    x += dx;
    y += dy - jump;
    return [x * sx, y * sy];
  }

  // Stage mapping: keeps feet & props aligned to ground/stage while honoring jump.
  function mapStage(bx, by) {
    return [bx * sx, (by - jump) * sy];
  }

  return {
    sx,
    sy,
    s,
    groundY,
    bodyCx,
    bodyCy,
    mapBody,
    mapStage,
    bodyPoly: (pts) => transformPoly(pts, mapBody),
    stagePoly: (pts) => transformPoly(pts, mapStage),
  };
}

// ---------- Palette (crisp industrial cel-art colors for sharp rendering & compact PNG) ----------

function getPalette(exhausted, sleeping) {
  return {
    outline: "#13100E",
    rimHalo: "#F0E8DA",
    // Matte graphite camera housing
    shellBase: exhausted ? "#302C29" : "#25201D",
    shellLight: exhausted ? "#433E3A" : "#3E3731",
    shellDeep: "#161311",
    shellRimLight: "#655B52",
    lugFill: "#322B26",
    lugHighlight: "#594F46",
    mountDot: exhausted ? "#B3754F" : "#EE7E39",
    mountDotGlint: "#FFE5C4",
    // Warm cream machined bezel ring
    bezelBase: exhausted ? "#D4C9B8" : "#EDE3D2",
    bezelLight: exhausted ? "#E6DDD0" : "#FAF5EA",
    bezelShade: exhausted ? "#AEA291" : "#C9B9A1",
    bezelGroove: "#241F1B",
    bezelNotch: "#584E44",
    // Inner recessed optical baffle well
    wellFill: "#1A1513",
    wellInner: "#28201B",
    baffleBronze: "#74543B",
    // Concentric multi-coated amber/orange optical glass eye
    glassEdge: exhausted ? "#7A482E" : sleeping ? "#93431B" : "#BA4D1D",
    glassCore: exhausted ? "#BA7F59" : sleeping ? "#CE7638" : "#EC843B",
    glassWarm: exhausted ? "#CE9771" : sleeping ? "#DF8E4E" : "#F6A454",
    glassTopSheen: exhausted ? "#DFB392" : sleeping ? "#EBAD70" : "#FBC47C",
    causticGlow: exhausted ? "#DFB99C" : "#FFE09E",
    opticRingLight: "#FFD494",
    opticRingDark: "#8B3414",
    // Expressive iris / pupil / optical shutter eyelids
    irisRim: "#5A2411",
    pupilCore: "#1E100A",
    catchlight: "#FFFDF7",
    catchlightSoft: "#FFE3B4",
    lidBase: "#2B2520",
    lidShade: "#1C1815",
    lidEdge: "#9E8D7B",
    lashLine: "#1E100A",
    lashGlow: "#F7B168",
    blush: "#FF8F66",
    // Articulated limbs
    limbBase: "#28231F",
    limbLight: "#3F3731",
    limbDeep: "#171412",
    cuffCream: "#EDE4D4",
    soleCream: "#DFD3BF",
  };
}

// ---------- Component drawers ----------

function drawSingleFoot(canvas, rig, colors, { ankleX, ankleY, fx, fy, rx, ry, tilt, legMode = "body" }) {
  const { s } = rig;
  const footStroke = 2.4 * s;
  const legStart = legMode === "stage" ? rig.mapStage(ankleX, ankleY) : rig.mapBody(ankleX, ankleY);
  const legEnd = rig.mapStage(fx, fy - 0.8);

  // Sturdy short articulated leg stem joining barrel bottom to shoe.
  canvas.stroke([legStart, legEnd], 8.2 * s, solid(colors.outline));
  canvas.stroke([legStart, legEnd], 4.8 * s, solid(colors.limbBase));

  // Rounded walking shoe with warm cream sole trim & subtle toe gleam.
  const pts = rig.stagePoly(footPoly(fx, fy, rx, ry, tilt));
  canvas.stroke(pts, footStroke, solid(colors.outline), { closed: true });
  const mask = canvas.fill(pts, solid(colors.limbBase));

  // Subtle upper shoe cel highlight.
  const [hx, hy] = rig.mapStage(fx - 1.8, fy - 1.8);
  canvas.fillCircle(hx, hy, 2.3 * s, solid(colors.limbLight, 0.9), mask);

  // Warm cream sole edge for crisp grounding on both light & dark wallpapers.
  const [sx0, sy0] = rotateAround(-(rx - 1.8), ry * 0.50, 0, 0, tilt);
  const [sx1, sy1] = rotateAround(rx - 1.8, ry * 0.50, 0, 0, tilt);
  canvas.stroke(
    rig.stagePoly([[fx + sx0, fy + sy0], [fx + sx1, fy + sy1]]),
    2.2 * s,
    solid(colors.soleCream, 0.94),
    { clipMask: mask },
  );
}

function drawFeet(canvas, rig, pose, colors) {
  if (pose.face === "dazed") {
    // Exhausted: slumped low with little boots splayed outward AND clearly attached to body!
    drawSingleFoot(canvas, rig, colors, {
      ankleX: 43.0, ankleY: 103.5, fx: 31.5, fy: 115.6, rx: 8.8, ry: 5.2, tilt: -0.22,
    });
    drawSingleFoot(canvas, rig, colors, {
      ankleX: 77.0, ankleY: 103.5, fx: 88.5, fy: 115.6, rx: 8.8, ry: 5.2, tilt: 0.22,
    });
    return;
  }

  if (pose.face === "sleeping") {
    // Sleeping: short tucked legs + flat cozy boots solidly connected under the settled barrel.
    drawSingleFoot(canvas, rig, colors, {
      ankleX: 46.5, ankleY: 102.0, fx: 44.5, fy: 115.4, rx: 8.4, ry: 5.1, tilt: 0.05,
    });
    drawSingleFoot(canvas, rig, colors, {
      ankleX: 73.5, ankleY: 102.0, fx: 75.5, fy: 115.4, rx: 8.4, ry: 5.1, tilt: -0.05,
    });
    return;
  }

  const baseFeet = [
    { side: -1, x: 45.5 },
    { side: 1, x: 74.5 },
  ];

  // Smooth 8-frame alternating running gait.
  const strideRaise = [0.0, 0.5, 3.6, 7.2, 7.8, 4.2, 0.8, 0.0];
  const strideMove = [3.8, 6.8, 7.4, 4.0, -1.6, -5.6, -5.4, -1.2];
  const strideTilt = [0.12, 0.18, 0.24, 0.08, -0.18, -0.25, -0.16, 0.02];

  for (const [idx, f] of baseFeet.entries()) {
    let fx = f.x + (pose.footShiftX ?? 0);
    let fy = 115.0;
    let tilt = f.side * -0.04;
    let ankleX = f.side < 0 ? 47.0 : 73.0;
    let ankleY = 99.5;

    if (pose.stride) {
      fx += f.side * pose.stride * 5;
      fy -= Math.max(0, f.side * pose.stride) * 5;
    } else if (pose.sprint) {
      const phase = ((pose.i ?? 0) + idx * 4) % 8;
      fx += strideMove[phase];
      fy -= strideRaise[phase];
      tilt = strideTilt[phase];
      ankleX = (f.side < 0 ? 48.5 : 71.5) + strideMove[phase] * 0.32;
      ankleY = 98.5 - strideRaise[phase] * 0.30;
    } else if (pose.tuck) {
      fx += f.side * 1.2;
      fy -= 7.2;
      tilt = f.side * 0.32;
      ankleY = 98.0;
    } else if (pose.waveFootTap && idx === 1) {
      fy -= 1.8;
      tilt = -0.20;
    }

    drawSingleFoot(canvas, rig, colors, {
      ankleX,
      ankleY,
      fx,
      fy,
      rx: pose.tuck ? 7.6 : 8.4,
      ry: pose.tuck ? 5.5 : 5.8,
      tilt,
    });
  }
}

function drawCapsuleArm(canvas, rig, curvePts, colors, { cuffT = 0.66, mapMode = "body", thickness = 1.0 } = {}) {
  const { s } = rig;
  const pts = mapMode === "stage" ? rig.stagePoly(curvePts) : rig.bodyPoly(curvePts);
  const end = pts[pts.length - 1];
  const cuffIdx = Math.max(1, Math.min(pts.length - 2, Math.round((pts.length - 1) * cuffT)));
  const cuffPrev = pts[Math.max(0, cuffIdx - 1)];
  const cuffNext = pts[Math.min(pts.length - 1, cuffIdx + 1)];

  // Crisp dark outer stroke + matte graphite core stroke.
  canvas.stroke(pts, 10.4 * thickness * s, solid(colors.outline));
  canvas.stroke(pts, 6.6 * thickness * s, solid(colors.limbBase));

  // Small warm-cream wrist cuff band perpendicular to arm axis.
  const tx = cuffNext[0] - cuffPrev[0];
  const ty = cuffNext[1] - cuffPrev[1];
  const len = Math.hypot(tx, ty) || 1;
  const nx = -ty / len;
  const ny = tx / len;
  const cx = pts[cuffIdx][0];
  const cy = pts[cuffIdx][1];
  canvas.stroke(
    [[cx - nx * 2.8 * thickness * s, cy - ny * 2.8 * thickness * s], [cx + nx * 2.8 * thickness * s, cy + ny * 2.8 * thickness * s]],
    2.0 * s,
    solid(colors.cuffCream, 0.96),
  );

  // Cute rounded mitten paw highlight dot.
  canvas.fillCircle(end[0] - 0.7 * s, end[1] - 0.8 * s, 1.7 * s, solid(colors.shellRimLight, 0.58));
}

function drawArms(canvas, rig, pose, colors, layer) {
  const isFront = layer === "front";

  // Sleeping: compact stubby hands folded warmly near the lower-front rim.
  if (pose.face === "sleeping") {
    if (!isFront) return;
    const leftFold = sampleQuadCurve(27.5, 81.5, 31.5, 92.5, 42.0, 95.0, 12);
    const rightFold = sampleQuadCurve(92.5, 81.5, 88.5, 92.5, 78.0, 95.0, 12);
    drawCapsuleArm(canvas, rig, leftFold, colors, { cuffT: 0.65 });
    drawCapsuleArm(canvas, rig, rightFold, colors, { cuffT: 0.65 });
    return;
  }

  // Working / Review hands are drawn on the keyboard in drawWorkConsole.
  if (pose.work) return;

  // Non-sleeping, non-work arms emerge cleanly from behind the lens barrel edge.
  if (isFront) return;

  if (pose.face === "dazed") {
    // Limply sprawled short stubby arms resting on the ground beside the slumped housing.
    const leftFlop = sampleQuadCurve(26.0, 90.0, 18.0, 98.5, 14.5, 109.5, 12);
    const rightFlop = sampleQuadCurve(94.0, 90.0, 102.0, 98.5, 105.5, 109.5, 12);
    drawCapsuleArm(canvas, rig, leftFlop, colors, { cuffT: 0.68, mapMode: "stage" });
    drawCapsuleArm(canvas, rig, rightFlop, colors, { cuffT: 0.68, mapMode: "stage" });
    return;
  }

  // Left arm (compact stubby camera-buddy proportion)
  if (pose.waveAngle !== undefined) {
    // Cheerful raised waving left arm!
    const pivot = [27.0, 72.0];
    const base = sampleQuadCurve(27.0, 72.0, 16.5, 61.5, 17.5, 44.0, 14);
    const swung = base.map(([x, y]) => rotateAround(x, y, pivot[0], pivot[1], pose.waveAngle));
    drawCapsuleArm(canvas, rig, swung, colors, { cuffT: 0.72 });
  } else if (pose.jumpArms) {
    const lift = pose.jumpArms;
    const leftJump = sampleQuadCurve(27.5, 73.0, 18.0, 66.5 - lift * 10.5, 17.0, 55.5 - lift * 13.5, 12);
    drawCapsuleArm(canvas, rig, leftJump, colors, { cuffT: 0.70 });
  } else if (pose.sprint) {
    const phase = Math.sin(((pose.i ?? 0) / 8) * Math.PI * 2);
    const leftRun = sampleQuadCurve(28.0, 75.5, 21.0 - phase * 4.0, 81.5 - phase * 3.5, 19.0 - phase * 6.5, 88.5 - phase * 6.5, 12);
    drawCapsuleArm(canvas, rig, leftRun, colors, { cuffT: 0.68 });
  } else {
    const sway = (pose.armSway ?? 0) * 1.2;
    const leftRest = sampleQuadCurve(27.5, 75.5, 21.0, 82.0 + sway, 21.5, 89.5 + sway, 12);
    drawCapsuleArm(canvas, rig, leftRest, colors, { cuffT: 0.66 });
  }

  // Right arm
  if (pose.askRaise) {
    // Attention-seeking raised right arm waving gently!
    const pivot = [93.0, 72.0];
    const base = sampleQuadCurve(93.0, 72.0, 103.5, 60.5, 102.5, 43.0, 14);
    const swung = base.map(([x, y]) => rotateAround(x, y, pivot[0], pivot[1], pose.askSway ?? 0));
    drawCapsuleArm(canvas, rig, swung, colors, { cuffT: 0.72 });
  } else if (pose.jumpArms) {
    const lift = pose.jumpArms;
    const rightJump = sampleQuadCurve(92.5, 73.0, 102.0, 66.5 - lift * 10.5, 103.0, 55.5 - lift * 13.5, 12);
    drawCapsuleArm(canvas, rig, rightJump, colors, { cuffT: 0.70 });
  } else if (pose.sprint) {
    const phase = Math.sin(((pose.i ?? 0) / 8) * Math.PI * 2);
    const rightRun = sampleQuadCurve(92.0, 75.5, 99.0 + phase * 4.0, 81.5 + phase * 3.5, 101.0 + phase * 6.5, 88.5 + phase * 6.5, 12);
    drawCapsuleArm(canvas, rig, rightRun, colors, { cuffT: 0.68 });
  } else {
    const sway = (pose.armSway ?? 0) * 1.2;
    const rightRest = sampleQuadCurve(92.5, 75.5, 99.0, 82.0 + sway, 98.5, 89.5 + sway, 12);
    drawCapsuleArm(canvas, rig, rightRest, colors, { cuffT: 0.66 });
  }
}

function drawLensHousing(canvas, rig, colors) {
  const { s, bodyCx, bodyCy } = rig;
  const rx = 35.8;
  const ry = 34.2;

  // Compact machined focus-grip lugs positioned cleanly on upper-mid barrel flanks.
  const leftLug = rig.bodyPoly(roundedRectPoly(bodyCx - rx - 2.3, bodyCy - 11.0, 5.6, 13.5, 2.5));
  const rightLug = rig.bodyPoly(roundedRectPoly(bodyCx + rx - 3.3, bodyCy - 11.0, 5.6, 13.5, 2.5));
  for (const lug of [leftLug, rightLug]) {
    canvas.stroke(lug, 2.4 * s, solid(colors.outline), { closed: true });
    const lMask = canvas.fill(lug, solid(colors.lugFill));
    canvas.stroke(lug, 1.0 * s, solid(colors.lugHighlight, 0.58), { closed: true, clipMask: lMask });
  }

  // Main matte graphite camera lens barrel (clean solid cel fill + sculpted shading).
  const shellPts = rig.bodyPoly(superEllipsePoly(bodyCx, bodyCy, rx, ry, 2.16, 72));
  canvas.stroke(shellPts, 3.0 * s, solid(colors.outline), { closed: true });
  const shellMask = canvas.fill(shellPts, solid(colors.shellBase));

  // Sculpted upper-left metallic bevel band & lower-right underside depth shade.
  const upperShade = rig.bodyPoly(arcBandPoly(bodyCx, bodyCy, rx + 1, ry + 1, rx - 7.5, ry - 7.5, -Math.PI * 0.92, -Math.PI * 0.14, 24));
  canvas.fill(upperShade, solid(colors.shellLight, 0.82), shellMask);
  const lowerShade = rig.bodyPoly(arcBandPoly(bodyCx, bodyCy, rx + 1, ry + 1, rx - 8.5, ry - 8.5, Math.PI * 0.08, Math.PI * 0.90, 24));
  canvas.fill(lowerShade, solid(colors.shellDeep, 0.86), shellMask);

  // Crisp machined upper-left crown rim glint.
  const crownArc = rig.bodyPoly(arcPoints(bodyCx, bodyCy, rx - 2.2, ry - 2.2, -Math.PI * 0.84, -Math.PI * 0.20, 24));
  canvas.stroke(crownArc, 1.9 * s, solid(colors.shellRimLight, 0.70), { clipMask: shellMask });

  // Signature prime-lens mount alignment dot at upper-left shoulder (~10:30 o'clock).
  const [dotX, dotY] = rig.mapBody(bodyCx - 22.0, bodyCy - 21.8);
  canvas.fillCircle(dotX, dotY, 2.15 * s, solid(colors.mountDot), shellMask);
  canvas.fillCircle(dotX - 0.55 * s, dotY - 0.55 * s, 0.72 * s, solid(colors.mountDotGlint, 0.95), shellMask);

  // Warm-cream machined aperture bezel ring (concentric optical framing).
  const bezelOuterPts = rig.bodyPoly(ellipsePoly(bodyCx, bodyCy, 28.8, 28.0, 64));
  canvas.stroke(bezelOuterPts, 1.8 * s, solid(colors.bezelGroove), { closed: true });
  const bezelMask = canvas.fill(bezelOuterPts, solid(colors.bezelBase));

  // Sculpted lit upper-left & shaded lower-right bevel crescents on the cream bezel.
  const bezelTopArc = rig.bodyPoly(arcBandPoly(bodyCx, bodyCy, 29.5, 28.7, 23.8, 23.0, -Math.PI * 0.95, -Math.PI * 0.12, 22));
  canvas.fill(bezelTopArc, solid(colors.bezelLight, 0.92), bezelMask);
  const bezelBotArc = rig.bodyPoly(arcBandPoly(bodyCx, bodyCy, 29.5, 28.7, 23.8, 23.0, Math.PI * 0.08, Math.PI * 0.88, 22));
  canvas.fill(bezelBotArc, solid(colors.bezelShade, 0.88), bezelMask);

  // Precision broken-ring focus notches (honoring original Lensy's broken cream ring!).
  for (const angle of [-Math.PI * 0.24, Math.PI * 0.76]) {
    const p0 = rig.mapBody(bodyCx + Math.cos(angle) * 23.2, bodyCy + Math.sin(angle) * 22.5);
    const p1 = rig.mapBody(bodyCx + Math.cos(angle) * 29.2, bodyCy + Math.sin(angle) * 28.4);
    canvas.stroke([p0, p1], 2.2 * s, solid(colors.bezelNotch, 0.94), { clipMask: bezelMask });
  }
  // Fine subtle top & bottom alignment ticks on the cream bezel.
  for (const angle of [-Math.PI * 0.5, Math.PI * 0.5]) {
    const p0 = rig.mapBody(bodyCx + Math.cos(angle) * 26.5, bodyCy + Math.sin(angle) * 25.8);
    const p1 = rig.mapBody(bodyCx + Math.cos(angle) * 28.8, bodyCy + Math.sin(angle) * 28.0);
    canvas.stroke([p0, p1], 1.2 * s, solid(colors.bezelNotch, 0.55), { clipMask: bezelMask });
  }

  // Recessed dark optical baffle well between the cream bezel and amber glass.
  const wellPts = rig.bodyPoly(ellipsePoly(bodyCx, bodyCy, 24.8, 24.2, 56));
  const wellMask = canvas.fill(wellPts, solid(colors.wellFill));
  const retainerRing = rig.bodyPoly(ellipsePoly(bodyCx, bodyCy, 23.6, 23.0, 56));
  canvas.stroke(retainerRing, 1.25 * s, solid(colors.baffleBronze, 0.78), { closed: true, clipMask: wellMask });
}

function drawOpticalEye(canvas, rig, pose, colors) {
  const { s, bodyCx, bodyCy } = rig;
  const lookX = pose.lookX ?? 0;
  const lookY = pose.lookY ?? 0;
  const glassRx = 22.2;
  const glassRy = 21.6;

  // 1. Multi-coated concentric amber/orange glass eye (sculpted concentric optical discs
  //    for luminous jewel-like depth, crisp small-size legibility, and compact PNG size!).
  const glassPts = rig.bodyPoly(ellipsePoly(bodyCx, bodyCy, glassRx, glassRy, 60));
  const glassMask = canvas.fill(glassPts, solid(colors.glassEdge));

  // Main vivid TokenLens amber-orange glass volume (slightly upper-left lit offset).
  const corePts = rig.bodyPoly(ellipsePoly(bodyCx - 1.1 + lookX * 0.25, bodyCy - 1.2 + lookY * 0.25, 20.0, 19.4, 52));
  canvas.fill(corePts, solid(colors.glassCore), glassMask);

  // Inner concentric warm honey-amber optical element.
  const midPts = rig.bodyPoly(ellipsePoly(bodyCx - 2.6 + lookX * 0.45, bodyCy - 2.8 + lookY * 0.45, 14.8, 14.3, 44));
  canvas.fill(midPts, solid(colors.glassWarm), glassMask);

  // Soft upper-left translucent honey dome sheen.
  const sheenPts = rig.bodyPoly(ellipsePoly(bodyCx - 5.2 + lookX * 0.4, bodyCy - 6.0 + lookY * 0.4, 8.8, 7.6, 32, -0.45));
  canvas.fill(sheenPts, solid(colors.glassTopSheen, 0.85), glassMask);

  // Delicate concentric optical coating ring (parallax-shifts gently with gaze).
  const ringCx = bodyCx + lookX * 0.85;
  const ringCy = bodyCy + lookY * 0.80;
  const innerOpticUpper = rig.bodyPoly(arcPoints(ringCx, ringCy, 16.8, 16.3, -Math.PI * 0.85, -Math.PI * 0.14, 22));
  const innerOpticLower = rig.bodyPoly(arcPoints(ringCx, ringCy, 16.8, 16.3, Math.PI * 0.16, Math.PI * 0.84, 22));
  canvas.stroke(innerOpticUpper, 1.2 * s, solid(colors.opticRingLight, pose.face === "sleeping" ? 0.25 : 0.46), { clipMask: glassMask });
  canvas.stroke(innerOpticLower, 1.25 * s, solid(colors.opticRingDark, 0.36), { clipMask: glassMask });

  // Convex glass caustic bounce crescent along the lower-right inner edge.
  if (pose.face !== "dazed") {
    const causticPts = rig.bodyPoly(arcBandPoly(bodyCx, bodyCy, 20.6, 20.0, 16.5, 16.0, Math.PI * 0.10, Math.PI * 0.50, 16));
    canvas.fill(causticPts, solid(colors.causticGlow, pose.face === "sleeping" ? 0.34 : 0.62), glassMask);
  }

  // Optional warm rosy-peach cheek blush inside lower glass corners on joyful poses.
  if (pose.blush > 0) {
    for (const side of [-1, 1]) {
      const [bx, by] = rig.mapBody(bodyCx + side * 12.6, bodyCy + 7.2);
      canvas.fillCircle(
        bx,
        by,
        4.8 * s,
        radialGradient(bx, by, 4.8 * s, 3.3 * s, [
          [0, colors.blush, pose.blush],
          [0.7, colors.blush, pose.blush * 0.35],
          [1, colors.blush, 0],
        ]),
        glassMask,
      );
    }
  }

  // A single positive arch is the entire expression in the tap dance.
  if (pose.face === "smile-arc") {
    const arch = rig.bodyPoly(sampleQuadCurve(48, 70.5, 59, 49, 72, 69.5, 24));
    canvas.stroke(arch, 5 * s, solid(colors.pupilCore));
    canvas.stroke(rig.bodyPoly(sampleQuadCurve(51, 62.8, 59, 52.6, 67.4, 61.3, 15)),
      1.8 * s, solid(colors.catchlightSoft));
    return;
  }

  // --- Expressions inside the amber glass ---

  if (pose.face === "sleeping") {
    // Smooth, single-curve cozy upper shutter eyelid + glowing warm amber lower crescent.
    // Both the shutter fill and the lash stroke share the exact same Bezier for a silky seam.
    const lidCurve = sampleQuadCurve(bodyCx - 25, bodyCy - 1.0, bodyCx, bodyCy + 11.0, bodyCx + 25, bodyCy - 1.0, 24);
    const upperShutter = [
      [bodyCx - 27, bodyCy - 27],
      [bodyCx + 27, bodyCy - 27],
      ...lidCurve.slice().reverse(),
    ];
    canvas.fill(rig.bodyPoly(upperShutter), solid(colors.lidBase), glassMask);
    // Subtle dark shutter bevel along the very top edge.
    const lidTopShade = rig.bodyPoly(arcBandPoly(bodyCx, bodyCy, 23, 22.5, 15, 14.5, -Math.PI * 0.9, -Math.PI * 0.1, 18));
    canvas.fill(lidTopShade, solid(colors.lidShade, 0.55), glassMask);

    // Warm breathing rim highlight hugging directly under the smooth lid seam.
    const breathGlow = pose.sleepGlow ?? 0.35;
    const rimCurve = lidCurve.slice(4, -4).map(([x, y]) => [x, y + 2.0]);
    canvas.stroke(rig.bodyPoly(rimCurve), 1.6 * s, solid(colors.lashGlow, 0.55 + breathGlow * 0.40), { clipMask: glassMask });
    // Crisp peaceful closed-eye curve coincident with the lid edge.
    canvas.stroke(rig.bodyPoly(lidCurve), 3.0 * s, solid(colors.lashLine), { clipMask: glassMask });

    // Subtle soft curved sheen on the upper sleeping shutter lid.
    const lidSheen = rig.bodyPoly(arcPoints(bodyCx, bodyCy, 17.5, 16.5, -Math.PI * 0.78, -Math.PI * 0.30, 14));
    canvas.stroke(lidSheen, 1.5 * s, solid(colors.lidEdge, 0.42), { clipMask: glassMask });
    return;
  }

  if (pose.face === "blink") {
    // Sleek closed shutter blink (exact shared Bezier seam; web col 2 & macOS col 6).
    const lidCurve = sampleQuadCurve(bodyCx - 25, bodyCy - 2.2, bodyCx, bodyCy + 10.2, bodyCx + 25, bodyCy - 2.2, 24);
    const upperShutter = [
      [bodyCx - 27, bodyCy - 27],
      [bodyCx + 27, bodyCy - 27],
      ...lidCurve.slice().reverse(),
    ];
    canvas.fill(rig.bodyPoly(upperShutter), solid(colors.lidBase), glassMask);
    const rimCurve = lidCurve.slice(4, -4).map(([x, y]) => [x, y + 2.0]);
    canvas.stroke(rig.bodyPoly(rimCurve), 1.6 * s, solid(colors.lashGlow, 0.90), { clipMask: glassMask });
    canvas.stroke(rig.bodyPoly(lidCurve), 3.1 * s, solid(colors.lashLine), { clipMask: glassMask });
    return;
  }

  if (pose.face === "happy") {
    // Unmistakably JOYFUL smiling eye: gleaming warm pupil lifted gently upward while
    // a cheerful convex lower cheek/shutter arc rises smoothly beneath it (D-shaped happy eye).
    const px = bodyCx + lookX * 2.5;
    const py = bodyCy - 2.4 + lookY * 2.0;
    const irisPts = rig.bodyPoly(ellipsePoly(px, py, 11.2, 10.8, 40));
    canvas.fill(irisPts, solid(colors.irisRim, 0.80), glassMask);
    const pupilPts = rig.bodyPoly(ellipsePoly(px, py, 8.2, 8.0, 36));
    canvas.fill(pupilPts, solid(colors.pupilCore), glassMask);

    // Bright cheerful double catchlights in the upper pupil.
    const [c1x, c1y] = rig.mapBody(px - 2.7, py - 2.9);
    canvas.fillCircle(c1x, c1y, 2.75 * s, solid(colors.catchlight, 0.99), glassMask);
    const [c2x, c2y] = rig.mapBody(px + 3.2, py - 0.8);
    canvas.fillCircle(c2x, c2y, 1.15 * s, solid(colors.catchlightSoft, 0.92), glassMask);

    // Joyful rising warm-amber cheek smile curve gently cropping the bottom of the pupil!
    const cheekCurve = sampleQuadCurve(bodyCx - 25, bodyCy + 11.5, bodyCx, bodyCy - 1.5, bodyCx + 25, bodyCy + 11.5, 24);
    const lowerCheek = [
      ...cheekCurve,
      [bodyCx + 27, bodyCy + 27],
      [bodyCx - 27, bodyCy + 27],
    ];
    canvas.fill(rig.bodyPoly(lowerCheek), solid(colors.glassWarm), glassMask);
    // Warm golden glow ribbon along the smiling cheek crest.
    const cheekHighlight = cheekCurve.slice(5, -5).map(([x, y]) => [x, y + 2.2]);
    canvas.stroke(rig.bodyPoly(cheekHighlight), 2.2 * s, solid(colors.causticGlow, 0.72), { clipMask: glassMask });
    // Crisp smiling lower-eyelid contour.
    canvas.stroke(rig.bodyPoly(cheekCurve.slice(3, -3)), 2.5 * s, solid(colors.lashLine, 0.92), { clipMask: glassMask });

    // Subtle rosy cheek glows on both sides of the smiling lower rim.
    for (const side of [-1, 1]) {
      const [bx, by] = rig.mapBody(bodyCx + side * 12.2, bodyCy + 10.4);
      canvas.fillCircle(bx, by, 3.6 * s, solid(colors.blush, 0.50), glassMask);
    }

    // Controlled upper-left curved glass highlight.
    const domeSpec = rig.bodyPoly(arcPoints(bodyCx, bodyCy, 17.2, 16.7, -Math.PI * 0.80, -Math.PI * 0.55, 14));
    canvas.stroke(domeSpec, 2.35 * s, solid(colors.catchlight, 0.86), { clipMask: glassMask });
    return;
  }

  if (pose.face === "dazed") {
    // Exhausted / quota 100%: bold espresso × shutter-error iris + smooth drooped top lid.
    const [cx, cy] = rig.mapBody(bodyCx, bodyCy + 2.4);
    const r = 7.4 * s;
    const lw = 3.5 * s;
    canvas.stroke([[cx - r, cy - r], [cx + r, cy + r]], lw, solid(colors.pupilCore), { clipMask: glassMask });
    canvas.stroke([[cx + r, cy - r], [cx - r, cy + r]], lw, solid(colors.pupilCore), { clipMask: glassMask });

    const droop = sampleQuadCurve(bodyCx - 26, bodyCy - 9.5, bodyCx, bodyCy - 5.2, bodyCx + 26, bodyCy - 10.8, 20);
    const topLid = [
      [bodyCx - 27, bodyCy - 27],
      [bodyCx + 27, bodyCy - 27],
      ...droop.slice().reverse(),
    ];
    canvas.fill(rig.bodyPoly(topLid), solid(colors.lidBase, 0.96), glassMask);
    canvas.stroke(rig.bodyPoly(droop), 2.1 * s, solid(colors.outline), { clipMask: glassMask });
    return;
  }

  // --- Open / Focused / Curious / Joyful-Starry expressive iris & pupil ---
  const px = bodyCx + lookX * 4.5;
  const py = bodyCy + lookY * 4.2;
  const pupilScale =
    pose.face === "focused" ? 0.86 :
    pose.face === "curious" ? 1.10 :
    pose.face === "starry" ? 1.15 : 1.0;
  const irisR = 10.6 * (pose.pupil ?? pupilScale);
  const pupilR = 7.6 * (pose.pupil ?? pupilScale);

  // Warm mahogany-espresso outer iris ring.
  const irisPts = rig.bodyPoly(ellipsePoly(px, py, irisR, irisR * 0.98, 40));
  canvas.fill(irisPts, solid(colors.irisRim, 0.78), glassMask);

  // Crisp deep espresso-black aperture pupil core.
  const pupilPts = rig.bodyPoly(ellipsePoly(px, py, pupilR, pupilR * 0.98, 36));
  canvas.fill(pupilPts, solid(colors.pupilCore), glassMask);

  // Subtle internal warm-amber iris crescent glow on the lower side of the pupil.
  const irisGlint = rig.bodyPoly(arcPoints(px, py, pupilR * 0.68, pupilR * 0.68, Math.PI * 0.12, Math.PI * 0.62, 12));
  canvas.stroke(irisGlint, 1.35 * s, solid("#EE954C", 0.58), { clipMask: glassMask });

  if (pose.face === "starry") {
    // Celebratory jumping apex: radiant starry sparkle catchlight right inside the bright dilated iris!
    const [sx, sy] = rig.mapBody(px - pupilR * 0.16, py - pupilR * 0.16);
    canvas.fill(sparklePoly(sx, sy, 4.4 * s, 0.30), solid("#FFFDF5", 0.99), glassMask);
    const [s2x, s2y] = rig.mapBody(px + pupilR * 0.42, py + pupilR * 0.38);
    canvas.fillCircle(s2x, s2y, 1.35 * s, solid("#FFE4A8", 0.92), glassMask);
  } else {
    // Controlled crisp specular pupil catchlights.
    const [c1x, c1y] = rig.mapBody(px - pupilR * 0.34, py - pupilR * 0.36);
    canvas.fillCircle(c1x, c1y, (pose.face === "curious" ? 2.75 : 2.35) * s, solid(colors.catchlight, 0.99), glassMask);
    const [c2x, c2y] = rig.mapBody(px + pupilR * 0.36, py + pupilR * 0.32);
    canvas.fillCircle(c2x, c2y, 1.05 * s, solid(colors.catchlightSoft, 0.88), glassMask);
  }

  // Controlled curved optical glass surface highlight on upper-left lens dome.
  const domeSpec = rig.bodyPoly(arcPoints(bodyCx, bodyCy, 17.2, 16.7, -Math.PI * 0.80, -Math.PI * 0.55, 14));
  canvas.stroke(domeSpec, 2.35 * s, solid(colors.catchlight, 0.82), { clipMask: glassMask });

  // Focused / Review upper mechanical shutter brow for clear analytical concentration.
  if (pose.face === "focused") {
    const brow = sampleQuadCurve(bodyCx - 26, bodyCy - 12.2, bodyCx + 2.0, bodyCy - 8.2, bodyCx + 26, bodyCy - 6.8, 20);
    const shutterBrow = [
      [bodyCx - 27, bodyCy - 27],
      [bodyCx + 27, bodyCy - 27],
      ...brow.slice().reverse(),
    ];
    canvas.fill(rig.bodyPoly(shutterBrow), solid(colors.lidBase, 0.97), glassMask);
    canvas.stroke(rig.bodyPoly(brow), 2.2 * s, solid(colors.outline), { clipMask: glassMask });
    const browRim = rig.bodyPoly(sampleQuadCurve(bodyCx - 17, bodyCy - 13.0, bodyCx + 2.0, bodyCy - 9.8, bodyCx + 18, bodyCy - 8.8, 14));
    canvas.stroke(browRim, 1.15 * s, solid(colors.lidEdge, 0.68), { clipMask: glassMask });
  }
}

function drawWorkConsole(canvas, rig, pose, colors) {
  // Sleek TokenLens slate-teal mini laptop resting cleanly at lower-right front,
  // with short natural cream-cuffed hands tapping the keyboard alternately.
  const { sx, sy, s } = rig;
  const review = Boolean(pose.review);
  const bx = 64.0;
  const by = review ? 85.5 : 87.5;
  const key = (pose.i ?? 0) % 4;
  const tap = (pose.i ?? 0) % 2;

  const mapPt = (x, y) => [x * sx, y * sy];
  const mapPoly = (pts) => pts.map(([x, y]) => mapPt(x, y));

  // Display lid.
  const screenOuter = mapPoly(roundedRectPoly(bx + 3.0, by, 38.0, 24.0, 4.2));
  canvas.stroke(screenOuter, 2.3 * s, solid("#18282A"), { closed: true });
  canvas.fill(screenOuter, solid("#385659"));

  const screenInner = mapPoly(roundedRectPoly(bx + 6.0, by + 3.0, 32.0, 18.0, 2.4));
  canvas.fill(screenInner, solid(review ? "#13292D" : "#0F2225"));

  // Animated code/metric lines on screen.
  const c1 = review ? "#FFD479" : "#9BE6CD";
  const c2 = review ? "#9EF0D6" : "#7AC8B8";
  const c3 = review ? "#F6A65B" : "#6EB8AC";
  const w1 = 16.0 + (key % 2) * 5.0;
  const w2 = 11.0 + ((key + 1) % 3) * 4.0;
  const w3 = 8.0 + (key % 3) * 3.8;
  canvas.stroke(mapPoly([[bx + 9.0, by + 7.2], [bx + 9.0 + w1, by + 7.2]]), 2.0 * s, solid(c1));
  canvas.stroke(mapPoly([[bx + 9.0, by + 11.8], [bx + 9.0 + w2, by + 11.8]]), 1.9 * s, solid(c2));
  canvas.stroke(mapPoly([[bx + 9.0, by + 16.4], [bx + 9.0 + w3, by + 16.4]]), 1.9 * s, solid(c3));

  // Blinking terminal cursor.
  const [curX, curY] = mapPt(bx + 11.5 + w3, by + 16.4);
  canvas.fillCircle(curX, curY, 1.25 * s, solid(review ? "#FFE28F" : "#C5FFEE", key % 2 === 0 ? 1 : 0.35));

  // Angled keyboard deck.
  const basePoly = mapPoly([
    [bx + 1.5, by + 23.5],
    [bx + 42.5, by + 23.5],
    [bx + 46.0, by + 29.5],
    [bx - 2.0, by + 29.5],
  ]);
  canvas.stroke(basePoly, 2.2 * s, solid("#18282A"), { closed: true });
  canvas.fill(basePoly, solid("#4B6D70"));

  // Glowing active key indicator.
  for (let k = 0; k < 4; k++) {
    const kx = bx + 5.8 + k * 8.8;
    const active = k === key;
    canvas.stroke(
      mapPoly([[kx, by + 26.5], [kx + 5.0, by + 26.5]]),
      1.6 * s,
      solid(active ? (review ? "#FFD479" : "#9FF0D5") : "#9BB7B6", active ? 1 : 0.72),
    );
  }

  // Compact cream-cuffed mittens emerging cleanly from the lower rim to tap the keys!
  const leftHandY = by + 22.8 + tap * 2.1;
  const rightHandY = by + 24.9 - tap * 2.1;
  const leftArm = sampleQuadCurve(56.0, 96.5, 62.5, 105.0, bx + 10.5, leftHandY, 10);
  const rightArm = sampleQuadCurve(89.0, 82.0, 99.5, 95.0, bx + 34.5, rightHandY, 10);
  drawCapsuleArm(canvas, rig, leftArm, colors, { cuffT: 0.62, mapMode: "stage", thickness: 0.94 });
  drawCapsuleArm(canvas, rig, rightArm, colors, { cuffT: 0.68, mapMode: "stage", thickness: 0.94 });
}

function drawMotionEffects(canvas, rig, pose, colors) {
  const { sx, sy, s } = rig;
  const pt = (x, y) => [x * sx, y * sy];

  // 1. Subtle crisp sprint motion lines trailing behind (rows 1 & 2; mirrored for left).
  if (pose.sprint) {
    const phase = pose.i % 4;
    const y1 = 84 + (phase % 2) * 3.0;
    const y2 = 96 - (phase % 2) * 2.5;
    const streak1 = [pt(7.5 + phase * 1.1, y1), pt(16.5 + phase * 0.8, y1)];
    const streak2 = [pt(10.0 + ((phase + 2) % 4) * 1.0, y2), pt(18.0 + ((phase + 2) % 4) * 0.7, y2)];
    canvas.stroke(streak1, 2.2 * s, solid(colors.outline, 0.65));
    canvas.stroke(streak1, 1.3 * s, solid(colors.bezelLight, 0.94));
    canvas.stroke(streak2, 2.0 * s, solid(colors.outline, 0.60));
    canvas.stroke(streak2, 1.15 * s, solid(colors.glassTopSheen, 0.92));
  }

  // 2. Clean detached motion-wave ticks cleanly clear of the raised waving hand (row 3).
  if (pose.waveSparkle) {
    const outerTick = sampleQuadCurve(5.5, 36.0, 6.5, 28.0, 12.0, 23.0, 10).map(([x, y]) => pt(x, y));
    const innerTick = sampleQuadCurve(10.0, 34.5, 10.8, 29.5, 14.5, 26.2, 8).map(([x, y]) => pt(x, y));
    canvas.stroke(outerTick, 2.3 * s, solid(colors.outline, 0.72));
    canvas.stroke(outerTick, 1.3 * s, solid(colors.glassTopSheen, 0.96));
    canvas.stroke(innerTick, 2.0 * s, solid(colors.outline, 0.68));
    canvas.stroke(innerTick, 1.15 * s, solid(colors.glassCore, 0.95));
  }

  // 3. Celebratory warm-gold shutter-flash stars cleanly above the jumping apex (row 4).
  if (pose.celebrateFlash > 0) {
    const k = pose.celebrateFlash;
    const stars = [
      { x: 22.0, y: 15.0, r: 4.8 * k, color: "#FFD56E" },
      { x: 98.0, y: 15.0, r: 4.5 * k, color: "#FFB668" },
      { x: 60.0, y: 9.0, r: 3.5 * k, color: "#FFF3C4" },
    ];
    for (const st of stars) {
      const [x, y] = pt(st.x, st.y);
      const poly = sparklePoly(x, y, st.r * s, 0.28);
      canvas.stroke(poly, 1.45 * s, solid(colors.outline, 0.78), { closed: true });
      canvas.fill(poly, solid(st.color, 0.98));
    }
  }

  // 4. Gentle pulsing warm-amber attention beacon cleanly above the raised waiting hand (row 6).
  if (pose.askPulse > 0) {
    const [ax, ay] = pt(102.5, 29.0 - pose.askPulse * 2.2);
    const r = (2.4 + pose.askPulse * 1.0) * s;
    canvas.stroke(ellipsePoly(ax, ay, r, r, 16), 1.4 * s, solid(colors.outline, 0.8), { closed: true });
    canvas.fillCircle(ax, ay, r, solid("#F6A454", 0.96));
    canvas.fillCircle(ax - 0.6 * s, ay - 0.6 * s, r * 0.42, solid("#FFF8E8", 0.98));
  }

  // 5. Crisp floating analytical focus sparkles during review / thinking (row 8).
  if (pose.review) {
    const step = pose.i ?? 0;
    const lift1 = (step % 4) * 1.9;
    const lift2 = ((step + 2) % 4) * 1.6;
    const stars = [
      { x: 96.5, y: 50.0 - lift1, r: step % 2 === 0 ? 4.4 : 3.4, color: "#FFD572" },
      { x: 106.5, y: 61.5 - lift2, r: step % 2 === 1 ? 3.8 : 2.9, color: "#9CECD1" },
    ];
    for (const st of stars) {
      const [x, y] = pt(st.x, st.y);
      const poly = sparklePoly(x, y, st.r * s, 0.28);
      canvas.stroke(poly, 1.4 * s, solid("#1C2F30", 0.82), { closed: true });
      canvas.fill(poly, solid(st.color, 0.98));
    }
  }
}

// ---------- Single-frame renderer ----------

function activityPose(action, i) {
  const b = breath[i] ?? 0;
  const seated = { dx: -4, scaleY: 0.91 + 0.012 * b, dy: 1.4, face: "open" };
  switch (action) {
    case "sleep":
    case "lie": {
      const asleep = action === "sleep";
      const inhale = asleep ? sleepBreath[i] : b;
      return {
        dx: -10,
        dy: 9.1 - inhale,
        scaleX: 0.99,
        scaleY: 0.98 + 0.012 * inhale,
        pitch: -0.62 + 0.023 * inhale,
        lookX: -0.8,
        lookY: -0.45,
        sleepGlow: inhale,
        face: asleep ? "sleeping" : "open",
      };
    }
    case "sit":
      return {
        ...seated,
        dx: -1,
        scaleY: 0.86 + 0.013 * b,
        pitch: -0.06,
        lookX: -0.75 + b * 0.7,
        lookY: -0.65,
        face: i === 4 ? "blink" : "open",
      };
    case "work":
      return {
        ...seated,
        dx: -7,
        pitch: 0.06,
        lookX: 1.2,
        lookY: 1.45,
        scaleY: 0.93 + 0.011 * [0, 1, 0.4, 0, 0.7, 0.3, 1, 0.4][i],
      };
    case "focus":
      return {
        ...seated,
        dx: -3 + 1.3 * b,
        dy: 2 + b,
        pitch: 0.23 + 0.04 * b,
        lean: 3.6,
        lookX: 1.22,
        lookY: 1.46,
        face: "focused",
      };
    case "eat":
      return {
        ...seated,
        pitch: 0.02 + 0.09 * scoop[i],
        dy: 1 + 1.7 * scoop[i],
        lookX: 0.74,
        lookY: 1.3,
        face: i === 5 ? "blink" : "open",
      };
    case "drink":
      return {
        ...seated,
        pitch: 0.09 + 0.075 * sip[i],
        lookX: 1,
        lookY: 1.1,
        face: i === 3 ? "blink" : "open",
      };
    case "stretch":
      return {
        scaleX: 1 - 0.038 * reach[i],
        scaleY: 0.94 + 0.14 * reach[i],
        lean: -2 * reach[i],
        lookY: -1,
        jumpArms: 0.02 + reach[i],
        face: i === 3 ? "blink" : "open",
      };
    case "yawn":
      return {
        ...seated,
        pitch: -0.06 - 0.11 * yawn[i],
        scaleY: 0.92 + 0.07 * yawn[i],
        lookY: -0.8 * yawn[i],
        face: yawn[i] > 0.4 ? "blink" : "open",
      };
  }
}

function drawActivity(canvas, rig, pose, colors) {
  const { state, i } = pose;
  const stage = (x = 0, y = 0, height = 1) => pen(canvas, rig.s, x, y, 1, height);
  const at = (x, y) => rig.mapBody(x, y).map((n) => n / rig.s);
  const arm = (root, bend, hand) =>
    drawCapsuleArm(canvas, rig, sampleQuadCurve(...at(...root), ...bend, ...hand, 14), colors, {
      cuffT: 0.76,
      mapMode: "stage",
      thickness: 0.91,
    });
  const resting = state === "sleep" || state === "lie";

  if (resting) pillow(stage(7, 91), studio);
  if (state === "sit") cushion(stage(59, 113), studio);

  if (state === "stretch") {
    drawFeet(canvas, rig, pose, colors);
    drawArms(canvas, rig, pose, colors, "back");
  } else if (resting) {
    // The barrel has rolled onto its side. Both shoes extend from its foot mount.
    for (const [x, y, fx, fy] of [
      [47, 101, 79, 111],
      [73, 101, 92, 100],
    ]) {
      drawSingleFoot(canvas, rig, colors, { ankleX: x, ankleY: y, fx, fy, rx: 8.3, ry: 5.8, tilt: -0.66 });
    }
  } else {
    // Shortened legs and forward heels on the floor are the seated silhouette.
    for (const [side, ankle] of [
      [-1, 46],
      [1, 74],
    ]) {
      const kick = state === "sit" && side === -1 ? breath[i] * 3.6 : 0;
      drawSingleFoot(canvas, rig, colors, {
        ankleX: ankle,
        ankleY: 100,
        fx: 56 + side * 24,
        fy: 115 - kick,
        rx: 9,
        ry: 6.1,
        tilt: side * 0.36 + kick * 0.04,
      });
    }
  }
  drawLensHousing(canvas, rig, colors);
  drawOpticalEye(canvas, rig, pose, colors);

  // A little aperture vent in the lower barrel becomes the mouth at mealtimes.
  if (["eat", "drink", "yawn"].includes(state)) {
    const opening = state === "yawn" ? yawn[i] * 4 : 1.2;
    const mx = state === "eat" ? 70 : 61;
    const my = state === "eat" ? 88 : 94;
    const vent = rig.bodyPoly(ellipsePoly(mx, my, 3.8, 1 + opening, 24));
    if (state === "yawn" && opening > 1)
      canvas.stroke(vent, 2.3 * rig.s, solid(colors.soleCream), { closed: true });
    canvas.fill(vent, solid(colors.outline));
    if (opening > 2)
      canvas.stroke(
        rig.bodyPoly([
          [60, 96],
          [62, 96],
        ]),
        1.4 * rig.s,
        solid(studio.clay),
      );
  }

  if (resting) {
    arm([31, 83], [18, 100], [26, 107]);
    if (state === "sleep") quilt(stage(36, 85, 0.91), studio, sleepBreath[i], false);
    else arm([87, 85], [79, 101], [68, 109]);
  } else if (state === "sit") {
    arm([30, 82], [21, 103], [36, 106]);
    arm([90, 82], [91, 103], [78, 107]);
  } else if (state === "work" || state === "focus") {
    const focus = state === "focus";
    laptop(stage(75, 91), studio, i, focus);
    const tap = [0, 0.95, 0.26, 0.04, 0.72, 0.24, 1, 0.43][i] * 4;
    if (focus) arm([29, 82], [23, 101], at(41, 77));
    else arm([33, 86], [38, 112], [64, 117 - tap]);
    arm([80, 95], [84, 112], [76, focus ? 114 : 111 + tap]);
  } else if (state === "eat") {
    const bite = scoop[i];
    const handle = [86 + 1.5 * bite, 103 - 15 * bite];
    const mouth = at(70, 88);
    const tip = [64 + (mouth[0] - 64) * bite, 102 + (mouth[1] - 102) * bite];
    bowl(stage(62, 104), studio);
    spoon(stage(), studio, handle, tip, i >= 1 && i <= 4);
    arm([29, 82], [26, 105], [47, 106]);
    arm([88, 82], [98, 100 - 13 * bite], handle);
  } else if (state === "drink") {
    const lift = sip[i];
    const cx = 75 - 9 * lift,
      cy = 101 - 10 * lift;
    arm([30, 84], [34, 114], [cx - 5, cy + 16]);
    mug(stage(cx, cy), studio);
    arm([89, 82], [101, 98], [cx + 15, cy + 8]);
  } else if (state === "yawn") {
    const rub = yawn[i];
    arm([28, 78], [14, 89 - 13 * rub], [23 + 19 * rub, 96 - 25 * rub]);
    arm([90, 83], [92, 102], [79 - 15 * rub, 104 - 7 * rub]);
  }
}

function renderLensyFrame(pose, W = LENSY_CELL_WIDTH, H = LENSY_CELL_HEIGHT) {
  const canvas = new Canvas(W, H);
  const rig = makeRig(W, H, pose);
  const exhausted = pose.face === "dazed";
  const sleeping = pose.face === "sleeping";
  const colors = getPalette(exhausted, sleeping);

  if (ACTIVITIES[pose.state]) {
    drawActivity(canvas, rig, pose, colors);
    canvas.addOuterRim(1.32 * rig.s, colors.rimHalo, 0.88);
    return canvas.toRgbaBytes();
  }

  if (lensTapRows.some(([state]) => state === pose.state) && pose.state !== "tap-glance") {
    drawFeet(canvas, rig, pose, colors);
    if (!pose.grip && !pose.cover) drawArms(canvas, rig, pose, colors, "back");
    drawLensHousing(canvas, rig, colors);
    if (pose.back) drawRearCap(canvas, rig, pose, colors);
    else drawOpticalEye(canvas, rig, pose, colors);
    drawTapDetails(canvas, rig, pose, colors);
    canvas.addOuterRim(1.32 * rig.s, colors.rimHalo, 0.88);
    return canvas.toRgbaBytes();
  }

  // 1. Articulated feet & legs behind barrel.
  drawFeet(canvas, rig, pose, colors);

  // 2. Back-layer articulated arms (idle, waving, waiting, sprint, jump, exhausted).
  drawArms(canvas, rig, pose, colors, "back");

  // 3. Matte graphite camera barrel, focus lugs, mount dot, cream bezel & optical well.
  drawLensHousing(canvas, rig, colors);

  // 4. Concentric amber/orange optical glass eye, iris/pupil, eyelids & controlled speculars.
  drawOpticalEye(canvas, rig, pose, colors);

  // 5. Front-layer sleeping tucked hands.
  drawArms(canvas, rig, pose, colors, "front");

  // 6. TokenLens mini terminal + tapping hands for working / review poses.
  if (pose.work) {
    drawWorkConsole(canvas, rig, pose, colors);
  }

  // 7. State-specific accents (sprint puffs, wave ticks, jump glints, attention dot, review stars).
  drawMotionEffects(canvas, rig, pose, colors);

  // 8. Warm parchment-cream outer contrast halo so the matte graphite housing and limbs
  //    remain crisp against dark desktops while staying clean on light desktops.
  canvas.addOuterRim(1.32 * rig.s, colors.rimHalo, 0.88);

  // 9. Mirror horizontally for running-left so Lensy sprints head-first to the left.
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

const IDLE_BREATH = [0, 0.35, 0.75, 1.0, 0.85, 0.45, 0.05, -0.15];

function sprintPose(i, mirror) {
  const phase = (i / 8) * Math.PI * 2;
  const bob = Math.sin(phase * 2);
  return {
    mirror,
    sprint: true,
    lean: 3.4,
    pitch: 0.075 + Math.sin(phase) * 0.025,
    scaleX: 1.02,
    scaleY: 0.97 + bob * 0.02,
    dx: 1.5,
    dy: -1.6 + bob * 2.0,
    lookX: 1.55,
    lookY: -0.05,
    face: "open",
  };
}

function workPose(i, review) {
  const tap = i % 2;
  const thinkLift = review && i % 4 >= 2 ? -1.8 : 0;
  return {
    work: true,
    review,
    lean: 2.2,
    pitch: review ? 0.045 : 0.032,
    scaleX: 0.99,
    scaleY: 1.0 + (review ? (i % 4 >= 2 ? 0.02 : 0) : tap * 0.012),
    dx: -3.5,
    footShiftX: -3.5,
    dy: thinkLift,
    lookX: 1.15,
    lookY: 0.88,
    face: review ? "focused" : "open",
  };
}

function gazePose(idx) {
  const [gx, gy] = GAZE_DIRECTIONS[idx];
  return {
    lookX: gx * 2.15,
    lookY: gy * 2.05,
    lean: gx * 3.8,
    pitch: gx * 0.055,
    scaleX: 1 - gy * 0.012,
    scaleY: 1 - gy * 0.026,
    dy: gy * 1.8,
    armSway: gy * 0.6,
    face: "open",
  };
}

const lensTapNames = ["咔嚓拍照", "害羞捂眼", "对焦", "开心摇摆", "转个圈", "晕头转向"];
const beat = [0, .42, .89, 1, .87, .64, .27, 0];
const rock = [0, -.42, -.95, -.5, .54, 1, .43, 0];

const lensTapRows = [
  ["snapshot", i => ({
    grip: beat[i], shutter: [0, .25, .72, 1, .45, .12, 0, 0][i],
    scaleY: [1,.99,.97,.95,.87,.94,.98,1][i], flash: [0,0,0,0,1,.70,0,0][i],
  })],
  ["bashful", i => ({
    cover: [0,.44,.82,1,.56,1,.45,0][i], cheek: beat[i], lookX: .2 * rock[i], scaleY: 1 - .06 * beat[i],
  })],
  ["refocus", i => ({
    pupil: [1,1.68,.55,.35,1.7,1.45,.48,1][i], scaleX: 1 + .10 * beat[i],
    scaleY: 1 + .07 * beat[i], pitch: -.07 * beat[i], lookY: -.55 * beat[i],
  })],
  ["shimmy", i => ({
    pitch: .16 * rock[i], dx: 3 * rock[i], jumpArms: beat[i] || undefined,
    face: "smile-arc", blush: beat[i],
  })],
  glanceRow(gazePose),
  ["turn", i => ({
    scaleX: [1,.79,.45,.84,.99,.53,.77,1][i], back: i >= 3 && i <= 5,
    // The short dimension is barrel depth when the face turns edge-on.
    side: [0,.5,1,-.34,0,.8,-.55,0][i], stride: rock[i], dy: -1.8 * beat[i],
  })],
  ["woozy", i => ({
    orbit: beat[i], pitch: rock[i] * .19, dx: rock[i] * 5, lookX: 2 * Math.sin(i * 1.8) * beat[i],
    lookY: 1.5 * Math.cos(i * 1.8) * beat[i], stride: rock[i],
  })],
];

// Six overlapping sectors form a changing hexagonal opening. The leading edges
// stay visible throughout closure instead of scaling the pupil down to nothing.
function drawDiaphragm(canvas, rig, amount) {
  const colors = ["#655B52", "#3E3731", "#584E44", "#302924", "#655B52", "#413831"];
  const opening = 19 - 16.8 * amount;
  const turn = .69 * amount;
  const point = (r, a) => [60 + r * Math.cos(a), 67.5 + r * Math.sin(a)];
  for (let i = 0; i < 6; i++) {
    const a = turn + i * Math.PI / 3;
    const b = a + Math.PI / 3;
    const innerA = point(opening, a + .88);
    const innerB = point(opening, b + .88);
    const outer = Array.from({length: 9}, (_, j) => point(20.5, a + j * Math.PI / 24));
    canvas.fill(rig.bodyPoly([...outer, innerB, innerA]), solid(colors[i]));
  }
  for (let i = 0; i < 6; i++) {
    const a = turn + i * Math.PI / 3;
    canvas.stroke(rig.bodyPoly([point(20.2, a), point(opening, a + .88)]),
      1.4 * rig.s, solid("#C9B9A1"));
  }
}

function drawFlash(canvas, rig, strength) {
  const cx = 84, cy = 43;
  const burst = Array.from({length: 16}, (_, i) => {
    const a = i * Math.PI / 8;
    const r = (i % 2 ? 4.8 : i % 4 ? 11 : 17) * strength;
    return [cx + Math.cos(a) * r, cy + Math.sin(a) * r];
  });
  const pts = rig.bodyPoly(burst);
  canvas.stroke(pts, 3.8 * rig.s, solid("#BA4D1D"), {closed: true});
  canvas.stroke(pts, 2.1 * rig.s, solid("#FFD479"), {closed: true});
  canvas.fill(pts, solid("#FFFDF7"));
  for (const [dx, dy] of [[1,-1],[-1,-1],[1,1]]) {
    const ray = rig.bodyPoly([[cx+dx*12*strength, cy+dy*12*strength],
      [cx+dx*17*strength, cy+dy*17*strength]]);
    canvas.stroke(ray, 3.4*rig.s, solid("#BA4D1D"));
    canvas.stroke(ray, 1.8*rig.s, solid("#FFFDF7"));
  }
}

// Rounded fingertips, a separate thumb lobe, a contrasting palm and a cuff
// remain visible when the two palms meet over the eye.
const mittenSilhouette = [
  [-5,7],[-7,2],[-7,-7],[-6,-9],[-4.5,-9.5],[-3,-8],[-3,-11],
  [-1.5,-12.3],[.5,-11.8],[1.6,-9.7],[2,-10.4],[4,-10.6],[5.5,-9],
  [6.3,-4],[6.8,-1.7],[8,-3.2],[10,-3],[11,-1.2],[10.2,.8],
  [7.6,4.5],[4.6,7.5],[1.5,9],[-2,8.8],
];
function bashfulPalm(canvas, rig, side, reach, colors) {
  const x = 60 + side * (36 - 27.5 * reach);
  const y = 82 - 21 * reach;
  const size = .65 + .41 * reach;
  const tilt = side * (.50 - .30 * reach);
  const local = ([u,v]) => rotateAround(x - side*u*size, y + v*size, x, y, tilt);
  const shape = rig.bodyPoly(mittenSilhouette.map(local));
  canvas.stroke(shape, 3.4*rig.s, solid(colors.outline), {closed:true});
  canvas.fill(shape, solid("#655B52"));
  canvas.stroke(shape, 1.3*rig.s, solid("#EDE3D2"), {closed:true});
  canvas.fill(rig.bodyPoly(ellipsePoly(.2,1,4,4.4).map(local)), solid("#A8937E"));
  const seam = rig.bodyPoly([[-4,7.4],[1.8,8.4],[4.5,7.1]].map(local));
  canvas.stroke(seam, 2.3*rig.s, solid(colors.cuffCream));
}

function drawTapDetails(canvas, rig, pose, colors) {
  const {s, bodyPoly} = rig;
  const stroke = (pts, width, color) => canvas.stroke(bodyPoly(pts), width * s, solid(color));
  if (pose.shutter) drawDiaphragm(canvas, rig, pose.shutter);
  if (pose.grip || pose.cover) {
    const lift = pose.grip || pose.cover;
    for (const side of [-1, 1]) {
      const x = d => 60 + side * d;
      if (pose.cover) {
        const tipX = x(36 - 27.5 * lift);
        drawCapsuleArm(canvas, rig, sampleQuadCurve(x(31), 77, x(44), 94 - 9 * lift,
          tipX, 87 - 21 * lift), colors);
        bashfulPalm(canvas, rig, side, lift, colors);
      } else {
        drawCapsuleArm(canvas, rig, sampleQuadCurve(x(32),77,x(44),94-15*lift,
          x(38-10*lift),89-27*lift), colors);
      }
    }
    if (pose.cheek) {
      for (const side of [-1,1]) {
        const cheek = bodyPoly(ellipsePoly(60+side*22, 84, 7.2*pose.cheek, 4.4*pose.cheek, 32, side*.13));
        canvas.fill(cheek, solid("#F883A1"));
      }
    }
  }
  if (pose.flash) drawFlash(canvas, rig, pose.flash);
  if (pose.orbit) {
    for (let j=0;j<3;j++) {
      const a = pose.i * .86 + j * 2*Math.PI / 3;
      const points = rig.stagePoly(sparklePoly(60 + 28*Math.cos(a), 19 + 6*Math.sin(a), (3.3 + Math.sin(a))*pose.orbit + 1));
      canvas.stroke(points, 1.8 * s, solid("#7E4820"), {closed:true});
      canvas.fill(points, solid("#FFD479"));
    }
    const spiral = Array.from({length:35}, (_,j) => {
      const a = j * .32 + pose.i, r = j / 35 * 8 * pose.orbit;
      return [60 + Math.cos(a)*r, 67.5 + Math.sin(a)*r];
    });
    stroke(spiral, 1.6, "#FFE3B4");
  }
}

function drawRearCap(canvas, rig, pose, colors) {
  const center = 60 + 8 * pose.side;
  const cap = rig.bodyPoly(ellipsePoly(center, 67.5, 31, 30));
  canvas.stroke(cap, 3*rig.s, solid(colors.outline), {closed:true});
  canvas.fill(cap, solid(colors.shellDeep));
  for (const x of [-13,-6,1,8,15]) {
    const rib = rig.bodyPoly(sampleQuadCurve(center+x,52,center+x-1,67,center+x,82));
    canvas.stroke(rib, 2*rig.s, solid(colors.shellRimLight));
  }
}

export const LENSY_STATE_ROWS = [
  // Row 0: idle (col 0 = neutral resting; col 2 = web blink; col 6 = macOS blink)
  ["idle", (i) => {
    const b = IDLE_BREATH[i];
    return {
      scaleX: 1 - b * 0.012,
      scaleY: 1 + b * 0.022,
      armSway: b * 0.8,
      face: i === 2 || i === 6 ? "blink" : "open",
    };
  }],
  // Row 1: running-right (sprints facing right)
  ["running-right", (i) => sprintPose(i, false)],
  // Row 2: running-left (sprints facing left)
  ["running-left", (i) => sprintPose(i, true)],
  // Row 3: waving (cheerful tap greeting with raised left arm & happy smiling eye)
  ["waving", (i) => {
    const waveSeq = [-0.26, 0.32, -0.22, 0.34, -0.20, 0.30, -0.18, -0.24];
    const peak = i >= 1 && i <= 6;
    return {
      dx: 1.5,
      pitch: peak ? 0.055 : 0.015,
      lean: -1.4,
      waveAngle: waveSeq[i],
      waveFootTap: i === 2 || i === 4,
      waveSparkle: i === 2 || i === 4,
      scaleX: 0.99,
      scaleY: peak ? 1.022 : 1.0,
      dy: peak ? -1.0 : 0,
      blush: peak ? 0.48 : 0,
      face: i >= 2 && i <= 5 ? "happy" : "open",
    };
  }],
  // Row 4: jumping (celebration hop with tucked feet, starry-eyed joy & apex flash stars)
  ["jumping", (i) => {
    const jumps = [0, 6.0, 12.5, 16.5, 16.5, 11.5, 5.0, 0];
    const sqY = [0.91, 1.05, 1.04, 1.02, 1.02, 1.01, 0.97, 0.90][i];
    const sqX = [1.06, 0.96, 0.97, 0.98, 0.98, 0.99, 1.02, 1.07][i];
    const armLift = [0, 0.55, 0.9, 1.0, 1.0, 0.75, 0.35, 0][i];
    const flash = [0, 0, 0.55, 1.0, 0.92, 0.4, 0, 0][i];
    return {
      jump: jumps[i],
      scaleX: sqX,
      scaleY: sqY,
      tuck: i === 3 || i === 4,
      jumpArms: armLift,
      celebrateFlash: flash,
      blush: i >= 2 && i <= 5 ? 0.48 : 0,
      face: i >= 2 && i <= 5 ? "starry" : i === 7 ? "blink" : "open",
    };
  }],
  // Row 5: failed (exhausted / quota 100% — slumped low with splayed feet & × iris)
  ["failed", (i) => {
    const heave = [0, 0.45, 1.0, 0.75, 0.25, 0, 0.55, 0.9][i];
    return {
      scaleX: 1.07 + heave * 0.02,
      scaleY: 0.81 - heave * 0.035,
      pitch: -0.04,
      lean: -1.6,
      dy: 2.6 + heave * 0.8,
      face: "dazed",
    };
  }],
  // Row 6: waiting (attention / needs action — raised right arm + curious gaze)
  ["waiting", (i) => {
    const b = IDLE_BREATH[i];
    const sway = Math.sin((i / 8) * Math.PI * 2) * 0.18;
    return {
      dx: -1.5,
      askRaise: true,
      askSway: sway,
      askPulse: 0.5 + 0.5 * Math.sin((i / 8) * Math.PI * 2),
      pitch: -0.045,
      scaleX: 0.99,
      scaleY: 1.015 + b * 0.02,
      lookX: 0.95,
      lookY: -0.92,
      face: i === 6 ? "blink" : "curious",
    };
  }],
  // Row 7: running (working at TokenLens mini terminal)
  ["running", (i) => workPose(i, false)],
  // Row 8: review (deep focus at mini terminal with shutter brow & floating sparkles)
  ["review", (i) => workPose(i, true)],
  // Row 9: look-up-half (clockwise 0..7 starting at UP)
  ["look-up-half", (i) => gazePose(i)],
  // Row 10: look-down-half (clockwise 8..15 starting at DOWN)
  ["look-down-half", (i) => gazePose(i + LENSY_COLUMNS)],
  ...Object.keys(ACTIVITIES).map(action => [action, i => activityPose(action, i)]),
  ...lensTapRows,
];

// The crown follows the same rig as the head. Each guide describes both ends
// of its attachment line in the existing cell's coordinate system.
export function lensyCrownGuides() {
  return LENSY_STATE_ROWS.map(([state, makePose]) =>
    Array.from({ length: LENSY_COLUMNS }, (_, i) => {
      if (i >= (ACTIVITIES[state]?.frames ?? tapFrameCount(state))) return null;
      const pose = makePose(i);
      const rig = makeRig(LENSY_CELL_WIDTH, LENSY_CELL_HEIGHT, pose);
      const point = (x) => {
        const [px, py] = rig.mapBody(x, 32.4);
        return [pose.mirror ? LENSY_CELL_WIDTH - px : px, py];
      };
      const points = [point(60 - 8), point(60 + 8)];
      return pose.mirror ? points.reverse() : points;
    }),
  );
}

export function renderLensyAtlas(cellWidth = LENSY_CELL_WIDTH, cellHeight = LENSY_CELL_HEIGHT) {
  const rows = LENSY_STATE_ROWS.map(([state, makePose]) =>
    Array.from({ length: LENSY_COLUMNS }, (_, i) =>
      i >= (ACTIVITIES[state]?.frames ?? tapFrameCount(state)) ? null :
        renderLensyFrame({ state, i, ...makePose(i) }, cellWidth, cellHeight)),
  );
  return {
    cellWidth,
    cellHeight,
    rows,
    main: rows.slice(0, 11),
    sleeping: rows[11],
  };
}

export function buildLensyManifest() {
  return {
    id: "lensy",
    displayName: "小镜",
    description: "TokenLens 的原创小伙伴，眨着一只暖橙色镜头眼。",
    spriteVersionNumber: 2,
    spritesheetPath: "spritesheet.png",
    rows: LENSY_ROWS,
    cellWidth: LENSY_CELL_WIDTH,
    cellHeight: LENSY_CELL_HEIGHT,
    tokenlens: {
      sleepRow: 11,
      activities: ACTIVITIES,
      tapClips: tapClips(lensTapNames),
      pixelArt: false,
      anchors: { ...LENSY_ANCHORS },
    },
  };
}

const PINNED_LENSY_COLORS = [
  ...Object.values(studio),
  "#13100E", "#161311", "#25201D", "#3E3731", "#655B52", "#F0E8DA",
  "#FAF5EA", "#EDE3D2", "#C9B9A1", "#584E44", "#74543B", "#1A1513",
  "#BA4D1D", "#EC843B", "#F6A454", "#FBC47C", "#FFE09E", "#FFD494",
  "#5A2411", "#1E100A", "#FFFDF7", "#FFE3B4", "#F7B168", "#EE7E39",
  "#EDE4D4", "#DFD3BF", "#28231F", "#385659", "#0F2225", "#4B6D70", "#9BE6CD", "#FFD479",
];

export function generateLensyAssets() {
  const manifest = buildLensyManifest();
  const atlas = renderLensyAtlas(LENSY_CELL_WIDTH, LENSY_CELL_HEIGHT);
  const fullSheet = composeRgbaSheet(atlas.rows, LENSY_CELL_WIDTH, LENSY_CELL_HEIGHT);
  // Retain an indexed RGBA palette, including the prop and glass colors.
  const spritesheetPng = encodeIndexedRgbaPng(fullSheet, 144, PINNED_LENSY_COLORS, 20 * LENSY_CELL_HEIGHT, {
    y: 21 * LENSY_CELL_HEIGHT, height: LENSY_CELL_HEIGHT, inks: ["#F883A1", "#E999AC", "#BC748B"],
  });

  // Previews normalized to 96×104 per cell to match existing preview layout:
  // - contact sheet: 8 × 11 main rows (768 × 1144) on transparent background
  // - states strip:  8 key states × 2 rows (light #f4efe6 & dark #1c1a17, 768 × 208)
  const previewW = 96;
  const previewH = 104;
  const resizeCell = (cell) => resampleRgba(cell, LENSY_CELL_WIDTH, LENSY_CELL_HEIGHT, previewW, previewH);
  const contactRows = atlas.main.map((row) => row.map(resizeCell));
  const contactPng = encodeIndexedRgbaPng(composeRgbaSheet(contactRows, previewW, previewH), 256, PINNED_LENSY_COLORS);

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
    ["#f4efe6", "#1c1a17", ...PINNED_LENSY_COLORS],
  );

  return {
    manifest,
    spritesheet: spritesheetPng,
    contactPng,
    statesPng,
    atlas,
  };
}

export default {
  id: "lensy",
  group: "own",
  displayName: "小镜",
  description: "TokenLens 的原创小伙伴，眨着一只暖橙色镜头眼。",
  anchors: { ...LENSY_ANCHORS },
  customRenderer: generateLensyAssets,
};
