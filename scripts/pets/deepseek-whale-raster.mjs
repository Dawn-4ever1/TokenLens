// Zero-dependency vector rasterizer and RGBA PNG codec for the DeepSeek whale
// pet spritesheet. Uses analytical horizontal scanline coverage with 8× vertical
// supersampling for fills, exact segment-capsule distance fields for rounded
// strokes, premultiplied float compositing, and adaptive PNG scanline filters.
import { deflateSync, inflateSync } from "node:zlib";

// ---------- Color helpers ----------

export function hexToRgba(hex, alpha = 1) {
  const clean = hex.startsWith("#") ? hex.slice(1) : hex;
  const r = parseInt(clean.slice(0, 2), 16) / 255;
  const g = parseInt(clean.slice(2, 4), 16) / 255;
  const b = parseInt(clean.slice(4, 6), 16) / 255;
  const a = clean.length === 8 ? (parseInt(clean.slice(6, 8), 16) / 255) * alpha : alpha;
  return [r, g, b, a];
}

export function lerpRgba(c0, c1, t) {
  const k = Math.max(0, Math.min(1, t));
  return [
    c0[0] + (c1[0] - c0[0]) * k,
    c0[1] + (c1[1] - c0[1]) * k,
    c0[2] + (c1[2] - c0[2]) * k,
    c0[3] + (c1[3] - c0[3]) * k,
  ];
}

export function solid(hex, alpha = 1) {
  const c = hexToRgba(hex, alpha);
  return () => c;
}

export function linearGradient(x0, y0, x1, y1, stops) {
  const parsed = stops.map(([t, hex, a = 1]) => [t, hexToRgba(hex, a)]);
  const dx = x1 - x0;
  const dy = y1 - y0;
  const lenSq = dx * dx + dy * dy || 1;
  return (x, y) => {
    const t = Math.max(0, Math.min(1, ((x - x0) * dx + (y - y0) * dy) / lenSq));
    for (let i = 1; i < parsed.length; i++) {
      const [t0, c0] = parsed[i - 1];
      const [t1, c1] = parsed[i];
      if (t <= t1 || i === parsed.length - 1) {
        return lerpRgba(c0, c1, t1 === t0 ? 0 : (t - t0) / (t1 - t0));
      }
    }
    return parsed[0][1];
  };
}

export function radialGradient(cx, cy, rx, ry, stops) {
  const parsed = stops.map(([t, hex, a = 1]) => [t, hexToRgba(hex, a)]);
  const invRx = 1 / (rx || 1);
  const invRy = 1 / (ry || 1);
  return (x, y) => {
    const nx = (x - cx) * invRx;
    const ny = (y - cy) * invRy;
    const t = Math.max(0, Math.min(1, Math.hypot(nx, ny)));
    for (let i = 1; i < parsed.length; i++) {
      const [t0, c0] = parsed[i - 1];
      const [t1, c1] = parsed[i];
      if (t <= t1 || i === parsed.length - 1) {
        return lerpRgba(c0, c1, t1 === t0 ? 0 : (t - t0) / (t1 - t0));
      }
    }
    return parsed[0][1];
  };
}

// ---------- SVG path parsing & Bezier flattening ----------

const TOKEN_RE = /([MLCQZmlcqz])|(-?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?)/g;

export function parseSvgPath(d, steps = 16) {
  const tokens = [];
  for (const match of d.matchAll(TOKEN_RE)) {
    tokens.push(match[1] ?? Number(match[2]));
  }
  const subpaths = [];
  let current = null;
  let x = 0;
  let y = 0;
  let sx = 0;
  let sy = 0;
  let cmd = null;
  let idx = 0;

  const num = () => tokens[idx++];
  const addPoint = (px, py) => {
    const last = current[current.length - 1];
    if (!last || Math.hypot(px - last[0], py - last[1]) > 1e-4) {
      current.push([px, py]);
    }
  };

  while (idx < tokens.length) {
    if (typeof tokens[idx] === "string") {
      cmd = tokens[idx++];
    }
    if (cmd === "M" || cmd === "m") {
      const nx = num();
      const ny = num();
      x = cmd === "m" ? x + nx : nx;
      y = cmd === "m" ? y + ny : ny;
      sx = x;
      sy = y;
      current = [[x, y]];
      subpaths.push(current);
      cmd = cmd === "m" ? "l" : "L";
    } else if (cmd === "L" || cmd === "l") {
      const nx = num();
      const ny = num();
      x = cmd === "l" ? x + nx : nx;
      y = cmd === "l" ? y + ny : ny;
      addPoint(x, y);
    } else if (cmd === "C" || cmd === "c") {
      const rel = cmd === "c";
      const x1 = (rel ? x : 0) + num();
      const y1 = (rel ? y : 0) + num();
      const x2 = (rel ? x : 0) + num();
      const y2 = (rel ? y : 0) + num();
      const x3 = (rel ? x : 0) + num();
      const y3 = (rel ? y : 0) + num();
      const chord = Math.hypot(x3 - x, y3 - y);
      const polyLen = Math.hypot(x1 - x, y1 - y) + Math.hypot(x2 - x1, y2 - y1) + Math.hypot(x3 - x2, y3 - y2);
      const n = Math.max(4, Math.min(steps * 2, Math.ceil((polyLen - chord + 0.5) * 3 + steps * 0.4)));
      for (let i = 1; i <= n; i++) {
        const t = i / n;
        const u = 1 - t;
        const px = u * u * u * x + 3 * u * u * t * x1 + 3 * u * t * t * x2 + t * t * t * x3;
        const py = u * u * u * y + 3 * u * u * t * y1 + 3 * u * t * t * y2 + t * t * t * y3;
        addPoint(px, py);
      }
      x = x3;
      y = y3;
    } else if (cmd === "Q" || cmd === "q") {
      const rel = cmd === "q";
      const x1 = (rel ? x : 0) + num();
      const y1 = (rel ? y : 0) + num();
      const x2 = (rel ? x : 0) + num();
      const y2 = (rel ? y : 0) + num();
      for (let i = 1; i <= steps; i++) {
        const t = i / steps;
        const u = 1 - t;
        addPoint(u * u * x + 2 * u * t * x1 + t * t * x2, u * u * y + 2 * u * t * y1 + t * t * y2);
      }
      x = x2;
      y = y2;
    } else if (cmd === "Z" || cmd === "z") {
      x = sx;
      y = sy;
      cmd = null;
    } else {
      throw new Error(`Unsupported SVG path command: ${cmd}`);
    }
  }
  return subpaths;
}

