// A prop is painted in the same antialiased 120×130 stage as its character.
// Keeping the origin on the hinge / rim / hem lets the hands follow the prop.
import { ellipsePoly, parseSvgPath, solid } from "./deepseek-whale-raster.mjs";

export const ACTIVITIES = {
  sleep: { row: 11, frames: 8, fps: 3, loop: "breathe" },
  work: { row: 12, frames: 8, fps: 6, loop: "loop" },
  focus: { row: 13, frames: 6, fps: 3, loop: "breathe" },
  sit: { row: 14, frames: 6, fps: 3, loop: "breathe" },
  lie: { row: 15, frames: 6, fps: 3, loop: "breathe" },
  eat: { row: 16, frames: 8, fps: 4, loop: "loop" },
  drink: { row: 17, frames: 6, fps: 3, loop: "loop" },
  stretch: { row: 18, frames: 6, fps: 3, loop: "once" },
  yawn: { row: 19, frames: 6, fps: 3, loop: "once" },
};

export const scoop = [0, 0.08, 0.38, 0.83, 1, 0.92, 0.53, 0.12];
export const sip = [0, 0.3, 0.86, 1, 0.76, 0.22];
export const reach = [0, 0.32, 0.84, 1, 0.81, 0.12];
export const yawn = [0.05, 0.43, 0.93, 1, 0.5, 0];
export const breath = [0, 0.36, 0.89, 1, 0.58, 0.12];
export const sleepBreath = [0, 0.2, 0.58, 0.91, 1, 0.81, 0.41, 0.1];

// Local drawing coordinates; mirror props without mirroring the pet's face.
export function pen(canvas, scale, ox = 0, oy = 0, direction = 1, height = 1) {
  const map = (points) => points.map(([x, y]) => [(ox + direction * x) * scale, (oy + y * height) * scale]);
  function shape(points, fill, ink, width = 2) {
    const pts = map(points);
    if (ink) canvas.stroke(pts, width * scale, solid(ink), { closed: true });
    canvas.fill(pts, solid(fill));
  }
  return {
    shape,
    path(d, fill, ink, width) {
      shape(parseSvgPath(d, 8)[0], fill, ink, width);
    },
    oval(x, y, rx, ry, fill, ink, width, angle = 0) {
      shape(ellipsePoly(x, y, rx, ry, 28, angle), fill, ink, width);
    },
    line(points, width, ink) {
      canvas.stroke(map(points), width * scale, solid(ink));
    },
  };
}

const STUDIO = {
  ink: "#292522",
  shadow: "#446766",
  cloth: "#659390",
  cuff: "#E9C481",
  stitch: "#D9E3CC",
  pillow: "#F6E7CA",
  welt: "#AD8E69",
  metal: "#385659",
  glass: "#172E30",
  code: "#9BE6CD",
  clay: "#C77446",
  glaze: "#FFF0D5",
  tea: "#97572F",
};
const TIDE = {
  ink: "#23395B",
  shadow: "#497E94",
  cloth: "#77B8C3",
  cuff: "#F7D388",
  stitch: "#DAF0E6",
  pillow: "#E5F3FC",
  welt: "#85A8C5",
  metal: "#3F5B88",
  glass: "#162B4B",
  code: "#83DEF4",
  clay: "#F5BE68",
  glaze: "#FFF1CF",
  tea: "#AF6C41",
};
export const studio = STUDIO;
export const tide = TIDE;

export function pillow(p, c) {
  // Four pinched corners and an inset, broken piped seam.
  p.path(
    "M2 10 Q0 4 5 5 Q14 6 23 1 Q31 -2 35 1 Q38 4 34 9 Q40 22 33 25 Q22 24 11 29 Q4 32 2 28 Q1 25 4 22 Q1 18 2 10Z",
    c.pillow,
    c.ink,
    2.1,
  );
  p.path("M3 24 Q8 27 16 23 Q24 20 32 21 L35 18 Q37 25 32 25 Q22 24 11 29 Q4 32 2 28Z", c.welt);
  p.line(
    [
      [5, 10],
      [7, 13],
      [9, 14],
    ],
    1.4,
    c.welt,
  );
  p.line(
    [
      [6, 23],
      [9, 20],
    ],
    1.4,
    c.welt,
  );
}

