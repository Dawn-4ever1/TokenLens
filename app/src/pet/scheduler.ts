import type { PetTapClip } from "./catalog";
import type { PetActivity, PetLivePose, PetState } from "../lib/types";
import { activityPose, type ActivityPose, ATLAS_ROW, rowFrameCount, stateToRow, type AtlasSpec } from "./atlas";
import { TAP_REACTION_COUNT } from "./interactions";

export interface SchedulerFrame {
  row: number;
  col: number;
  pose?: ActivityPose;
  blinking: boolean;
  sparkle: boolean;
}

export interface SchedulerClock {
  now: () => number;
  setTimeout: (fn: () => void, ms: number) => number;
  clearTimeout: (id: number) => void;
  random: () => number;
}

const DEFAULT_CLOCK: SchedulerClock = {
  now: () => Date.now(),
  setTimeout: (fn, ms) => globalThis.setTimeout(fn, ms) as unknown as number,
  clearTimeout: (id) => globalThis.clearTimeout(id as unknown as ReturnType<typeof setTimeout>),
  random: () => Math.random(),
};

export interface SchedulerOptions {
  clock?: SchedulerClock;
  onFrame: (frame: SchedulerFrame) => void;
  blinkMinMs?: number;
  blinkMaxMs?: number;
  blinkDurationMs?: number;
  waitingWaveMs?: number;
}

type OverrideKind = "wave" | "tap" | "drag-left" | "drag-right" | "look";

export interface PetScheduler {
  isAnimating(): boolean;
  pendingTimers(): number;
  currentFrame(): SchedulerFrame;
  setEnvironment(env: { hidden?: boolean; reducedMotion?: boolean }): void;
  setState(state: PetState, spec: AtlasSpec, options?: { activity?: PetActivity | null; livePose?: PetLivePose | null; restartActivity?: boolean; sparkle?: boolean; retriggerBurst?: boolean }): void;
  /** Returns false when a higher-priority motion is playing. */
  triggerTapReaction(index: number, options?: { force?: boolean }): boolean;
  setNoticeWave(remainingMs: number): void;
  setDragging(direction: "left" | "right" | null): void;
  setLookFrame(frame: { row: number; col: number } | null): void;
  redraw(): void;
  dispose(): void;
}

/**
 * Power-saving sprite animation scheduler (Plan §5):
 * - No permanent requestAnimationFrame loops.
 * - idle / sleeping / paused draw a single frame then stop (0 fps).
 * - idle blinks once every 8-14 s for 0.5 s then stops again.
 * - State bursts and tap reactions play briefly then settle to 0 fps.
 * - Hidden page or prefers-reduced-motion clears all timers immediately and draws a single static frame.
 */