export function ellipsePoly(cx, cy, rx, ry, segments = 40, rotation = 0) {
  const cos = Math.cos(rotation);
  const sin = Math.sin(rotation);
  const pts = [];
  for (let i = 0; i < segments; i++) {
    const a = (i / segments) * Math.PI * 2;
    const lx = Math.cos(a) * rx;
    const ly = Math.sin(a) * ry;
    pts.push([cx + lx * cos - ly * sin, cy + lx * sin + ly * cos]);
  }
  return pts;
}

export function roundedRectPoly(x, y, w, h, r, arcSteps = 6) {
  const rad = Math.min(r, w / 2, h / 2);
  const corners = [
    [x + w - rad, y + rad, -Math.PI / 2, 0],
    [x + w - rad, y + h - rad, 0, Math.PI / 2],
    [x + rad, y + h - rad, Math.PI / 2, Math.PI],
    [x + rad, y + rad, Math.PI, Math.PI * 1.5],
  ];
  const pts = [];
  for (const [cx, cy, a0, a1] of corners) {
    for (let i = 0; i <= arcSteps; i++) {
      const a = a0 + ((a1 - a0) * i) / arcSteps;
      pts.push([cx + Math.cos(a) * rad, cy + Math.sin(a) * rad]);
    }
  }
  return pts;
}

export function sampleQuadCurve(x0, y0, x1, y1, x2, y2, steps = 20) {
  const pts = [];
  for (let i = 0; i <= steps; i++) {
    const t = i / steps;
    const u = 1 - t;
    pts.push([u * u * x0 + 2 * u * t * x1 + t * t * x2, u * u * y0 + 2 * u * t * y1 + t * t * y2]);
  }
  return pts;
}

export function sampleCubicCurve(x0, y0, x1, y1, x2, y2, x3, y3, steps = 24) {
  const pts = [];
  for (let i = 0; i <= steps; i++) {
    const t = i / steps;
    const u = 1 - t;
    pts.push([
      u * u * u * x0 + 3 * u * u * t * x1 + 3 * u * t * t * x2 + t * t * t * x3,
      u * u * u * y0 + 3 * u * u * t * y1 + 3 * u * t * t * y2 + t * t * t * y3,
    ]);
  }
  return pts;
}

export function transformPoly(pts, fn) {
  return pts.map(([x, y]) => fn(x, y));
}

// ---------- Canvas (premultiplied float RGBA) ----------

const SUB_ROWS = 8;

export class Canvas {
  constructor(width, height) {
    this.width = width;
    this.height = height;
    this.data = new Float32Array(width * height * 4);
  }

  clear() {
    this.data.fill(0);
  }

  blendPixel(idx, r, g, b, a) {
    if (a <= 1e-5) return;
    const d = this.data;
    const inv = 1 - a;
    d[idx] = r * a + d[idx] * inv;
    d[idx + 1] = g * a + d[idx + 1] * inv;
    d[idx + 2] = b * a + d[idx + 2] * inv;
    d[idx + 3] = a + d[idx + 3] * inv;
  }