// Blanket crosses the hip diagonally. The tucked hem stays on the ground
// while the broad top fold and its motifs rise and fall over the belly.
export function quilt(p, c, b, ocean) {
  const top = -2 * b;
  p.path(
    `M0 24 Q9 23 18 14 Q32 -1 46 ${top} Q58 ${top - 1} 63 10 Q70 18 72 32 Q73 37 67 38 Q36 40 4 37 Q-1 35 0 24Z`,
    c.cloth,
    c.ink,
    2.5,
  );
  p.path("M3 32 Q26 36 43 34 Q58 33 60 21 Q66 25 67 35 L70 33 Q72 39 57 38 Q19 40 3 36Z", c.shadow);
  p.path(
    `M0 23 Q10 21 20 11 Q36 ${top - 5} 46 ${top - 2} Q53 ${top - 3} 58 2 L55 8 Q49 ${top + 2} 43 ${top + 5} Q32 ${top + 6} 22 17 Q11 28 2 30Z`,
    c.cuff,
    c.ink,
    1.6,
  );
  p.line(
    [
      [5, 25],
      [11, 22],
      [17, 18],
    ],
    1.3,
    c.glaze,
  );
  for (const [x, y] of [
    [23, 29],
    [42, 16],
    [54, 28],
  ]) {
    if (ocean) {
      p.path(
        `M${x - 5} ${y - b} Q${x - 2} ${y + 2 - b} ${x} ${y - 2 - b} Q${x + 2} ${y + 1 - b} ${x + 5} ${y - 1 - b} Q${x + 3} ${y + 4 - b} ${x} ${y + 1 - b} Q${x - 3} ${y + 4 - b} ${x - 5} ${y - b}Z`,
        c.stitch,
      );
    } else {
      p.shape(
        [
          [x, y - 3 - b],
          [x + 1.3, y - 1 - b],
          [x + 4, y - b],
          [x + 1, y + 1 - b],
          [x, y + 3 - b],
          [x - 1, y + 1 - b],
          [x - 4, y - b],
          [x - 1, y - 1 - b],
        ],
        c.stitch,
      );
    }
  }
  p.line(
    [
      [60, 15],
      [62, 18],
      [62.5, 22],
    ],
    1.5,
    c.shadow,
  );
}

export function cushion(p, c) {
  p.path(
    "M-29 1 Q-30 -3 -21 -5 Q-2 -9 18 -6 Q28 -5 30 -1 Q31 5 18 6 Q-8 9 -25 5 Q-30 4 -29 1Z",
    c.shadow,
    c.ink,
  );
  p.path("M-28 -1 Q-29 -5 -16 -6 Q3 -9 20 -6 Q30 -5 29 -1 Q23 3 3 4 Q-22 6 -28 -1Z", c.cloth);
  p.line(
    [
      [17, 2],
      [22, 1],
      [25, 0],
    ],
    1.4,
    c.stitch,
  );
}

export function laptop(p, c, frame, focus) {
  // Three-quarter view. The display faces inward, across the keybed.
  p.path("M1 20 L31 13 L16 24 Q15 25 12 25 L-16 31 Q-19 31 -19 28Z", c.metal, c.ink, 2.3);
  p.shape(
    [
      [-16, 27],
      [0, 18],
      [29, 13],
      [13, 22],
    ],
    c.welt,
  );
  for (const [x, y] of [
    [-5, 24],
    [1, 22.6],
    [8, 21],
    [15, 19.4],
    [-1, 21.1],
    [6, 19.5],
  ]) {
    p.line(
      [
        [x, y],
        [x + 3, y - 0.65],
      ],
      1.55,
      c.ink,
    );
  }
  p.line(
    [
      [-14, 28],
      [-7, 26.5],
    ],
    1.3,
    c.pillow,
  );
  p.path(
    "M0 19 L-2 -3 Q-2 -6 1 -7 L25 -12 Q28 -13 29 -9 L32 12 Q32 15 29 15 L3 21 Q0 22 0 19Z",
    c.metal,
    c.ink,
    2.4,
  );
  p.shape(
    [
      [1, -3],
      [26, -9],
      [29, 12],
      [4, 17],
    ],
    c.glass,
  );
  p.line(
    [
      [4, 0],
      [15, -2.5],
    ],
    1.5,
    c.code,
  );
  p.line(
    [
      [5, 4],
      [7, 5],
      [5.5, 7],
    ],
    1.4,
    c.code,
  );
  p.line(
    [
      [10, 5],
      [focus ? 21 : 15 + (frame % 5), focus ? 2.5 : 3.5],
    ],
    1.8,
    focus ? c.cuff : c.code,
  );
  p.line(
    [
      [10, 10],
      [17, 8.4],
    ],
    1.35,
    c.code,
  );
  if (frame % 4 < 3)
    p.line(
      [
        [20, 8],
        [22, 7.6],
      ],
      1.5,
      c.cuff,
    );
}