export function createPetScheduler(options: SchedulerOptions): PetScheduler {
  const clock = options.clock ?? DEFAULT_CLOCK;
  const onFrame = options.onFrame;
  const blinkMinMs = options.blinkMinMs ?? 8_000;
  const blinkMaxMs = options.blinkMaxMs ?? 14_000;
  const blinkDurationMs = options.blinkDurationMs ?? 500;
  const waitingWaveMs = options.waitingWaveMs ?? 12_000;

  let spec: AtlasSpec = { version: 2, columns: 8, rows: 12, cellWidth: 192, cellHeight: 208, hasSleepRow: true };
  let state: PetState = "idle";
  let livePose: PetLivePose | null = null;
  let waitingEnteredAt: number | null = null;
  let sparkle = false;
  let activity: PetActivity | null = null;
  let activityStart = 0;
  let variant = 0;
  let pose: ActivityPose | undefined;
  let hidden = false;
  let reducedMotion = false;
  let disposed = false;

  let override: {
    kind: OverrideKind;
    row: number;
    col: number;
    stepMs: number;
    endsAt: number | null;
    nextRow?: number;
    clip?: { data: PetTapClip; startedAt: number };
  } | null = null;
  let frameTimer: number | null = null;
  let blinkTimer: number | null = null;
  let blinkEndTimer: number | null = null;
  let burstEndAt: number | null = null;
  let activeRow = 0;
  let activeCol = 0;
  let frameIntervalMs = 0;

  const clearAll = (): void => {
    if (frameTimer !== null) {
      clock.clearTimeout(frameTimer);
      frameTimer = null;
    }
    if (blinkTimer !== null) {
      clock.clearTimeout(blinkTimer);
      blinkTimer = null;
    }
    if (blinkEndTimer !== null) {
      clock.clearTimeout(blinkEndTimer);
      blinkEndTimer = null;
    }
    burstEndAt = null;
    frameIntervalMs = 0;
  };

  const emit = (blinking: boolean): void => {
    onFrame({ pose, row: activeRow, col: activeCol, blinking, sparkle });
  };

  const showActivity = (animate: boolean): void => {
    if (!activity) return;
    pose = activityPose(activity, spec, Math.max(0, clock.now() - activityStart), variant, animate);
    activeRow = pose.row;
    activeCol = pose.col;
    emit(false);
    if (pose.nextMs !== undefined) {
      const delay = pose.nextMs;
      const tick = () => {
        blinkTimer = frameTimer = null;
        showActivity(true);
      };
      // Long rests are pending deadlines, never reported as active animation.
      if (delay >= 10_000) blinkTimer = clock.setTimeout(tick, delay);
      else frameTimer = clock.setTimeout(tick, delay);
    }
  };

  const emitSettled = (): void => {
    if (activity && !override) { showActivity(false); return; }
    pose = undefined;
    const mapped = stateToRow(state, spec, livePose);
    if (override?.kind === "look") {
      activeRow = override.row;
      activeCol = override.col;
    } else {
      activeRow = mapped.row;
      activeCol = mapped.settledFrame;
    }
    emit(false);
  };

  const scheduleWaitingWave = (): void => {
    if (disposed || hidden || reducedMotion || livePose !== "waiting" || override || frameTimer !== null) return;
    const now = clock.now();
    const anchor = waitingEnteredAt ?? now;
    const elapsed = Math.max(0, now - anchor);
    const intoCycle = elapsed % waitingWaveMs;
    const delay = intoCycle === 0 ? waitingWaveMs : waitingWaveMs - intoCycle;
    blinkTimer = clock.setTimeout(() => {
      blinkTimer = null;
      if (disposed || hidden || reducedMotion || livePose !== "waiting" || override || frameTimer !== null) return;
      const waveRow = spec.rows > ATLAS_ROW.waving && rowFrameCount(spec, ATLAS_ROW.waving) > 1
        ? ATLAS_ROW.waving
        : ATLAS_ROW.waiting;
      activeRow = waveRow;
      activeCol = 0;
      frameIntervalMs = 111;
      burstEndAt = clock.now() + 1_200;
      emit(false);
      stepFrame();
    }, delay);
  };

  const scheduleBlink = (): void => {
    if (disposed || hidden || reducedMotion) return;
    if (livePose === "waiting") {
      scheduleWaitingWave();
      return;
    }
    const mapped = stateToRow(state, spec, livePose);
    const count = rowFrameCount(spec, mapped.row);
    if (!mapped.allowIdleBlink || count < 2) return;
    const delay = Math.round(blinkMinMs + clock.random() * Math.max(0, blinkMaxMs - blinkMinMs));
    blinkTimer = clock.setTimeout(() => {
      blinkTimer = null;
      if (disposed || hidden || reducedMotion || override || frameTimer !== null) return;
      activeRow = mapped.row;
      activeCol = spec.frameCounts ? Math.floor(count / 2) : Math.min(2, count - 1);
      emit(true);
      blinkEndTimer = clock.setTimeout(() => {
        blinkEndTimer = null;
        if (disposed || hidden || reducedMotion || override || frameTimer !== null) return;
        activeRow = mapped.row;
        activeCol = mapped.settledFrame;
        emit(false);
        scheduleBlink();
      }, blinkDurationMs);
    }, delay);
  };

  const stepFrame = (): void => {
    if (disposed || hidden || reducedMotion || frameIntervalMs <= 0) return;
    // An interrupted completion may have less than one frame left before shownAt + 3s.
    const delay = override?.kind === "wave" && burstEndAt !== null
      ? Math.min(frameIntervalMs, Math.max(0, burstEndAt - clock.now()))
      : frameIntervalMs;
    frameTimer = clock.setTimeout(() => {
      frameTimer = null;
      if (disposed || hidden || reducedMotion) return;
      if (burstEndAt !== null && clock.now() >= burstEndAt) {
        const wasOverride = override !== null;
        override = null;
        sparkle = false;
        if (wasOverride) {
          startState(false);
        } else {
          const mapped = stateToRow(state, spec, livePose);
          activeRow = mapped.row;
          activeCol = mapped.settledFrame;
          frameIntervalMs = 0;
          burstEndAt = null;
          emit(false);
          if (livePose === "waiting") scheduleWaitingWave();
          else if (mapped.allowIdleBlink) scheduleBlink();
        }
        return;
      }
      if (override?.clip) {
        const { data, startedAt } = override.clip;
        const frame = Math.min(data.frames - 1, Math.floor((clock.now() - startedAt) / frameIntervalMs));
        activeRow = data.row + Math.floor(frame / spec.columns);
        activeCol = frame % spec.columns;
      } else if (override?.nextRow !== undefined) {
        activeRow = override.nextRow;
      } else {
        activeCol = (activeCol + 1) % rowFrameCount(spec, activeRow);
      }
      emit(false);
      stepFrame();
    }, delay);
  };

  const startState = (allowBurst: boolean): void => {
    if (disposed) return;
    clearAll();
    const mapped = stateToRow(state, spec, livePose);
    if (hidden || reducedMotion) {
      sparkle = false;
      emitSettled();
      return;
    }
    if (override?.kind === "look") {
      activeRow = override.row;
      activeCol = override.col;
      emit(false);
      return;
    }
    if (activity) {
      sparkle = false;
      showActivity(true);
      return;
    }
    pose = undefined;
    if (allowBurst && mapped.animated && mapped.fps > 0 && mapped.burstMs && mapped.burstMs > 0) {
      activeRow = mapped.row;
      activeCol = 0;
      frameIntervalMs = Math.max(50, Math.round(1000 / mapped.fps));
      burstEndAt = clock.now() + mapped.burstMs;
      emit(false);
      stepFrame();
      return;
    }
    activeRow = mapped.row;
    activeCol = mapped.settledFrame;
    sparkle = false;
    emit(false);
    if (livePose === "waiting") scheduleWaitingWave();
    else if (mapped.allowIdleBlink) scheduleBlink();
  };

  const startOverride = (): void => {
    if (!override) return;
    pose = undefined;
    clearAll();
    activeRow = override.row;
    activeCol = override.col;
    frameIntervalMs = override.stepMs;
    burstEndAt = override.endsAt;
    emit(false);
    stepFrame();
  };

  return {
    isAnimating: () => frameTimer !== null,
    pendingTimers: () => (frameTimer !== null ? 1 : 0) + (blinkTimer !== null ? 1 : 0) + (blinkEndTimer !== null ? 1 : 0),
    currentFrame: () => ({ pose, row: activeRow, col: activeCol, blinking: blinkEndTimer !== null, sparkle }),
    setEnvironment(env) {
      const nextHidden = env.hidden ?? hidden;
      const nextReduced = env.reducedMotion ?? reducedMotion;
      if (nextHidden === hidden && nextReduced === reducedMotion) return;
      hidden = nextHidden;
      reducedMotion = nextReduced;
      if (hidden || reducedMotion) {
        clearAll();
        sparkle = false;
        override = override?.kind === "look" ? override : null;
        emitSettled();
      } else {
        startState(false);
      }
    },
    setState(nextState, nextSpec, opts) {
      const nextLivePose = opts?.livePose ?? null;
      const changed = nextState !== state || nextLivePose !== livePose;
      const nextActivity = !nextLivePose && ["working", "thinking", "idle", "sleeping"].includes(nextState) && !opts?.sparkle ? opts?.activity ?? null : null;
      const sameActivity = nextActivity && nextActivity === activity && nextSpec === spec && !opts?.restartActivity;
      if (nextActivity && !sameActivity) {
        variant = Math.floor(clock.random() * 1_000_000);
        activityStart = clock.now();
        const initial = opts?.restartActivity && activityPose(nextActivity, nextSpec, 0, variant, true);
        if (initial && (initial.nextMs ?? 0) >= 10000) activityStart -= initial.nextMs!;
      }
      activity = nextActivity;
      state = nextState;
      if (nextLivePose === "waiting" && livePose !== "waiting") {
        waitingEnteredAt = clock.now();
      } else if (nextLivePose !== "waiting") {
        waitingEnteredAt = null;
      }
      livePose = nextLivePose;
      if (override?.kind === "tap" && (spec.tapClips !== nextSpec.tapClips || spec.frameCounts !== nextSpec.frameCounts)) override = null;
      spec = nextSpec;
      sparkle = Boolean(opts?.sparkle);
      if (override) {
        const isDrag = override.kind === "drag-left" || override.kind === "drag-right";
        if (nextLivePose !== null) {
          if (isDrag) return;
          override = null;
        } else if (override.kind === "wave") return;
        else if (nextState === "celebrating" || opts?.sparkle || (activity && override.kind === "look")) override = null;
        else if (override.kind !== "look") return;
      }
      if (sameActivity && !override) { emit(false); return; }
      // Preserve an active 12s waiting-wave cycle across heartbeat snapshots for the same waiting pose.
      if (nextLivePose === "waiting" && !changed && !override && !opts?.retriggerBurst) {
        emit(false);
        return;
      }
      startState(changed || Boolean(opts?.retriggerBurst) || Boolean(opts?.sparkle));
    },
    setNoticeWave(remainingMs) {
      if (remainingMs <= 0) {
        if (override?.kind === "wave") {
          override = null;
          startState(false);
        }
        return;
      }
      if (disposed || hidden || reducedMotion || livePose !== null || override?.kind.startsWith("drag-")) return;
      const row = spec.rows > ATLAS_ROW.waving && rowFrameCount(spec, ATLAS_ROW.waving) > 1
        ? ATLAS_ROW.waving : stateToRow("celebrating", spec).row;
      override = { kind: "wave", row, col: 0, stepMs: 111, endsAt: clock.now() + remainingMs };
      startOverride();
    },
    triggerTapReaction(index, tapOpts) {
      if (!tapOpts?.force && (livePose !== null || override?.kind === "wave")) return false;
      if (disposed || hidden || override?.kind === "drag-left" || override?.kind === "drag-right") return false;
      if (!tapOpts?.force && !override && state === "celebrating" && burstEndAt !== null) return false;
      if (reducedMotion) return true;
      const now = clock.now();
      const clips = spec.tapClips;
      if (clips?.length) {
        const data = clips[index % clips.length]!;
        const stepMs = Math.round(1000 / data.fps);
        override = { kind: "tap", row: data.row, col: 0, stepMs, endsAt: now + stepMs * data.frames, clip: { data, startedAt: now } };
        startOverride();
        return true;
      }
      const slot = index % TAP_REACTION_COUNT;
      if (slot === 2 && spec.version === 2 && spec.rows > ATLAS_ROW.lookB &&
          rowFrameCount(spec, ATLAS_ROW.lookA) > 4 && rowFrameCount(spec, ATLAS_ROW.lookB) > 4) {
        // Gaze starts at up and proceeds clockwise in the bundled v2 atlas.
        // Column 4 of the second/first row looks left/right, respectively.
        override = { kind: "tap", row: ATLAS_ROW.lookB, nextRow: ATLAS_ROW.lookA, col: 4, stepMs: 300, endsAt: now + 600 };
      } else {
        const row = slot === 0 ? ATLAS_ROW.waving : slot === 1 ? ATLAS_ROW.jumping : ATLAS_ROW.review;
        const stepMs = slot === 0 ? 111 : slot === 1 ? 100 : 125;
        override = { kind: "tap", row, col: 0, stepMs, endsAt: now + stepMs * rowFrameCount(spec, row) };
      }
      startOverride();
      return true;
    },
    setDragging(direction) {
      if (disposed) return;
      if (!direction) {
        if (override?.kind === "drag-left" || override?.kind === "drag-right") {
          override = null;
          startState(false);
        }
        return;
      }
      const kind: OverrideKind = direction === "left" ? "drag-left" : "drag-right";
      const row = direction === "left" ? ATLAS_ROW.runningLeft : ATLAS_ROW.runningRight;
      if (override?.kind === kind) return;
      if (hidden || reducedMotion) {
        override = { kind, row, col: 0, stepMs: 0, endsAt: null };
        clearAll();
        pose = undefined;
        activeRow = row;
        activeCol = 0;
        emit(false);
        return;
      }
      override = { kind, row, col: 0, stepMs: 100, endsAt: null };
      startOverride();
    },
    setLookFrame(frame) {
      if (disposed) return;
      if (!frame) {
        if (override?.kind === "look") {
          override = null;
          startState(false);
        }
        return;
      }
      if (livePose !== null || activity || (override && override.kind !== "look") || frameTimer !== null) return;
      clearAll();
      override = { kind: "look", row: frame.row, col: frame.col, stepMs: 0, endsAt: null };
      activeRow = frame.row;
      activeCol = frame.col;
      emit(false);
    },
    redraw() {
      if (!disposed) emit(blinkEndTimer !== null);
    },
    dispose() {
      disposed = true;
      clearAll();
    },
  };
}