  // Computes anti-aliased per-pixel coverage [0..1] for one or more closed rings
  // using the non-zero winding rule and 8× vertical sub-scanlines.
  rasterizeMask(rings) {
    const { width, height } = this;
    const normalized = Array.isArray(rings[0]?.[0]) ? rings : [rings];
    let minY = height;
    let maxY = 0;
    const edges = [];
    for (const ring of normalized) {
      const n = ring.length;
      if (n < 3) continue;
      for (let i = 0; i < n; i++) {
        const [x0, y0] = ring[i];
        const [x1, y1] = ring[(i + 1) % n];
        if (Math.abs(y1 - y0) < 1e-7) continue;
        const yMin = Math.min(y0, y1);
        const yMax = Math.max(y0, y1);
        if (yMax <= 0 || yMin >= height) continue;
        if (yMin < minY) minY = yMin;
        if (yMax > maxY) maxY = yMax;
        edges.push({
          x0, y0, x1, y1,
          yMin, yMax,
          dir: y1 > y0 ? 1 : -1,
          invSlope: (x1 - x0) / (y1 - y0),
        });
      }
    }
    const yStart = Math.max(0, Math.floor(minY));
    const yEnd = Math.min(height - 1, Math.ceil(maxY));
    const mask = new Float32Array(width * height);
    if (!edges.length || yStart > yEnd) return { mask, yStart: 1, yEnd: 0 };

    const rowCov = new Float32Array(width);
    const hitsX = [];
    const hitsD = [];
    const invSub = 1 / SUB_ROWS;

    for (let py = yStart; py <= yEnd; py++) {
      rowCov.fill(0);
      for (let s = 0; s < SUB_ROWS; s++) {
        const y = py + (s + 0.5) * invSub;
        hitsX.length = 0;
        hitsD.length = 0;
        for (let i = 0; i < edges.length; i++) {
          const e = edges[i];
          if (y >= e.yMin && y < e.yMax) {
            hitsX.push(e.x0 + (y - e.y0) * e.invSlope);
            hitsD.push(e.dir);
          }
        }
        const m = hitsX.length;
        if (m < 2) continue;
        // Insertion sort is fast for the small number of crossings per scanline.
        for (let i = 1; i < m; i++) {
          const kx = hitsX[i];
          const kd = hitsD[i];
          let j = i - 1;
          while (j >= 0 && hitsX[j] > kx) {
            hitsX[j + 1] = hitsX[j];
            hitsD[j + 1] = hitsD[j];
            j--;
          }
          hitsX[j + 1] = kx;
          hitsD[j + 1] = kd;
        }
        let winding = 0;
        let spanStart = 0;
        for (let i = 0; i < m; i++) {
          const prev = winding;
          winding += hitsD[i];
          if (prev === 0 && winding !== 0) {
            spanStart = hitsX[i];
          } else if (prev !== 0 && winding === 0) {
            const x0 = Math.max(0, spanStart);
            const x1 = Math.min(width, hitsX[i]);
            if (x1 <= x0) continue;
            const px0 = Math.floor(x0);
            const px1 = Math.floor(x1);
            if (px0 === px1) {
              if (px0 < width) rowCov[px0] += (x1 - x0) * invSub;
            } else {
              rowCov[px0] += (px0 + 1 - x0) * invSub;
              for (let px = px0 + 1; px < px1; px++) rowCov[px] += invSub;
              if (px1 < width) rowCov[px1] += (x1 - px1) * invSub;
            }
          }
        }
      }
      mask.set(rowCov, py * width);
    }
    return { mask, yStart, yEnd };
  }

  fill(rings, paint, clipMask = null) {
    const { width } = this;
    const { mask, yStart, yEnd } = this.rasterizeMask(rings);
    for (let py = yStart; py <= yEnd; py++) {
      const row = py * width;
      for (let px = 0; px < width; px++) {
        let cov = mask[row + px];
        if (cov <= 1e-5) continue;
        if (clipMask) {
          cov *= clipMask[row + px];
          if (cov <= 1e-5) continue;
        }
        const [r, g, b, a] = paint(px + 0.5, py + 0.5);
        this.blendPixel((row + px) * 4, r, g, b, a * cov);
      }
    }
    return mask;
  }

  fillCircle(cx, cy, radius, paint, clipMask = null) {
    const { width, height } = this;
    const x0 = Math.max(0, Math.floor(cx - radius - 1.5));
    const x1 = Math.min(width - 1, Math.ceil(cx + radius + 1.5));
    const y0 = Math.max(0, Math.floor(cy - radius - 1.5));
    const y1 = Math.min(height - 1, Math.ceil(cy + radius + 1.5));
    for (let py = y0; py <= y1; py++) {
      const row = py * width;
      const dy = py + 0.5 - cy;
      for (let px = x0; px <= x1; px++) {
        const dx = px + 0.5 - cx;
        const dist = Math.hypot(dx, dy);
        let cov = Math.max(0, Math.min(1, radius + 0.55 - dist));
        if (cov <= 1e-5) continue;
        if (clipMask) {
          cov *= clipMask[row + px];
          if (cov <= 1e-5) continue;
        }
        const [r, g, b, a] = paint(px + 0.5, py + 0.5);
        this.blendPixel((row + px) * 4, r, g, b, a * cov);
      }
    }
  }

