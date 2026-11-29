// A shared little teal terminal for work/review, drawn in front of the torso.
// Characters supply their own arm/paw colors (or draw a different work prop).
export const consolePalette = {
  q: "#263b3d", p: "#476769", t: "#82a9a5", u: "#9fe1c9", g: "#ffd083",
};

export function drawConsole(stage, pose, [edge, light, mid]) {
  const y = pose.review ? 16 : 17;
  const key = pose.i % 4;
  stage.grid(12, y, [
    "..qqqqqqq.",
    ".qppppppq.",
    ".qpppppq..",
    ".qpppppq..",
    "qqqqqqqq..",
    "qtptptptq.",
    ".qqqqqqqqq",
  ]);
  stage.grid(14, y + 2, [pose.review ? "uuupg" : "ttt..", key < 2 ? "t...." : "tt..."]);
  stage.pixel(13 + key, y + 5, pose.review ? "g" : "u");

  const tap = pose.i % 2;
  stage.grid(8 + tap, y + 3 + tap, [edge + mid + "..", "." + mid + light + edge, ".." + edge + edge]);
  stage.grid(20, y + 4 - tap, [edge + mid, light + edge]);
  if (pose.review) {
    stage.grid(20, y - 3, key < 2 ? ["..g", ".g.", "..t"] : [".t.", "..g", ".g."]);
  }
}
