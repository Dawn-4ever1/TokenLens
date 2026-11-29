export const WIDTH = 24;
export const HEIGHT = 26;
export const BASELINE = 23; // Inclusive logical pixel row; leave two clear rows below.
export const COLUMNS = 8;

function frame(character, pose) {
  const pixels = new Uint8Array(WIDTH * HEIGHT);
  const indices = new Map(Object.keys(character.palette).map((symbol, i) => [symbol, i + 1]));

  function pixel(x, y, color) {
    if (color === ".") return;
    if (!Number.isInteger(x) || !Number.isInteger(y) || x < 1 || x >= WIDTH - 1 || y < 1 || y >= HEIGHT - 1) {
      throw new RangeError(`${character.id}/${pose.state}[${pose.i}]: pixel outside the safe margin at (${x}, ${y})`);
    }
    if (!indices.has(color)) throw new Error(`${character.id}: unknown palette symbol "${color}"`);
    pixels[y * WIDTH + (pose.mirror ? WIDTH - 1 - x : x)] = indices.get(color);
  }

  function painter(map) {
    const point = (x, y, color) => {
      if (color !== ".") pixel(...map(x, y), color);
    };
    return {
      pixel: point,
      grid(x, y, rows) {
        rows.forEach((row, dy) => [...row].forEach((color, dx) => point(x + dx, y + dy, color)));
      },
    };
  }

  // Limbs and props use stage coordinates. Torso layers share an integer
  // shear so the gaze, face and outline move together rather than smearing.
  const stage = painter((x, y) => [x, y - pose.jump]);
  const torso = painter((x, y) => {
    const compressed = pose.squash && y < 19 ? Math.min(pose.squash, 19 - y) : 0;
    return [x + (y <= 13 ? pose.lean : 0), y + pose.bob + compressed - pose.jump];
  });
  character.draw({ stage, torso }, pose);
  return pixels;
}

const breath = [0, 0, 0, -1, -1, -1, 0, 0];
const directions = [
  [0, -2], [1, -2], [1, -1], [2, -1], [2, 0], [2, 1], [1, 1], [1, 2],
  [0, 2], [-1, 2], [-1, 1], [-2, 1], [-2, 0], [-2, -1], [-1, -1], [-1, -2],
];

export const ROWS = [
  ["idle", (i) => ({ bob: breath[i], face: i === 6 ? "closed" : "open" })],
  ["running-right", (i) => sprint(i, false)],
  ["running-left", (i) => sprint(i, true)],
  ["waving", (i) => ({ wave: [0, 1, 2, 1, 2, 1, 2, 0][i], lean: -1 })],
  ["jumping", (i) => ({
    jump: [0, 1, 2, 3, 3, 2, 1, 0][i],
    squash: i === 0 || i === 7 ? 1 : 0,
    tuck: i === 3 || i === 4,
    face: i === 7 ? "closed" : "open",
  })],
  ["failed", (i) => ({
    squash: [3, 4, 4, 3, 3, 3, 4, 4][i], bob: 2, lean: -1, face: "dazed",
  })],
  ["waiting", (i) => ({
    ask: true, bob: breath[i], lookX: 1, lookY: -1, face: i === 6 ? "closed" : "open",
  })],
  ["running", (i) => work(i, false)],
  ["review", (i) => work(i, true)],
  ["look-up-half", (i) => gaze(i)],
  ["look-down-half", (i) => gaze(i + COLUMNS)],
];

function sprint(i, mirror) {
  return {
    mirror, sprint: true, lean: 1, step: i, bob: [0, -1, -1, 0, 0, -1, -1, 0][i],
    lookX: 2,
  };
}

function work(i, review) {
  return {
    work: true, review, lean: 1, lookX: 1, lookY: 1,
    bob: review && i % 4 >= 2 ? -1 : 0,
    face: review ? "focused" : "open",
  };
}

function gaze(i) {
  const [lookX, lookY] = directions[i];
  return { lookX, lookY, lean: Math.sign(lookX), bob: lookY === -2 ? -1 : 0, squash: lookY === 2 ? 1 : 0 };
}

function renderRow(character, state, poses) {
  return Array.from({ length: COLUMNS }, (_, i) => frame(character, {
    face: "open", jump: 0, tuck: false, squash: 0, bob: 0, lean: 0, lookX: 0, lookY: 0,
    state, i, ...poses(i),
  }));
}

export function renderPet(character) {
  return {
    main: ROWS.map(([state, poses]) => renderRow(character, state, poses)),
    sleeping: renderRow(character, "sleeping", (i) => ({ face: "closed", bob: breath[i] })),
  };
}

// Transparent source indices leave the destination alone, including empty
// frame slots. The only scaling is whole-pixel nearest-neighbour replication.
export function sheet(rows, scale, backgrounds = []) {
  const width = rows[0].length * WIDTH * scale;
  const height = rows.length * HEIGHT * scale;
  const pixels = Buffer.alloc(width * height);
  for (let row = 0; row < rows.length; row++) {
    const top = row * HEIGHT * scale;
    if (backgrounds[row]) pixels.fill(backgrounds[row], top * width, (top + HEIGHT * scale) * width);
    for (const [col, sprite] of rows[row].entries()) {
      if (!sprite) continue;
      const left = col * WIDTH * scale;
      for (let y = 0; y < HEIGHT * scale; y++) {
        for (let x = 0; x < WIDTH * scale; x++) {
          const index = sprite[Math.floor(y / scale) * WIDTH + Math.floor(x / scale)];
          if (index !== 0) pixels[(top + y) * width + left + x] = index;
        }
      }
    }
  }
  return { width, height, pixels };
}