  // Capsule-union SDF stroke: smooth round caps and joins, never produces
  // miter spikes or self-intersection holes at acute corners.
  stroke(pts, lineWidth, paint, { closed = false, clipMask = null } = {}) {
    if (pts.length < 2 || lineWidth <= 0) return;
    const { width, height } = this;
    const rad = lineWidth / 2;
    const pad = rad + 1.5;
    const segCount = closed ? pts.length : pts.length - 1;
    let minX = width;
    let maxX = 0;
    let minY = height;
    let maxY = 0;
    for (const [x, y] of pts) {
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
    }
    const bx0 = Math.max(0, Math.floor(minX - pad));
    const bx1 = Math.min(width - 1, Math.ceil(maxX + pad));
    const by0 = Math.max(0, Math.floor(minY - pad));
    const by1 = Math.min(height - 1, Math.ceil(maxY + pad));
    if (bx0 > bx1 || by0 > by1) return;

    const bw = bx1 - bx0 + 1;
    const bh = by1 - by0 + 1;
    const distSq = new Float32Array(bw * bh);
    distSq.fill(1e9);

    for (let i = 0; i < segCount; i++) {
      const [ax, ay] = pts[i];
      const [bx, by] = pts[(i + 1) % pts.length];
      const sx0 = Math.max(bx0, Math.floor(Math.min(ax, bx) - pad));
      const sx1 = Math.min(bx1, Math.ceil(Math.max(ax, bx) + pad));
      const sy0 = Math.max(by0, Math.floor(Math.min(ay, by) - pad));
      const sy1 = Math.min(by1, Math.ceil(Math.max(ay, by) + pad));
      const vx = bx - ax;
      const vy = by - ay;
      const lenSq = vx * vx + vy * vy;
      const invLenSq = lenSq > 1e-8 ? 1 / lenSq : 0;
      for (let py = sy0; py <= sy1; py++) {
        const y = py + 0.5;
        const wy = y - ay;
        const dRow = (py - by0) * bw;
        for (let px = sx0; px <= sx1; px++) {
          const x = px + 0.5;
          const wx = x - ax;
          const t = invLenSq ? Math.max(0, Math.min(1, (wx * vx + wy * vy) * invLenSq)) : 0;
          const dx = wx - vx * t;
          const dy = wy - vy * t;
          const d2 = dx * dx + dy * dy;
          const di = dRow + (px - bx0);
          if (d2 < distSq[di]) distSq[di] = d2;
        }
      }
    }

    for (let py = by0; py <= by1; py++) {
      const row = py * width;
      const dRow = (py - by0) * bw;
      for (let px = bx0; px <= bx1; px++) {
        const d2 = distSq[dRow + (px - bx0)];
        if (d2 > (rad + 1.1) * (rad + 1.1)) continue;
        let cov = Math.max(0, Math.min(1, rad + 0.55 - Math.sqrt(d2)));
        if (cov <= 1e-5) continue;
        if (clipMask) {
          cov *= clipMask[row + px];
          if (cov <= 1e-5) continue;
        }
        const [r, g, b, a] = paint(px + 0.5, py + 0.5);
        this.blendPixel((row + px) * 4, r, g, b, a * cov);
      }
    }
  }

  // Draws a soft uniform outer contrast halo behind the current canvas content
  // so dark-blue silhouettes remain readable on dark desktops without muddying
  // their interior contour on light desktops.
  addOuterRim(radius, hex, strength = 0.85) {
    const { width, height, data } = this;
    const [rr, rg, rb, ra] = hexToRgba(hex, strength);
    const maxR = Math.ceil(radius + 1);
    const offsets = [];
    for (let dy = -maxR; dy <= maxR; dy++) {
      for (let dx = -maxR; dx <= maxR; dx++) {
        const dist = Math.hypot(dx, dy);
        if (dist <= radius + 0.55) {
          const weight = Math.max(0, Math.min(1, (radius + 0.45 - dist) * 1.25));
          if (weight > 1e-4) offsets.push([dx, dy, weight]);
        }
      }
    }
    const dilated = new Float32Array(width * height);
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const a = data[(y * width + x) * 4 + 3];
        if (a <= 1e-4) continue;
        for (let i = 0; i < offsets.length; i++) {
          const nx = x + offsets[i][0];
          const ny = y + offsets[i][1];
          if (nx < 0 || nx >= width || ny < 0 || ny >= height) continue;
          const v = a * offsets[i][2];
          const ni = ny * width + nx;
          if (v > dilated[ni]) dilated[ni] = v;
        }
      }
    }
    // Composite current content OVER the rim (destination-over).
    for (let i = 0; i < width * height; i++) {
      const idx = i * 4;
      const fa = data[idx + 3];
      const ba = dilated[i] * ra;
      if (ba <= 1e-5) continue;
      const inv = 1 - fa;
      data[idx] = data[idx] + rr * ba * inv;
      data[idx + 1] = data[idx + 1] + rg * ba * inv;
      data[idx + 2] = data[idx + 2] + rb * ba * inv;
      data[idx + 3] = fa + ba * inv;
    }
  }

  mirrorHorizontal() {
    const { width, height, data } = this;
    const half = Math.floor(width / 2);
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < half; x++) {
        const a = (y * width + x) * 4;
        const b = (y * width + (width - 1 - x)) * 4;
        for (let c = 0; c < 4; c++) {
          const tmp = data[a + c];
          data[a + c] = data[b + c];
          data[b + c] = tmp;
        }
      }
    }
  }

  // Returns straight (non-premultiplied) 8-bit RGBA pixels with RGB zeroed on
  // fully transparent pixels for clean PNG compression.
  toRgbaBytes() {
    const { width, height, data } = this;
    const out = Buffer.alloc(width * height * 4);
    for (let i = 0; i < width * height; i++) {
      const s = i * 4;
      const a = Math.max(0, Math.min(1, data[s + 3]));
      const aByte = Math.round(a * 255);
      if (aByte === 0) continue;
      const inv = 1 / a;
      out[s] = Math.round(Math.max(0, Math.min(1, data[s] * inv)) * 255);
      out[s + 1] = Math.round(Math.max(0, Math.min(1, data[s + 1] * inv)) * 255);
      out[s + 2] = Math.round(Math.max(0, Math.min(1, data[s + 2] * inv)) * 255);
      out[s + 3] = aByte;
    }
    return out;
  }
}

