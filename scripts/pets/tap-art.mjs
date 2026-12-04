// The 10 fps gaze strip holds each original exposure for exactly 300 ms.
export const glanceRow = gazePose => ["tap-glance", i => gazePose(i < 3 ? 12 : 4)];
export const tapFrameCount = state => state === "tap-glance" ? 6 : 8;

export function tapClips(names) {
  return [
    ["招手", 3, 8, 9], [names[0], 20, 8, 6], ["小跳", 4, 8, 10],
    [names[1], 21, 8, 6], [names[2], 22, 8, 6], [names[3], 23, 8, 6],
    ["左右张望", 24, 6, 10], [names[4], 25, 8, 6], [names[5], 26, 8, 6],
  ].map(([label, row, frames, fps]) => ({label, row, frames, fps}));
}
