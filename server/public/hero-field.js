(() => {
  'use strict';

  const SELECTOR = 'canvas[data-hero-field]';
  const INITIALIZED = new WeakSet();

  const TAU = Math.PI * 2;
  const MAX_DPR = 2;
  const MAX_BACKING_SIDE = 3200;
  const MAX_BACKING_PIXELS = 4200000;
  const MAX_DT = 0.05;

  // 3D depth volume for continuous outward perspective flow and foreground/background parallax.
  const Z_NEAR = 0.96;
  const Z_FAR = 2.66;
  const Z_SPAN = Z_FAR - Z_NEAR;
  const Z_SPEED = 0.068;
  const BOX_OVERDRAW = 1.05;
  const VISIBLE_FRACTION_ESTIMATE = 0.45;

  // Moderate density budget: sparse, airy distribution of several hundred short strokes.
  const AREA_PER_VISIBLE_PARTICLE = 2350;
  const MIN_VISIBLE_TARGET = 120;
  const MAX_VISIBLE_TARGET = 480;
  const MAX_POOL_SIZE = 1120;

  // R3 quasi-random constants (from the plastic constant x^4 = x + 1) for even, non-grid seeding.
  const R3_A1 = 0.8191725133961645;
  const R3_A2 = 0.6710436067037893;
  const R3_A3 = 0.5497004779019703;
  const WRAP_SHIFT_U = 0.3819660112501051;
  const WRAP_SHIFT_V = 0.6180339887498949;

  // Curated cool (cyan / cobalt blue / indigo) and warm (coral red / orange / amber) stops
  // tuned for crispness on white and warm-white (#f8f6f1) backgrounds.
  const COLOR_CYAN = [24, 162, 214];
  const COLOR_SKY_BLUE = [36, 126, 240];
  const COLOR_BLUE = [46, 102, 244];
  const COLOR_INDIGO = [86, 78, 226];

  const COLOR_CORAL = [230, 76, 78];
  const COLOR_VERMILION = [239, 100, 60];
  const COLOR_ORANGE = [243, 140, 44];
  const COLOR_AMBER = [234, 176, 36];

  function clamp(value, min, max) {
    return value < min ? min : value > max ? max : value;
  }

  function lerp(a, b, t) {
    return a + (b - a) * t;
  }

  function smoothstep(edge0, edge1, x) {
    const t = clamp((x - edge0) / (edge1 - edge0), 0, 1);
    return t * t * (3 - 2 * t);
  }

  function fract(x) {
    return x - Math.floor(x);
  }

  function hash(index, salt) {
    const value = Math.sin(index * 127.1 + salt * 311.7) * 43758.5453123;
    return value - Math.floor(value);
  }

  function shortestAngleDelta(from, to) {
    let delta = (to - from + Math.PI) % TAU;
    if (delta < 0) {
      delta += TAU;
    }
    return delta - Math.PI;
  }

  function mixRgb(c0, c1, t, out) {
    out[0] = Math.round(c0[0] + (c1[0] - c0[0]) * t);
    out[1] = Math.round(c0[1] + (c1[1] - c0[1]) * t);
    out[2] = Math.round(c0[2] + (c1[2] - c0[2]) * t);
  }

  function sampleFieldColor(nx, ny, time, particle, out) {
    const slowTime = time * 0.072;

    // Two slowly drifting warm regions paired with a gentle wave so cool and warm areas
    // shift organically across the hero without abrupt boundaries or muddy mixing.
    const w1Angle = -0.35 + slowTime * 0.88 + 0.28 * Math.sin(slowTime * 0.58);
    const w1x = Math.cos(w1Angle) * 0.60;
    const w1y = Math.sin(w1Angle) * 0.54;
    const dx1 = nx - w1x;
    const dy1 = ny - w1y;
    const lobe1 = Math.exp(-(dx1 * dx1 * 0.92 + dy1 * dy1 * 1.04) / 0.50);

    const w2Angle = 2.40 - slowTime * 0.64 + 0.32 * Math.cos(slowTime * 0.44);
    const w2x = Math.cos(w2Angle) * 0.66;
    const w2y = Math.sin(w2Angle) * 0.58;
    const dx2 = nx - w2x;
    const dy2 = ny - w2y;
    const lobe2 = 0.88 * Math.exp(-(dx2 * dx2 * 1.04 + dy2 * dy2 * 1.04) / 0.42);

    const wave =
      0.08 * Math.sin(nx * 2.0 - ny * 1.5 + slowTime * 1.2) +
      0.06 * Math.cos(nx * 1.4 + ny * 2.1 - slowTime * 0.85);

    const useFirstLobe = lobe1 >= lobe2;
    const warmPotential = (useFirstLobe ? lobe1 : lobe2) + wave + particle.warmJitter;

    if (warmPotential > 0.50) {
      // Warm zone: anchor coral red and orange/amber on adjacent flanks of each drifting lobe
      // so both hues always flow side by side without collapsing into a single flat color.
      const axisAngle = (useFirstLobe ? w1Angle : w2Angle) + 0.35;
      const ldx = useFirstLobe ? dx1 : dx2;
      const ldy = useFirstLobe ? dy1 : dy2;
      const flank = -ldx * Math.sin(axisAngle) + ldy * Math.cos(axisAngle);
      const warmCore = smoothstep(0.50, 0.78, warmPotential);
      const flankTone = smoothstep(-0.52, 0.48, flank);
      const warmTone = clamp(
        flankTone * 0.78 + warmCore * 0.24 + particle.toneJitter,
        0,
        1
      );

      if (warmTone < 0.36) {
        mixRgb(COLOR_CORAL, COLOR_VERMILION, warmTone / 0.36, out);
      } else if (warmTone < 0.72) {
        mixRgb(COLOR_VERMILION, COLOR_ORANGE, (warmTone - 0.36) / 0.36, out);
      } else {
        mixRgb(COLOR_ORANGE, COLOR_AMBER, (warmTone - 0.72) / 0.28, out);
      }
      return;
    }

    // Cool zone: primarily cobalt blue & indigo, with a localized subtle cyan pocket orbiting
    // in open cool space away from the warm lobes so cyan stays consistently present yet restrained.
    const cyanAngle = (w1Angle + w2Angle) * 0.5 + Math.PI + 0.18 * Math.sin(slowTime * 0.51);
    const cyanX = Math.cos(cyanAngle) * 0.66;
    const cyanY = Math.sin(cyanAngle) * 0.58;
    const dcSq = (nx - cyanX) * (nx - cyanX) + (ny - cyanY) * (ny - cyanY);
    const cyanPull = Math.exp(-dcSq / 0.34);

    const coolWave =
      0.62 +
      0.26 * Math.sin(nx * 1.6 + ny * 1.3 + slowTime * 1.05) +
      0.18 * Math.cos(nx * 1.1 - ny * 1.8 - slowTime * 0.72);
    const borderPull = smoothstep(0.22, 0.50, warmPotential);
    const baseCool = lerp(coolWave, 0.96, borderPull * 0.72);
    const coolTone = clamp(
      lerp(baseCool, 0.02, cyanPull * (1 - borderPull * 0.85) * 0.94) + particle.toneJitter,
      0,
      1
    );

    if (coolTone < 0.22) {
      mixRgb(COLOR_CYAN, COLOR_SKY_BLUE, coolTone / 0.22, out);
    } else if (coolTone < 0.58) {
      mixRgb(COLOR_SKY_BLUE, COLOR_BLUE, (coolTone - 0.22) / 0.36, out);
    } else {
      mixRgb(COLOR_BLUE, COLOR_INDIGO, (coolTone - 0.58) / 0.42, out);
    }
  }

  function createParticle(index) {
    const jitterU = (hash(index, 1) - 0.5) * 0.032;
    const jitterV = (hash(index, 2) - 0.5) * 0.032;
    const jitterW = (hash(index, 3) - 0.5) * 0.05;

    const u = fract(0.5 + index * R3_A1 + jitterU) * 2 - 1;
    const v = fract(0.5 + index * R3_A2 + jitterV) * 2 - 1;
    const w = fract(0.5 + index * R3_A3 + jitterW);

    const alphaRoll = hash(index, 4);
    let alphaTier;
    if (alphaRoll < 0.26) {
      // Very faint atmospheric strokes for layered depth.
      alphaTier = lerp(0.22, 0.44, alphaRoll / 0.26);
    } else if (alphaRoll < 0.74) {
      alphaTier = lerp(0.56, 0.82, (alphaRoll - 0.26) / 0.48);
    } else {
      alphaTier = lerp(0.84, 1.0, (alphaRoll - 0.74) / 0.26);
    }

    const sizeBias = hash(index, 5);
    const dotRoll = hash(index, 6);

    return {
      u,
      v,
      z: Z_NEAR + w * Z_SPAN,
      speedScale: lerp(0.84, 1.18, hash(index, 7)),
      sizeBias,
      isMicroDot: dotRoll < 0.22,
      alphaTier,
      angleJitter: (hash(index, 8) - 0.5) * 0.22,
      phase: hash(index, 9) * TAU,
      warmJitter: (hash(index, 10) - 0.5) * 0.11,
      toneJitter: (hash(index, 11) - 0.5) * 0.12,
      // Per-particle damped pointer offset and orientation state.
      ox: 0,
      oy: 0,
      ovx: 0,
      ovy: 0,
      renderAngle: 0,
      hasAngle: false,
    };
  }

  function addMediaListener(mql, handler) {
    if (!mql) {
      return;
    }
    if (typeof mql.addEventListener === 'function') {
      mql.addEventListener('change', handler);
    } else if (typeof mql.addListener === 'function') {
      mql.addListener(handler);
    }
  }

  function removeMediaListener(mql, handler) {
    if (!mql) {
      return;
    }
    if (typeof mql.removeEventListener === 'function') {
      mql.removeEventListener('change', handler);
    } else if (typeof mql.removeListener === 'function') {
      mql.removeListener(handler);
    }
  }

  function mountHeroField(canvas) {
    if (INITIALIZED.has(canvas)) {
      return;
    }
    const pointerSurface = document.body;
    const ctx = canvas.getContext('2d', { alpha: true });
    if (!ctx) {
      return;
    }
    INITIALIZED.add(canvas);

    const reducedMotionQuery =
      typeof window.matchMedia === 'function'
        ? window.matchMedia('(prefers-reduced-motion: reduce)')
        : null;
    const coarsePointerQuery =
      typeof window.matchMedia === 'function'
        ? window.matchMedia('(hover: none), (pointer: coarse)')
        : null;

    let cssWidth = 0;
    let cssHeight = 0;
    let backingWidth = 0;
    let backingHeight = 0;
    let scaleX = 1;
    let scaleY = 1;

    let pool = [];
    let activeCount = 0;
    let simTime = 0;
    let rafId = 0;
    let lastTimestamp = 0;
    let isHidden = Boolean(document.hidden);

    // Pointer state tracked across the page (canvas itself is pointer-events: none).
    const pointer = {
      active: false,
      hasPosition: false,
      targetX: 0,
      targetY: 0,
      x: 0,
      y: 0,
      vx: 0,
      vy: 0,
      strength: 0,
    };

    const rgbScratch = [0, 0, 0];

    function isStaticMode() {
      const reduced = Boolean(reducedMotionQuery && reducedMotionQuery.matches);
      const touchPrimary = Boolean(coarsePointerQuery && coarsePointerQuery.matches);
      return reduced || touchPrimary;
    }

    function shouldAnimate() {
      return !isHidden && !isStaticMode() && cssWidth >= 2 && cssHeight >= 2;
    }

    function ensurePoolSize(targetPool) {
      const clampedPool = clamp(targetPool, 0, MAX_POOL_SIZE);
      while (pool.length < clampedPool) {
        pool.push(createParticle(pool.length));
      }
      activeCount = clampedPool;
    }

    function resetPointerOffsets() {
      pointer.active = false;
      pointer.hasPosition = false;
      pointer.vx = 0;
      pointer.vy = 0;
      pointer.strength = 0;
      for (let i = 0; i < pool.length; i += 1) {
        const p = pool[i];
        p.ox = 0;
        p.oy = 0;
        p.ovx = 0;
        p.ovy = 0;
        p.hasAngle = false;
      }
    }

    function updateSize() {
      const rect = canvas.getBoundingClientRect();
      const nextWidth = Math.max(0, Math.round(rect.width));
      const nextHeight = Math.max(0, Math.round(rect.height));

      if (nextWidth < 2 || nextHeight < 2) {
        cssWidth = 0;
        cssHeight = 0;
        stopLoop();
        return false;
      }

      const rawDpr = window.devicePixelRatio || 1;
      let effectiveDpr = Math.min(rawDpr, MAX_DPR);

      if (nextWidth * effectiveDpr > MAX_BACKING_SIDE) {
        effectiveDpr = MAX_BACKING_SIDE / nextWidth;
      }
      if (nextHeight * effectiveDpr > MAX_BACKING_SIDE) {
        effectiveDpr = Math.min(effectiveDpr, MAX_BACKING_SIDE / nextHeight);
      }

      const projectedPixels = nextWidth * effectiveDpr * (nextHeight * effectiveDpr);
      if (projectedPixels > MAX_BACKING_PIXELS) {
        effectiveDpr *= Math.sqrt(MAX_BACKING_PIXELS / projectedPixels);
      }

      const nextBackingW = Math.max(1, Math.round(nextWidth * effectiveDpr));
      const nextBackingH = Math.max(1, Math.round(nextHeight * effectiveDpr));

      const sizeChanged =
        nextWidth !== cssWidth ||
        nextHeight !== cssHeight ||
        nextBackingW !== backingWidth ||
        nextBackingH !== backingHeight;

      cssWidth = nextWidth;
      cssHeight = nextHeight;
      backingWidth = nextBackingW;
      backingHeight = nextBackingH;
      scaleX = backingWidth / cssWidth;
      scaleY = backingHeight / cssHeight;

      if (canvas.width !== backingWidth) {
        canvas.width = backingWidth;
      }
      if (canvas.height !== backingHeight) {
        canvas.height = backingHeight;
      }

      const area = cssWidth * cssHeight;
      const visibleTarget = clamp(
        Math.round(area / AREA_PER_VISIBLE_PARTICLE),
        MIN_VISIBLE_TARGET,
        MAX_VISIBLE_TARGET
      );
      const targetPool = Math.round(visibleTarget / VISIBLE_FRACTION_ESTIMATE);
      ensurePoolSize(targetPool);

      return sizeChanged;
    }

    function stepSimulation(dt) {
      simTime += dt;

      // Smoothly track pointer position, velocity, and presence.
      const targetStrength = pointer.active ? 1 : 0;
      const strengthRate = pointer.active ? 9.5 : 4.2;
      pointer.strength += (targetStrength - pointer.strength) * (1 - Math.exp(-strengthRate * dt));
      if (pointer.strength < 0.001 && !pointer.active) {
        pointer.strength = 0;
      }

      if (pointer.hasPosition) {
        const follow = 1 - Math.exp(-20 * dt);
        const prevX = pointer.x;
        const prevY = pointer.y;
        pointer.x += (pointer.targetX - pointer.x) * follow;
        pointer.y += (pointer.targetY - pointer.y) * follow;

        const instVx = clamp((pointer.x - prevX) / Math.max(dt, 0.004), -900, 900);
        const instVy = clamp((pointer.y - prevY) / Math.max(dt, 0.004), -900, 900);
        const velBlend = 1 - Math.exp(-12 * dt);
        pointer.vx += (instVx - pointer.vx) * velBlend;
        pointer.vy += (instVy - pointer.vy) * velBlend;
      } else {
        const decay = Math.exp(-8 * dt);
        pointer.vx *= decay;
        pointer.vy *= decay;
      }

      const width = cssWidth;
      const height = cssHeight;
      const halfW = width * 0.5;
      const halfH = height * 0.5;
      const cx = halfW;
      const cy = height * 0.48;
      const spanX = halfW * Z_FAR * BOX_OVERDRAW;
      const spanY = halfH * Z_FAR * BOX_OVERDRAW;

      const minDim = Math.min(width, height);
      const interactRadius = clamp(minDim * 0.37, 125, 295);
      const maxPush = interactRadius * 0.31;
      const pointerSpeed = Math.hypot(pointer.vx, pointer.vy);
      const speedNorm = Math.min(pointerSpeed / 460, 1);
      const sweepDirX = pointerSpeed > 1 ? pointer.vx / pointerSpeed : 0;
      const sweepDirY = pointerSpeed > 1 ? pointer.vy / pointerSpeed : 0;
      const hasPointerInfluence = pointer.strength > 0.001 && pointer.hasPosition;

      // Substep spring integration if dt is large so motion stays silky at any refresh rate.
      const substeps = dt > 0.025 ? 2 : 1;
      const subDt = dt / substeps;

      for (let i = 0; i < activeCount; i += 1) {
        const p = pool[i];
        p.z -= Z_SPEED * p.speedScale * dt;

        if (p.z < Z_NEAR) {
          p.z += Z_SPAN;
          // Shift slab coordinates cleanly on wrap so long-running playback stays fresh without clumping.
          p.u = fract((p.u + 1) * 0.5 + WRAP_SHIFT_U) * 2 - 1;
          p.v = fract((p.v + 1) * 0.5 + WRAP_SHIFT_V) * 2 - 1;
          p.ox = 0;
          p.oy = 0;
          p.ovx = 0;
          p.ovy = 0;
          p.hasAngle = false;
        }

        const invZ = 1 / p.z;
        const bx = cx + p.u * spanX * invZ;
        const by = cy + p.v * spanY * invZ;
        const depthNorm = (Z_FAR - p.z) / Z_SPAN;

        let targetOx = 0;
        let targetOy = 0;
        let pushing = false;

        if (
          hasPointerInfluence &&
          bx > -interactRadius &&
          bx < width + interactRadius &&
          by > -interactRadius &&
          by < height + interactRadius
        ) {
          const dx = bx - pointer.x;
          const dy = by - pointer.y;
          const distSq = dx * dx + dy * dy;
          if (distSq < interactRadius * interactRadius) {
            const dist = Math.sqrt(distSq);
            const q = 1 - dist / interactRadius;
            const falloff = q * q * (3 - 2 * q);
            const depthWeight = 0.65 + 0.55 * depthNorm;

            let rx;
            let ry;
            if (dist > 0.001) {
              rx = dx / dist;
              ry = dy / dist;
            } else {
              const fallbackAngle = Math.atan2(by - cy, bx - cx);
              rx = Math.cos(fallbackAngle);
              ry = Math.sin(fallbackAngle);
            }

            const pushMag = falloff * maxPush * depthWeight * pointer.strength;
            targetOx = rx * pushMag;
            targetOy = ry * pushMag;

            if (speedNorm > 0.01) {
              // Subtle fluid wake deflection when sweeping the pointer across the field.
              const cross = rx * sweepDirY - ry * sweepDirX;
              const tangX = -ry * (cross >= 0 ? 1 : -1);
              const tangY = rx * (cross >= 0 ? 1 : -1);
              const wakeMag = falloff * (1 - q * 0.35) * 18 * speedNorm * depthWeight * pointer.strength;
              targetOx += (sweepDirX * 0.45 + tangX * 0.55) * wakeMag;
              targetOy += (sweepDirY * 0.45 + tangY * 0.55) * wakeMag;
            }
            pushing = true;
          }
        }

        const hasOffset =
          pushing ||
          Math.abs(p.ox) > 0.02 ||
          Math.abs(p.oy) > 0.02 ||
          Math.abs(p.ovx) > 0.02 ||
          Math.abs(p.ovy) > 0.02;

        if (hasOffset) {
          // Slightly overdamped spring: smooth push-away and velvet recovery with zero bounce.
          const omega = pushing ? 6.4 : 4.2;
          const damping = 2 * 1.06 * omega;
          const stiffness = omega * omega;
          for (let s = 0; s < substeps; s += 1) {
            const ax = stiffness * (targetOx - p.ox) - damping * p.ovx;
            const ay = stiffness * (targetOy - p.oy) - damping * p.ovy;
            p.ovx += ax * subDt;
            p.ovy += ay * subDt;
            p.ox += p.ovx * subDt;
            p.oy += p.ovy * subDt;
          }
        } else {
          p.ox = 0;
          p.oy = 0;
          p.ovx = 0;
          p.ovy = 0;
        }
      }
    }

    function renderFrame(dtForAngle) {
      if (cssWidth < 2 || cssHeight < 2) {
        return;
      }

      const width = cssWidth;
      const height = cssHeight;
      const halfW = width * 0.5;
      const halfH = height * 0.5;
      const cx = halfW;
      const cy = height * 0.48;
      const spanX = halfW * Z_FAR * BOX_OVERDRAW;
      const spanY = halfH * Z_FAR * BOX_OVERDRAW;
      const margin = 16;

      ctx.setTransform(scaleX, 0, 0, scaleY, 0, 0);
      ctx.clearRect(0, 0, width, height);
      ctx.lineCap = 'round';

      const angleFollow = dtForAngle > 0 ? 1 - Math.exp(-10 * dtForAngle) : 1;
      // The fine strokes radiate around the pointer. Their strongest band sits
      // outside the open core and fades into pinpoints on the far side of the hero.
      const focusX = lerp(cx, pointer.x, pointer.strength);
      const focusY = lerp(cy, pointer.y, pointer.strength);
      const bandRadius = clamp(Math.min(width, height) * 0.48, 125, 405);

      for (let i = 0; i < activeCount; i += 1) {
        const p = pool[i];
        const invZ = 1 / p.z;
        const rawBx = cx + p.u * spanX * invZ;
        const rawBy = cy + p.v * spanY * invZ;

        // Fast cull before computing sway, color, and orientation.
        if (
          rawBx + p.ox < -margin - 14 ||
          rawBx + p.ox > width + margin + 14 ||
          rawBy + p.oy < -margin - 14 ||
          rawBy + p.oy > height + margin + 14
        ) {
          continue;
        }

        const depthNorm = (Z_FAR - p.z) / Z_SPAN;
        const zFade =
          smoothstep(Z_FAR, Z_FAR - 0.36, p.z) * smoothstep(Z_NEAR, Z_NEAR + 0.26, p.z);
        if (zFade < 0.01) {
          continue;
        }

        // Subtle ambient sway gives organic weightlessness on top of outward radial motion.
        const ex0 = (rawBx - cx) / halfW;
        const ey0 = (rawBy - cy) / halfH;
        const radialNorm0 = Math.hypot(ex0, ey0);
        const swayAmp = (3.5 + 7.5 * depthNorm) * smoothstep(0.10, 0.46, radialNorm0);
        const swayPhase = simTime * 0.22 + p.phase;
        const swayX = Math.sin(swayPhase + rawBy * 0.0036) * swayAmp;
        const swayY = Math.cos(swayPhase * 0.87 + rawBx * 0.0034) * swayAmp;

        const x = rawBx + swayX + p.ox;
        const y = rawBy + swayY + p.oy;

        if (x < -margin || x > width + margin || y < -margin || y > height + margin) {
          continue;
        }

        // Breathable airy center void with soft organic contour.
        const ex = (x - cx) / halfW;
        const ey = (y - cy) / halfH;
        const polarAngle = Math.atan2(ey, ex);
        const voidMod =
          1 +
          0.09 * Math.sin(polarAngle * 2 + simTime * 0.14) +
          0.06 * Math.cos(polarAngle * 3 - simTime * 0.11);
        const centerDist = Math.hypot(ex * 0.92, ey * 1.06) * voidMod;
        const focusDist = Math.hypot(x - focusX, y - focusY) / bandRadius;
        const band = smoothstep(0.18, 0.75, focusDist) * (1 - smoothstep(1.15, 1.82, focusDist));
        const centerFade = lerp(smoothstep(0.14, 0.48, centerDist), 0.12 + band * 0.88, pointer.strength);
        if (centerFade < 0.01) {
          continue;
        }

        const depthAlpha = 0.50 + 0.50 * depthNorm;
        const alpha = Math.min(1, zFade * centerFade * depthAlpha * p.alphaTier * (1.18 + band * pointer.strength * 0.72));
        if (alpha < 0.025) {
          continue;
        }

        // Instantaneous flow vector (outward radial velocity + subtle sway + pointer deflection).
        const radSpeed = Z_SPEED * p.speedScale * invZ;
        const baseVx = (rawBx - focusX) * radSpeed + Math.cos(swayPhase + rawBy * 0.0036) * swayAmp * 0.22;
        const baseVy = (rawBy - focusY) * radSpeed - Math.sin(swayPhase * 0.87 + rawBx * 0.0034) * swayAmp * 0.19;

        const offsetMag = Math.hypot(p.ox, p.oy);
        const deflectVx = baseVx + p.ovx * 0.55 + p.ox * 0.42;
        const deflectVy = baseVy + p.ovy * 0.55 + p.oy * 0.42;
        const targetAngle = Math.atan2(deflectVy, deflectVx) + p.angleJitter;

        if (!p.hasAngle || dtForAngle === 0) {
          p.renderAngle = targetAngle;
          p.hasAngle = true;
        } else {
          p.renderAngle += shortestAngleDelta(p.renderAngle, targetAngle) * angleFollow;
        }

        // Refined stroke proportions: micro-dots (~1.2px) through short 2-5px rounded dashes.
        const innerSizeScale = lerp(0.48 + 0.52 * smoothstep(0.16, 0.54, centerDist), 0.13 + 1.37 * band, pointer.strength);
        const lineWidth = lerp(1.05, 2.20, depthNorm * 0.68 + p.sizeBias * 0.32) * (0.82 + 0.18 * innerSizeScale);

        let segLen;
        if (p.isMicroDot) {
          segLen = lerp(0.06, 0.65, depthNorm * 0.6 + p.sizeBias * 0.4) * innerSizeScale;
        } else {
          segLen = lerp(0.85, 3.35, depthNorm * 0.65 + p.sizeBias * 0.35) * innerSizeScale;
        }
        if (offsetMag > 0.5) {
          segLen += Math.min(offsetMag * 0.018, 0.95);
        }

        sampleFieldColor(clamp(ex, -1.1, 1.1), clamp(ey, -1.1, 1.1), simTime, p, rgbScratch);

        const halfLen = segLen * 0.5;
        const cosA = Math.cos(p.renderAngle);
        const sinA = Math.sin(p.renderAngle);

        ctx.globalAlpha = alpha;
        ctx.lineWidth = lineWidth * lerp(1, 0.36 + 0.85 * band, pointer.strength);
        ctx.strokeStyle = `rgb(${rgbScratch[0]}, ${rgbScratch[1]}, ${rgbScratch[2]})`;
        ctx.beginPath();
        ctx.moveTo(x - cosA * halfLen, y - sinA * halfLen);
        ctx.lineTo(x + cosA * halfLen, y + sinA * halfLen);
        ctx.stroke();
      }

      ctx.globalAlpha = 1;
    }

    function stopLoop() {
      if (rafId) {
        cancelAnimationFrame(rafId);
        rafId = 0;
      }
      lastTimestamp = 0;
    }

    function frame(timestamp) {
      rafId = 0;
      if (!shouldAnimate()) {
        return;
      }

      const dt = lastTimestamp ? clamp((timestamp - lastTimestamp) * 0.001, 0, MAX_DT) : 0;
      lastTimestamp = timestamp;

      if (dt > 0) {
        stepSimulation(dt);
      }
      renderFrame(dt);

      if (shouldAnimate()) {
        rafId = requestAnimationFrame(frame);
      }
    }

    function syncPlayback() {
      if (shouldAnimate()) {
        if (!rafId) {
          lastTimestamp = 0;
          rafId = requestAnimationFrame(frame);
        }
        return;
      }

      stopLoop();

      if (isStaticMode()) {
        resetPointerOffsets();
        if (cssWidth >= 2 && cssHeight >= 2 && !isHidden) {
          renderFrame(0);
        }
      }
    }

    function handlePointerMove(event) {
      if (event.pointerType === 'touch' || isStaticMode()) {
        return;
      }
      const rect = canvas.getBoundingClientRect();
      if (rect.width < 2 || rect.height < 2) {
        return;
      }
      const x = event.clientX - rect.left;
      const y = event.clientY - rect.top;

      if (!pointer.hasPosition) {
        pointer.x = x;
        pointer.y = y;
        pointer.hasPosition = true;
      }
      pointer.targetX = x;
      pointer.targetY = y;
      pointer.active = true;
    }

    function handlePointerLeave() {
      pointer.active = false;
    }

    function handleResize() {
      const changed = updateSize();
      if (changed) {
        if (isStaticMode()) {
          resetPointerOffsets();
          renderFrame(0);
        } else if (shouldAnimate()) {
          renderFrame(0);
        }
      }
      syncPlayback();
    }

    function handleVisibilityChange() {
      isHidden = Boolean(document.hidden);
      if (isHidden) {
        pointer.active = false;
      }
      syncPlayback();
    }

    function handlePreferenceChange() {
      syncPlayback();
    }

    // Re-arm DPR listener whenever moving windows between 1x and Retina displays.
    let dprQuery = null;
    function watchDpr() {
      if (typeof window.matchMedia !== 'function') {
        return;
      }
      if (dprQuery) {
        removeMediaListener(dprQuery, onDprChange);
      }
      const currentDpr = window.devicePixelRatio || 1;
      dprQuery = window.matchMedia(`(resolution: ${currentDpr}dppx)`);
      addMediaListener(dprQuery, onDprChange);
    }

    function onDprChange() {
      watchDpr();
      handleResize();
    }

    pointerSurface.addEventListener('pointerenter', handlePointerMove, { passive: true });
    pointerSurface.addEventListener('pointermove', handlePointerMove, { passive: true });
    pointerSurface.addEventListener('pointerleave', handlePointerLeave, { passive: true });
    pointerSurface.addEventListener('pointercancel', handlePointerLeave, { passive: true });

    window.addEventListener('blur', handlePointerLeave, { passive: true });
    window.addEventListener('resize', handleResize, { passive: true });
    document.addEventListener('visibilitychange', handleVisibilityChange);

    addMediaListener(reducedMotionQuery, handlePreferenceChange);
    addMediaListener(coarsePointerQuery, handlePreferenceChange);
    watchDpr();

    if (typeof ResizeObserver === 'function') {
      const resizeObserver = new ResizeObserver(handleResize);
      resizeObserver.observe(canvas);
    }

    updateSize();
    // Always paint an immediate initial frame so first paint is never blank.
    if (cssWidth >= 2 && cssHeight >= 2) {
      renderFrame(0);
    }
    syncPlayback();
  }

  function initAll() {
    const canvases = document.querySelectorAll(SELECTOR);
    for (let i = 0; i < canvases.length; i += 1) {
      mountHeroField(canvases[i]);
    }
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', initAll, { once: true });
  } else {
    initAll();
  }
})();