// ---------- Sheet assembly & resampling ----------

export function composeRgbaSheet(rows, cellWidth, cellHeight, rowBackgrounds = []) {
  const cols = rows[0].length;
  const width = cols * cellWidth;
  const height = rows.length * cellHeight;
  const pixels = Buffer.alloc(width * height * 4);

  for (let r = 0; r < rows.length; r++) {
    const bgHex = rowBackgrounds[r];
    const bg = bgHex ? hexToRgba(bgHex, 1).map((v) => Math.round(v * 255)) : null;
    if (bg) {
      for (let y = 0; y < cellHeight; y++) {
        const dstRow = (r * cellHeight + y) * width * 4;
        for (let x = 0; x < width; x++) {
          const o = dstRow + x * 4;
          pixels[o] = bg[0];
          pixels[o + 1] = bg[1];
          pixels[o + 2] = bg[2];
          pixels[o + 3] = 255;
        }
      }
    }
    for (let c = 0; c < cols; c++) {
      const cell = rows[r][c];
      if (!cell) continue;
      for (let y = 0; y < cellHeight; y++) {
        const srcRow = y * cellWidth * 4;
        const dstRow = ((r * cellHeight + y) * width + c * cellWidth) * 4;
        if (!bg) {
          cell.copy(pixels, dstRow, srcRow, srcRow + cellWidth * 4);
        } else {
          for (let x = 0; x < cellWidth; x++) {
            const s = srcRow + x * 4;
            const d = dstRow + x * 4;
            const sa = cell[s + 3] / 255;
            if (sa === 0) continue;
            const inv = 1 - sa;
            pixels[d] = Math.round(cell[s] * sa + pixels[d] * inv);
            pixels[d + 1] = Math.round(cell[s + 1] * sa + pixels[d + 1] * inv);
            pixels[d + 2] = Math.round(cell[s + 2] * sa + pixels[d + 2] * inv);
            pixels[d + 3] = 255;
          }
        }
      }
    }
  }
  return { width, height, pixels };
}

// Area-averaged premultiplied resample for crisp preview sizing.
export function resampleRgba(src, srcW, srcH, dstW, dstH) {
  if (srcW === dstW && srcH === dstH) return Buffer.from(src);
  const dst = Buffer.alloc(dstW * dstH * 4);
  const scaleX = srcW / dstW;
  const scaleY = srcH / dstH;
  for (let dy = 0; dy < dstH; dy++) {
    const sy0 = dy * scaleY;
    const sy1 = (dy + 1) * scaleY;
    const iy0 = Math.floor(sy0);
    const iy1 = Math.min(srcH - 1, Math.floor(sy1 - 1e-6));
    for (let dx = 0; dx < dstW; dx++) {
      const sx0 = dx * scaleX;
      const sx1 = (dx + 1) * scaleX;
      const ix0 = Math.floor(sx0);
      const ix1 = Math.min(srcW - 1, Math.floor(sx1 - 1e-6));
      let pr = 0;
      let pg = 0;
      let pb = 0;
      let pa = 0;
      let area = 0;
      for (let sy = iy0; sy <= iy1; sy++) {
        const wy = Math.min(sy + 1, sy1) - Math.max(sy, sy0);
        for (let sx = ix0; sx <= ix1; sx++) {
          const wx = Math.min(sx + 1, sx1) - Math.max(sx, sx0);
          const w = wx * wy;
          const o = (sy * srcW + sx) * 4;
          const a = src[o + 3] / 255;
          pr += (src[o] / 255) * a * w;
          pg += (src[o + 1] / 255) * a * w;
          pb += (src[o + 2] / 255) * a * w;
          pa += a * w;
          area += w;
        }
      }
      const outA = pa / (area || 1);
      const aByte = Math.round(Math.max(0, Math.min(1, outA)) * 255);
      if (aByte === 0) continue;
      const d = (dy * dstW + dx) * 4;
      const inv = 1 / pa;
      dst[d] = Math.round(Math.max(0, Math.min(1, pr * inv)) * 255);
      dst[d + 1] = Math.round(Math.max(0, Math.min(1, pg * inv)) * 255);
      dst[d + 2] = Math.round(Math.max(0, Math.min(1, pb * inv)) * 255);
      dst[d + 3] = aByte;
    }
  }
  return dst;
}

// ---------- RGBA PNG codec (colorType = 6, adaptive scanline filters) ----------