export function bowl(p, c) {
  p.path("M-18 0 Q-17 10 -9 14 L-7 16 Q0 18 7 16 L9 13 Q17 10 18 0Z", c.clay, c.ink, 2.4);
  p.path("M-18 -1 Q-16 -7 0 -7 Q15 -7 18 -2 Q21 4 1 6 Q-17 6 -18 -1Z", c.glaze, c.ink, 1.7);
  p.oval(0, -0.3, 15, 3.6, c.tea);
  for (const [x, y] of [
    [-8, -1],
    [1, -2],
    [8, 0],
  ])
    p.oval(x, y, 4, 2.7, c.glaze);
  p.line(
    [
      [-6, 2],
      [-3, 0.6],
    ],
    1.9,
    c.cloth,
  );
  p.line(
    [
      [5, 1],
      [8, 2],
    ],
    1.9,
    c.clay,
  );
  p.line(
    [
      [-11, 7],
      [-7, 10],
      [-4, 10.5],
    ],
    1.6,
    c.glaze,
  );
}

export function spoon(p, c, handle, tip, full) {
  p.line([handle, tip], 4.1, c.ink);
  p.line([handle, tip], 2, c.welt);
  p.oval(...tip, 5.5, 3.3, c.pillow, c.ink, 1.8, -0.35);
  if (full) p.oval(tip[0], tip[1] - 1.4, 3.6, 2.4, c.cuff);
}

// Lidded café tumbler with a paper sleeve and bent straw. Coordinates are
// centered on the rim; pass the lip separately so sipping stays registered.
export function cup(p, c, lip) {
  p.path("M-10 0 L10 0 L8 20 Q7 23 0 23 Q-7 23 -8 20Z", c.cloth, c.ink, 2.2);
  p.path("M-9 6 Q0 9 9 6 L8 15 Q0 18 -8 15Z", c.pillow, c.ink, 1.2);
  p.oval(0, 11.5, 2.7, 2.2, c.clay);
  p.oval(0, 0, 11.3, 3.6, c.glaze, c.ink, 2);
  p.line([[0, -1], [-1, -12], lip], 3.9, c.ink);
  p.line([[0, -1], [-1, -12], lip], 1.9, c.cuff);
}

// Glazed studio mug. Draw the open handle as two nested curves so the
// desktop (and the holding hand) can still show through it.
export function mug(p, c) {
  const loop = [
    [9, 4],
    [15, 3],
    [18, 5],
    [18, 9],
    [16, 12],
    [10, 13],
  ];
  p.line(loop, 6, c.ink);
  p.line(loop, 3, c.pillow);
  p.path("M-12 0 Q0 -4 11 0 L10 12 Q10 19 1 20 Q-10 21 -11 13Z", c.cloth, c.ink, 2.3);
  p.path("M-10 10 Q0 14 10 10 L9 14 Q1 18 -10 14Z", c.cuff);
  p.oval(-0.3, 0, 11.5, 3.8, c.pillow, c.ink, 1.9);
  p.oval(-0.3, 0.3, 8.8, 2.0, c.tea);
  p.line(
    [
      [-8, 4],
      [-8, 7],
    ],
    1.65,
    c.stitch,
  );
}