const crcTable = Array.from({ length: 256 }, (_, i) => {
  for (let bit = 0; bit < 8; bit++) i = (i >>> 1) ^ (i & 1 ? 0xedb88320 : 0);
  return i >>> 0;
});

function pngChunk(type, data) {
  const output = Buffer.alloc(data.length + 12);
  output.writeUInt32BE(data.length);
  output.write(type, 4, "ascii");
  output.set(data, 8);
  let crc = 0xffffffff;
  for (const byte of output.subarray(4, -4)) crc = (crc >>> 8) ^ crcTable[(crc ^ byte) & 255];
  output.writeUInt32BE((crc ^ 0xffffffff) >>> 0, output.length - 4);
  return output;
}

function paeth(a, b, c) {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  return pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
}

export function encodeRgbaPng({ width, height, pixels }) {
  const bpp = 4;
  const stride = width * bpp;
  const scanlines = Buffer.alloc((stride + 1) * height);
  const candidates = Array.from({ length: 5 }, () => Buffer.alloc(stride));

  for (let y = 0; y < height; y++) {
    const row = pixels.subarray(y * stride, (y + 1) * stride);
    const prev = y > 0 ? pixels.subarray((y - 1) * stride, y * stride) : null;
    let bestFilter = 0;
    let bestScore = Infinity;

    for (let f = 0; f < 5; f++) {
      const buf = candidates[f];
      let score = 0;
      for (let i = 0; i < stride; i++) {
        const raw = row[i];
        const a = i >= bpp ? row[i - bpp] : 0;
        const b = prev ? prev[i] : 0;
        const c = prev && i >= bpp ? prev[i - bpp] : 0;
        let v;
        if (f === 0) v = raw;
        else if (f === 1) v = (raw - a) & 255;
        else if (f === 2) v = (raw - b) & 255;
        else if (f === 3) v = (raw - ((a + b) >> 1)) & 255;
        else v = (raw - paeth(a, b, c)) & 255;
        buf[i] = v;
        score += v < 128 ? v : 256 - v;
      }
      if (score < bestScore) {
        bestScore = score;
        bestFilter = f;
      }
    }
    const dst = y * (stride + 1);
    scanlines[dst] = bestFilter;
    candidates[bestFilter].copy(scanlines, dst + 1);
  }

  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header[8] = 8; // 8-bit channel depth
  header[9] = 6; // RGBA
  return Buffer.concat([
    Buffer.from("89504e470d0a1a0a", "hex"),
    pngChunk("IHDR", header),
    pngChunk("IDAT", deflateSync(scanlines, { level: 9 })),
    pngChunk("IEND", Buffer.alloc(0)),
  ]);
}

// ---------- Deterministic 256-color RGBA palette quantizer (PLTE + tRNS) ----------

function medianCutBuckets(entries, maxBuckets) {
  if (!entries.length || maxBuckets <= 0) return [];
  if (entries.length <= maxBuckets) {
    return entries.map((e) => [e.r, e.g, e.b, e.a]);
  }
  const boxes = [entries];
  const stats = (box) => {
    let r0 = 255, r1 = 0, g0 = 255, g1 = 0, b0 = 255, b1 = 0, a0 = 255, a1 = 0;
    let total = 0;
    for (const e of box) {
      if (e.r < r0) r0 = e.r;
      if (e.r > r1) r1 = e.r;
      if (e.g < g0) g0 = e.g;
      if (e.g > g1) g1 = e.g;
      if (e.b < b0) b0 = e.b;
      if (e.b > b1) b1 = e.b;
      if (e.a < a0) a0 = e.a;
      if (e.a > a1) a1 = e.a;
      total += e.count;
    }
    const mins = [r0, g0, b0, a0];
    const maxs = [r1, g1, b1, a1];
    const ranges = [r1 - r0, g1 - g0, b1 - b0, (a1 - a0) * 1.5];
    let axis = 0;
    for (let i = 1; i < 4; i++) if (ranges[i] > ranges[axis]) axis = i;
    return { range: ranges[axis], axis, mid: (mins[axis] + maxs[axis]) / 2, total };
  };

  while (boxes.length < maxBuckets) {
    let bestIdx = -1;
    let bestScore = -1;
    let bestAxis = 0;
    let bestMid = 0;
    for (let i = 0; i < boxes.length; i++) {
      if (boxes[i].length < 2) continue;
      const s = stats(boxes[i]);
      if (s.range <= 0) continue;
      // Log-weighted range keeps small vibrant accent clusters (gold/cyan/white)
      // from being drowned out by large uniform areas.
      const score = s.range * Math.log2(s.total + 2);
      if (score > bestScore) {
        bestScore = score;
        bestIdx = i;
        bestAxis = s.axis;
        bestMid = s.mid;
      }
    }
    if (bestIdx < 0) break;
    const box = boxes.splice(bestIdx, 1)[0];
    const key = ["r", "g", "b", "a"][bestAxis];
    box.sort((x, y) => x[key] - y[key] || x.key - y.key);
    let split = box.findIndex((e) => e[key] > bestMid);
    if (split <= 0 || split >= box.length) split = Math.floor(box.length / 2);
    boxes.push(box.slice(0, split), box.slice(split));
  }

  return boxes.map((box) => {
    let sr = 0, sg = 0, sb = 0, sa = 0, w = 0;
    for (const e of box) {
      sr += e.r * e.count;
      sg += e.g * e.count;
      sb += e.b * e.count;
      sa += e.a * e.count;
      w += e.count;
    }
    return [Math.round(sr / w), Math.round(sg / w), Math.round(sb / w), Math.round(sa / w)];
  });
}

// Encodes an RGBA pixel buffer as a compact 8-bit indexed RGBA PNG (colorType=3)
// with full 256-entry PLTE + tRNS alpha table so anti-aliased semi-transparent
// edges remain silky smooth at ~4-5x smaller file size than 32-bit RGBA.
export function encodeIndexedRgbaPng({ width, height, pixels }, maxColors = 256, pinnedHexes = [], paletteHeight = height, accentBand) {
  const opaqueMap = new Map();
  const semiMap = new Map();
  const count = width * height;
  // Use the approved rows to lock the original palette when appending actions.
  for (let i = 0; i < width * paletteHeight; i++) {
    const o = i * 4;
    const a = pixels[o + 3];
    if (a === 0) continue;
    const r = pixels[o];
    const g = pixels[o + 1];
    const b = pixels[o + 2];
    const key = (((r << 24) | (g << 16) | (b << 8) | a) >>> 0);
    const map = a === 255 ? opaqueMap : semiMap;
    const hit = map.get(key);
    if (hit) hit.count += 1;
    else map.set(key, { key, r, g, b, a, count: 1 });
  }

  // Pin exact anchor/background colors + top frequent exact opaque fills verbatim
  // so brand blue, pure white highlights, accents, and preview backgrounds never shift.
  const pinnedKeys = new Set();
  const pinned = [];
  const addPinned = (r, g, b, a = 255) => {
    const key = (((r << 24) | (g << 16) | (b << 8) | a) >>> 0);
    if (pinnedKeys.has(key)) return;
    pinnedKeys.add(key);
    pinned.push([r, g, b, a]);
  };
  for (const hex of pinnedHexes) {
    const [r, g, b, a] = hexToRgba(hex, 1).map((v) => Math.round(v * 255));
    addPinned(r, g, b, a);
  }
  const byFreq = [...opaqueMap.values()].sort((x, y) => y.count - x.count || x.key - y.key);
  for (const entry of byFreq.slice(0, 28)) {
    if (entry.count >= 16) addPinned(entry.r, entry.g, entry.b, 255);
  }

  const opaqueEntries = [...opaqueMap.values()]
    .filter((e) => !pinnedKeys.has(e.key))
    .sort((x, y) => x.key - y.key);
  const semiEntries = [...semiMap.values()].sort((x, y) => x.key - y.key);
  const avail = Math.max(0, maxColors - 1 - pinned.length);
  const opaqueSlots = semiEntries.length === 0
    ? Math.min(opaqueEntries.length, avail)
    : Math.min(opaqueEntries.length, Math.max(Math.floor(avail * 0.50), avail - semiEntries.length));
  const semiSlots = Math.min(semiEntries.length, avail - opaqueSlots);

  const palette = [
    [0, 0, 0, 0],
    ...pinned,
    ...medianCutBuckets(opaqueEntries, opaqueSlots),
    ...medianCutBuckets(semiEntries, semiSlots),
  ];

  // Separate opaque vs translucent palette indices for fast exact matching.
  const opaqueIdx = [];
  const semiIdx = [];
  for (let i = 1; i < palette.length; i++) {
    if (palette[i][3] === 255) opaqueIdx.push(i);
    else semiIdx.push(i);
  }
  // Local accent inks must not requantize any previously approved pixel.
  const accentPool = [...opaqueIdx];
  for (const hex of accentBand?.inks ?? []) {
    accentPool.push(palette.length);
    palette.push(hexToRgba(hex, 1).map(v => Math.round(v * 255)));
  }
  const accentStart = (accentBand?.y ?? height) * width;
  const accentEnd = accentStart + (accentBand?.height ?? 0) * width;
  const cache = new Map(), accentCache = new Map();
  const expanded = palette.length > 256;
  const indices = expanded ? new Uint16Array(count) : Buffer.alloc(count);
  for (let i = 0; i < count; i++) {
    const o = i * 4;
    const a = pixels[o + 3];
    if (a === 0) continue;
    const r = pixels[o];
    const g = pixels[o + 1];
    const b = pixels[o + 2];
    const key = (((r << 24) | (g << 16) | (b << 8) | a) >>> 0);
    const accent = a === 255 && i >= accentStart && i < accentEnd;
    const lookup = accent ? accentCache : cache;
    let idx = lookup.get(key);
    if (idx === undefined) {
      const pool = accent ? accentPool : a === 255 ? opaqueIdx : (semiIdx.length ? semiIdx : opaqueIdx);
      let best = pool[0] ?? 0;
      let bestDist = Infinity;
      for (let j = 0; j < pool.length; j++) {
        const pi = pool[j];
        const p = palette[pi];
        const dr = r - p[0];
        const dg = g - p[1];
        const db = b - p[2];
        const da = (a - p[3]) * 2.2;
        const d = dr * dr + dg * dg + db * db + da * da;
        if (d < bestDist) {
          bestDist = d;
          best = pi;
          if (d === 0) break;
        }
      }
      idx = best;
      lookup.set(key, idx);
    }
    indices[i] = idx;
  }

  if (expanded) {
    const rgba = Buffer.alloc(count * 4);
    for (let i = 0; i < count; i++) rgba.set(palette[indices[i]], i * 4);
    return encodeRgbaPng({width, height, pixels: rgba});
  }

  // Filter 0 (None) compresses best for indexed palettes; test None and Sub/Up per row.
  const scanlines = Buffer.alloc((width + 1) * height);
  for (let y = 0; y < height; y++) {
    const dst = y * (width + 1);
    scanlines[dst] = 0;
    indices.copy(scanlines, dst + 1, y * width, (y + 1) * width);
  }

  const plte = Buffer.alloc(palette.length * 3);
  const trns = Buffer.alloc(palette.length);
  let lastNonOpaque = 0;
  for (let i = 0; i < palette.length; i++) {
    plte[i * 3] = palette[i][0];
    plte[i * 3 + 1] = palette[i][1];
    plte[i * 3 + 2] = palette[i][2];
    trns[i] = palette[i][3];
    if (palette[i][3] < 255) lastNonOpaque = i;
  }

  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0);
  header.writeUInt32BE(height, 4);
  header[8] = 8; // 8-bit indexed
  header[9] = 3; // indexed color
  return Buffer.concat([
    Buffer.from("89504e470d0a1a0a", "hex"),
    pngChunk("IHDR", header),
    pngChunk("PLTE", plte),
    pngChunk("tRNS", trns.subarray(0, lastNonOpaque + 1)),
    pngChunk("IDAT", deflateSync(scanlines, { level: 9 })),
    pngChunk("IEND", Buffer.alloc(0)),
  ]);
}

export function decodeRgbaPng(file) {
  if (file.subarray(0, 8).toString("hex") !== "89504e470d0a1a0a") {
    throw new Error("Invalid PNG signature");
  }
  const chunks = new Map();
  const idat = [];
  for (let offset = 8; offset < file.length;) {
    const length = file.readUInt32BE(offset);
    const type = file.toString("ascii", offset + 4, offset + 8);
    const data = file.subarray(offset + 8, offset + 8 + length);
    if (type === "IDAT") idat.push(data);
    else chunks.set(type, data);
    offset += length + 12;
  }
  const header = chunks.get("IHDR");
  if (!header) throw new Error("Missing IHDR chunk");
  const width = header.readUInt32BE(0);
  const height = header.readUInt32BE(4);
  const bitDepth = header[8];
  const colorType = header[9];
  if (bitDepth !== 8 || (colorType !== 6 && colorType !== 3)) {
    throw new Error(`Expected 8-bit RGBA or indexed PNG, got depth=${bitDepth} colorType=${colorType}`);
  }
  const bpp = colorType === 6 ? 4 : 1;
  const stride = width * bpp;
  const raw = inflateSync(Buffer.concat(idat));
  if (raw.length !== (stride + 1) * height) {
    throw new Error("Unexpected inflated scanline length");
  }
  const unpacked = Buffer.alloc(stride * height);
  for (let y = 0; y < height; y++) {
    const filter = raw[y * (stride + 1)];
    const src = raw.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1));
    const dst = unpacked.subarray(y * stride, (y + 1) * stride);
    const prev = y > 0 ? unpacked.subarray((y - 1) * stride, y * stride) : null;
    for (let i = 0; i < stride; i++) {
      const x = src[i];
      const a = i >= bpp ? dst[i - bpp] : 0;
      const b = prev ? prev[i] : 0;
      const c = prev && i >= bpp ? prev[i - bpp] : 0;
      if (filter === 0) dst[i] = x;
      else if (filter === 1) dst[i] = (x + a) & 255;
      else if (filter === 2) dst[i] = (x + b) & 255;
      else if (filter === 3) dst[i] = (x + ((a + b) >> 1)) & 255;
      else if (filter === 4) dst[i] = (x + paeth(a, b, c)) & 255;
      else throw new Error(`Unsupported PNG filter ${filter}`);
    }
  }
  if (colorType === 6) {
    return { width, height, pixels: unpacked, colorType };
  }
  const plte = chunks.get("PLTE");
  const trns = chunks.get("tRNS") ?? Buffer.alloc(0);
  if (!plte) throw new Error("Missing PLTE chunk");
  const pixels = Buffer.alloc(width * height * 4);
  for (let i = 0; i < width * height; i++) {
    const idx = unpacked[i];
    const o = i * 4;
    pixels[o] = plte[idx * 3] ?? 0;
    pixels[o + 1] = plte[idx * 3 + 1] ?? 0;
    pixels[o + 2] = plte[idx * 3 + 2] ?? 0;
    pixels[o + 3] = idx < trns.length ? trns[idx] : 255;
  }
  return { width, height, pixels, colorType, paletteEntries: plte.length / 3, alphaEntries: trns.length };
}
