import { describe, expect, it } from "vitest";
import type { PetSnapshot, PetState } from "../lib/types";
import {
  ATLAS_ROW,
  activityPose,
  detectAtlasSpec,
  frameRect,
  levelBodyScale,
  lookFrameForVector,
  stateToRow,
  type AtlasSpec,
} from "./atlas";
import {
  DEFAULT_FALLBACK_PET_ID,
  PET_CATALOG,
  buildPetCatalog,
  resolvePetCharacter,
} from "./catalog";
import {
  DRAG_THRESHOLD_PX,
  compactTokens,
  createPointerState,
  evaluatePointerMove,
  finishPointerGesture,
  hoverCardLines,
  tapSentence,
} from "./interactions";
import { createPetScheduler, type SchedulerClock, type SchedulerFrame } from "./scheduler";

function createFakeClock() {
  let time = 1_000;
  let nextId = 1;
  const tasks = new Map<number, { at: number; fn: () => void }>();

  const clock: SchedulerClock = {
    now: () => time,
    setTimeout: (fn, ms) => {
      const id = nextId++;
      tasks.set(id, { at: time + Math.max(0, ms), fn });
      return id;
    },
    clearTimeout: (id) => {
      tasks.delete(id);
    },
    random: () => 0.5, // deterministic midpoint -> 11_000 ms for 8_000..14_000 ms
  };

  const advance = (ms: number) => {
    const target = time + ms;
    while (true) {
      let earliestId: number | null = null;
      let earliestAt = Infinity;
      for (const [id, task] of tasks) {
        if (task.at <= target && task.at < earliestAt) {
          earliestAt = task.at;
          earliestId = id;
        }
      }
      if (earliestId === null) break;
      const task = tasks.get(earliestId)!;
      tasks.delete(earliestId);
      time = task.at;
      task.fn();
    }
    time = target;
  };

  return { clock, advance, pending: () => tasks.size };
}

describe("atlas frame math (Codex v1 & v2)", () => {
  it("computes v1 (8x9) and v2 (8x11 / 8x12) frame rects and clamps out-of-range indices", () => {
    const v1 = detectAtlasSpec(
      { spriteVersionNumber: 1, columns: 8, rows: 9, cellWidth: 192, cellHeight: 208, hasSleepRow: false },
      1536,
      1872,
    );
    expect(v1).toEqual({ version: 1, columns: 8, rows: 9, cellWidth: 192, cellHeight: 208, hasSleepRow: false });
    expect(frameRect(v1, 0, 0)).toEqual({ sx: 0, sy: 0, sw: 192, sh: 208 });
    expect(frameRect(v1, 8, 7)).toEqual({ sx: 1344, sy: 1664, sw: 192, sh: 208 });
    // Out-of-bounds row clamps safely; column wraps cleanly.
    expect(frameRect(v1, 99, 9)).toEqual({ sx: 192, sy: 1664, sw: 192, sh: 208 });
    expect(frameRect(v1, -2, -1)).toEqual({ sx: 1344, sy: 0, sw: 192, sh: 208 });

    const v2 = detectAtlasSpec(
      { spriteVersionNumber: 2, columns: 8, rows: 11, cellWidth: 192, cellHeight: 208, hasSleepRow: false },
      1536,
      2288,
    );
    expect(v2).toEqual({ version: 2, columns: 8, rows: 11, cellWidth: 192, cellHeight: 208, hasSleepRow: false });
    expect(frameRect(v2, 10, 5)).toEqual({ sx: 960, sy: 2080, sw: 192, sh: 208 });

    const v2Sleep = detectAtlasSpec(
      { spriteVersionNumber: 2, columns: 8, rows: 11, cellWidth: 192, cellHeight: 208, hasSleepRow: false },
      1536,
      2496,
    );
    expect(v2Sleep.rows).toBe(12);
    expect(v2Sleep.hasSleepRow).toBe(true);
    expect(frameRect(v2Sleep, 11, 3)).toEqual({ sx: 576, sy: 2288, sw: 192, sh: 208 });
  });

  it("maps 16 look angles across rows 9-10 for v2 and returns null for v1", () => {
    const v1: AtlasSpec = { version: 1, columns: 8, rows: 9, cellWidth: 192, cellHeight: 208, hasSleepRow: false };
    const v2: AtlasSpec = { version: 2, columns: 8, rows: 11, cellWidth: 192, cellHeight: 208, hasSleepRow: false };

    expect(lookFrameForVector(50, 0, v1)).toBeNull();
    expect(lookFrameForVector(0, 0, v2)).toBeNull();

    // Right (0 deg) -> row 9, col 0; Down (90 deg) -> row 9, col 4; Left (180 deg) -> row 10, col 0; Up (270 deg) -> row 10, col 4.
    expect(lookFrameForVector(0, -40, v2)).toEqual({ row: ATLAS_ROW.lookA, col: 0 });
    expect(lookFrameForVector(40, 0, v2)).toEqual({ row: ATLAS_ROW.lookA, col: 4 });
    expect(lookFrameForVector(0, 40, v2)).toEqual({ row: ATLAS_ROW.lookB, col: 0 });
    expect(lookFrameForVector(-40, 0, v2)).toEqual({ row: ATLAS_ROW.lookB, col: 4 });
  });

  it("scales body to 0.92x at Lv.1 and 1.0x from Lv.2 onward", () => {
    expect(levelBodyScale(1)).toBe(0.92);
    expect(levelBodyScale(2)).toBe(1);
    expect(levelBodyScale(5)).toBe(1);
  });
});

describe("state to row mapping", () => {
  const v2NoSleep: AtlasSpec = { version: 2, columns: 8, rows: 11, cellWidth: 192, cellHeight: 208, hasSleepRow: false };
  const v2Sleep: AtlasSpec = { version: 2, columns: 8, rows: 12, cellWidth: 192, cellHeight: 208, hasSleepRow: true };

  it("maps every PetSnapshot.state to the contract row", () => {
    const expected: Record<PetState, number> = {
      attention: ATLAS_ROW.waiting,
      exhausted: ATLAS_ROW.failed,
      paused: ATLAS_ROW.idle,
      celebrating: ATLAS_ROW.jumping,
      thinking: ATLAS_ROW.review,
      working: ATLAS_ROW.running,
      sleeping: ATLAS_ROW.idle,
      idle: ATLAS_ROW.idle,
    };
    for (const [state, row] of Object.entries(expected) as [PetState, number][]) {
      expect(stateToRow(state, v2NoSleep).row).toBe(row);
    }
    expect(stateToRow("sleeping", v2Sleep).row).toBe(ATLAS_ROW.sleeping);
    expect(stateToRow("idle", v2Sleep).allowIdleBlink).toBe(true);
    expect(stateToRow("paused", v2Sleep).animated).toBe(false);
    expect(stateToRow("sleeping", v2Sleep).animated).toBe(false);
    expect(stateToRow("celebrating", v2Sleep).burstMs).toBe(2200);
    // Live pose overrides take priority over base state.
    expect(stateToRow("idle", v2Sleep, "waiting")).toMatchObject({ row: ATLAS_ROW.waiting, animated: true, allowIdleBlink: false });
    expect(stateToRow("idle", v2Sleep, "error")).toMatchObject({ row: ATLAS_ROW.failed, animated: true, allowIdleBlink: false });
    expect(stateToRow("sleeping", v2Sleep, null).row).toBe(ATLAS_ROW.sleeping);
  });

  it("gives livePose priority over look/tap/wave overrides and schedules 12s waiting re-waves", () => {
    const fake = createFakeClock();
    const frames: SchedulerFrame[] = [];
    const scheduler = createPetScheduler({ clock: fake.clock, onFrame: (f) => frames.push(f) });

    // Gaze look override must be immediately cancelled when an error livePose arrives.
    scheduler.setState("idle", v2Sleep);
    scheduler.setLookFrame({ row: ATLAS_ROW.lookA, col: 3 });
    expect(scheduler.currentFrame()).toMatchObject({ row: ATLAS_ROW.lookA, col: 3 });
    scheduler.setState("attention", v2Sleep, { livePose: "error", retriggerBurst: true });
    expect(scheduler.currentFrame().row).toBe(ATLAS_ROW.failed);
    // Notice waves, taps, and gaze must not hijack active livePose.
    scheduler.setNoticeWave(3_000);
    expect(scheduler.currentFrame().row).toBe(ATLAS_ROW.failed);
    expect(scheduler.triggerTapReaction(0)).toBe(false);
    scheduler.setLookFrame({ row: ATLAS_ROW.lookA, col: 1 });
    expect(scheduler.currentFrame().row).toBe(ATLAS_ROW.failed);

    // Waiting livePose settles to 0 fps after initial burst, then waves on row 3 at 12.0s
    // even when ordinary heartbeat snapshots arrive at t=11s for the same waiting pose.
    scheduler.setState("attention", v2Sleep, { livePose: "waiting", retriggerBurst: true });
    expect(scheduler.currentFrame().row).toBe(ATLAS_ROW.waiting);
    fake.advance(2_500);
    expect(scheduler.isAnimating()).toBe(false);
    expect(scheduler.pendingTimers()).toBe(1); // single 12s wake timer
    const countSettled = frames.length;
    fake.advance(8_500); // t = 11_000ms
    scheduler.setState("attention", v2Sleep, { livePose: "waiting" });
    expect(scheduler.isAnimating()).toBe(false);
    fake.advance(999); // t = 11_999ms
    expect(frames.length).toBe(countSettled + 1); // single redraw from heartbeat, no burst
    fake.advance(1); // t = 12_000ms from entering waiting
    expect(scheduler.isAnimating()).toBe(true);
    expect(scheduler.currentFrame().row).toBe(ATLAS_ROW.waving);
    fake.advance(1_300);
    expect(scheduler.isAnimating()).toBe(false);
    expect(scheduler.currentFrame().row).toBe(ATLAS_ROW.waiting);
    // Explicit dashboard tryout with force=true still previews tap clips during waiting.
    expect(scheduler.triggerTapReaction(0, { force: true })).toBe(true);
    expect(scheduler.currentFrame().row).toBe(ATLAS_ROW.waving);

    // Hidden and reduced-motion cancel all waiting timers cleanly.
    scheduler.setEnvironment({ hidden: true });
    expect(scheduler.pendingTimers()).toBe(0);
    scheduler.setEnvironment({ hidden: false, reducedMotion: true });
    expect(scheduler.pendingTimers()).toBe(0);
    scheduler.dispose();
  });
});

describe("0 fps power-saving scheduler", () => {
  const spec: AtlasSpec = { version: 2, columns: 8, rows: 12, cellWidth: 192, cellHeight: 208, hasSleepRow: true };

  it("plays a multi-row tap once and discards it on character switch or reduced motion", () => {
    const fake = createFakeClock();
    const scheduler = createPetScheduler({ clock: fake.clock, onFrame() {} });
    const custom = { ...spec, rows: 15, tapClips: [{ label: "dance", row: 12, frames: 17, fps: 12 }] };
    scheduler.setState("idle", custom);
    expect(scheduler.triggerTapReaction(1)).toBe(true);
    fake.advance(83 * 8);
    expect(scheduler.currentFrame()).toMatchObject({ row: 13, col: 0 });
    fake.advance(83 * 8);
    expect(scheduler.currentFrame()).toMatchObject({ row: 14, col: 0 });
    fake.advance(83);
    expect(scheduler.isAnimating()).toBe(false);
    expect(scheduler.currentFrame()).toMatchObject({ row: 0, col: 0 });
    scheduler.triggerTapReaction(0);
    scheduler.setState("idle", spec);
    expect(scheduler.currentFrame()).toMatchObject({ row: 0, col: 0 });
    scheduler.setState("idle", custom);
    scheduler.setEnvironment({ reducedMotion: true });
    scheduler.triggerTapReaction(0);
    expect(scheduler.pendingTimers()).toBe(0);
    scheduler.dispose();
  });

  it("stops idle at 0 fps and blinks once every 8-14 s for 0.5 s", () => {
    const fake = createFakeClock();
    const frames: SchedulerFrame[] = [];
    const scheduler = createPetScheduler({ clock: fake.clock, onFrame: (f) => frames.push(f) });

    scheduler.setState("idle", spec);
    expect(frames.at(-1)).toEqual({ row: 0, col: 0, blinking: false, sparkle: false });
    expect(scheduler.isAnimating()).toBe(false);
    expect(scheduler.pendingTimers()).toBe(1); // single idle blink timer

    // Before blink fires (random=0.5 => 11_000 ms), no frames drawn.
    const countBefore = frames.length;
    fake.advance(10_999);
    expect(frames.length).toBe(countBefore);

    // At 11_000 ms, blink starts and lasts 500 ms.
    fake.advance(1);
    expect(frames.at(-1)?.blinking).toBe(true);
    expect(frames.at(-1)?.col).toBe(2);
    expect(scheduler.isAnimating()).toBe(false);

    fake.advance(500);
    expect(frames.at(-1)).toEqual({ row: 0, col: 0, blinking: false, sparkle: false });
    expect(scheduler.isAnimating()).toBe(false);
    scheduler.dispose();
    expect(fake.pending()).toBe(0);
  });

  it("stops sleeping and paused with zero pending timers", () => {
    const fake = createFakeClock();
    const frames: SchedulerFrame[] = [];
    const scheduler = createPetScheduler({ clock: fake.clock, onFrame: (f) => frames.push(f) });

    scheduler.setState("sleeping", spec);
    expect(frames.at(-1)?.row).toBe(ATLAS_ROW.sleeping);
    expect(scheduler.isAnimating()).toBe(false);
    expect(scheduler.pendingTimers()).toBe(0);

    scheduler.setState("paused", spec);
    expect(frames.at(-1)?.row).toBe(ATLAS_ROW.idle);
    expect(scheduler.isAnimating()).toBe(false);
    expect(scheduler.pendingTimers()).toBe(0);
    scheduler.dispose();
  });

  it("plays working burst at 8 fps then settles cleanly to 0 fps", () => {
    const fake = createFakeClock();
    const frames: SchedulerFrame[] = [];
    const scheduler = createPetScheduler({ clock: fake.clock, onFrame: (f) => frames.push(f) });

    scheduler.setState("working", spec, { retriggerBurst: true });
    expect(scheduler.isAnimating()).toBe(true);
    expect(frames.at(-1)?.row).toBe(ATLAS_ROW.running);

    fake.advance(1_000);
    expect(scheduler.isAnimating()).toBe(true);
    expect(frames.length).toBeGreaterThan(5);

    fake.advance(2_500);
    expect(scheduler.isAnimating()).toBe(false);
    expect(scheduler.pendingTimers()).toBe(0);
    expect(frames.at(-1)?.col).toBe(0);

    const settledCount = frames.length;
    fake.advance(30_000);
    expect(frames.length).toBe(settledCount);
    scheduler.dispose();
  });

  it("stops all timers immediately when hidden or reduced-motion is active", () => {
    const fake = createFakeClock();
    const frames: SchedulerFrame[] = [];
    const scheduler = createPetScheduler({ clock: fake.clock, onFrame: (f) => frames.push(f) });

    scheduler.setState("working", spec, { retriggerBurst: true });
    expect(scheduler.isAnimating()).toBe(true);

    scheduler.setEnvironment({ hidden: true });
    expect(scheduler.isAnimating()).toBe(false);
    expect(scheduler.pendingTimers()).toBe(0);

    scheduler.setEnvironment({ hidden: false, reducedMotion: true });
    scheduler.setState("celebrating", spec, { sparkle: true, retriggerBurst: true });
    expect(scheduler.isAnimating()).toBe(false);
    expect(scheduler.pendingTimers()).toBe(0);
    scheduler.dispose();
  });

  it("plays greeting, hop and left-right glance, then repeats and settles at 0 fps", () => {
    const fake = createFakeClock();
    const frames: SchedulerFrame[] = [];
    const scheduler = createPetScheduler({ clock: fake.clock, onFrame: (f) => frames.push(f) });

    scheduler.setState("idle", spec);
    for (const [index, row, col, duration] of [
      [0, ATLAS_ROW.waving, 0, 888],
      [1, ATLAS_ROW.jumping, 0, 800],
      [2, ATLAS_ROW.lookB, 4, 600],
      [3, ATLAS_ROW.waving, 0, 888],
    ] as const) {
      expect(scheduler.triggerTapReaction(index)).toBe(true);
      expect(scheduler.isAnimating()).toBe(true);
      expect(frames.at(-1)).toMatchObject({ row, col });
      if (index === 2) {
        fake.advance(300);
        expect(frames.at(-1)).toMatchObject({ row: ATLAS_ROW.lookA, col: 4 });
        fake.advance(duration - 300);
      } else {
        fake.advance(duration);
      }
      expect(scheduler.isAnimating()).toBe(false);
      expect(frames.at(-1)?.row).toBe(ATLAS_ROW.idle);
    }
    scheduler.setState("idle", { ...spec, version: 1, rows: 9, hasSleepRow: false });
    expect(scheduler.triggerTapReaction(2)).toBe(true);
    expect(frames.at(-1)?.row).toBe(ATLAS_ROW.review);
    fake.advance(1000);
    expect(scheduler.isAnimating()).toBe(false);
    scheduler.dispose();
  });

  it("ends imported waving at the last occupied frame and wraps other rows within occupied slots", () => {
    const fake = createFakeClock();
    const frames: SchedulerFrame[] = [];
    const scheduler = createPetScheduler({ clock: fake.clock, onFrame: (frame) => frames.push(frame) });
    const custom = {
      ...spec,
      rows: 11,
      hasSleepRow: false,
      frameCounts: [7, 2, 8, 4, 5, 8, 6, 2, 6, 8, 8],
    };
    scheduler.setState("idle", custom);
    scheduler.triggerTapReaction(0);
    fake.advance(443);
    expect(frames.filter(({ row }) => row === ATLAS_ROW.waving).map(({ col }) => col)).toEqual([0, 1, 2, 3]);
    fake.advance(1);
    expect(scheduler.currentFrame()).toMatchObject({ row: ATLAS_ROW.idle, col: 0 });
    scheduler.setDragging("right");
    fake.advance(200);
    expect(scheduler.currentFrame()).toMatchObject({ row: ATLAS_ROW.runningRight, col: 0 });
    expect(frameRect(custom, ATLAS_ROW.idle, 6).sx).toBe(6 * custom.cellWidth);
    scheduler.dispose();
  });

  it("keeps drag and celebration ahead of taps and skips tap motion with reduced motion", () => {
    const fake = createFakeClock();
    const scheduler = createPetScheduler({ clock: fake.clock, onFrame: () => {} });
    scheduler.setState("idle", spec);
    expect(scheduler.triggerTapReaction(0)).toBe(true);
    scheduler.setDragging("left");
    expect(scheduler.triggerTapReaction(1)).toBe(false);
    expect(scheduler.currentFrame().row).toBe(ATLAS_ROW.runningLeft);
    scheduler.setDragging(null);
    expect(scheduler.triggerTapReaction(2)).toBe(true);
    scheduler.setState("celebrating", spec, { sparkle: true });
    expect(scheduler.triggerTapReaction(0)).toBe(false);
    expect(scheduler.currentFrame()).toMatchObject({ row: ATLAS_ROW.jumping, sparkle: true });
    scheduler.setEnvironment({ reducedMotion: true });
    scheduler.setState("idle", spec);
    expect(scheduler.triggerTapReaction(1)).toBe(true);
    expect(scheduler.currentFrame().row).toBe(ATLAS_ROW.idle);
    expect(scheduler.pendingTimers()).toBe(0);
    scheduler.dispose();
  });
});

describe("tap vs drag threshold and copy", () => {
  it("treats movement <= 4 px as a tap and > 4 px as a directional drag", () => {
    expect(DRAG_THRESHOLD_PX).toBe(4);

    const tap = createPointerState();
    tap.down = true;
    tap.startX = 50;
    tap.startY = 80;
    expect(evaluatePointerMove(tap, 53, 82)).toEqual({ startedDrag: false, direction: null }); // dist = 3.6
    expect(finishPointerGesture(tap)).toEqual({ wasTap: true, wasDrag: false });

    const dragLeft = createPointerState();
    dragLeft.down = true;
    dragLeft.startX = 50;
    dragLeft.startY = 80;
    expect(evaluatePointerMove(dragLeft, 45, 80)).toEqual({ startedDrag: true, direction: "left" }); // dist = 5
    expect(evaluatePointerMove(dragLeft, 40, 80)).toEqual({ startedDrag: false, direction: "left" });
    expect(finishPointerGesture(dragLeft)).toEqual({ wasTap: false, wasDrag: true });

    const dragRight = createPointerState();
    dragRight.down = true;
    dragRight.startX = 50;
    dragRight.startY = 80;
    expect(evaluatePointerMove(dragRight, 55, 81)).toEqual({ startedDrag: true, direction: "right" });
    expect(finishPointerGesture(dragRight)).toEqual({ wasTap: false, wasDrag: true });
  });

  it("rotates three tap sentences and formats the two-line hover card without calling totals billed", () => {
    const snap: PetSnapshot = {
      character: "clawd",
      size: "medium",
      clickThrough: false,
      bubbles: true,
      hoverCard: true,
      state: "idle",
      oneShot: null,
      badges: { quotaWarn: false, offline: false, paused: false },
      today: { totalTokens: 18_420_000, scope: "account" },
      quota: { tool: "claude", label: "5 小时", usedPercent: 64, resetsAt: null },
      growth: {
        xp: 3590,
        level: 3,
        stage: "默契 · 搭档",
        levelStartXp: 1600,
        nextLevelXp: 4800,
        activeDays: 14,
        currentStreak: 6,
        longestStreak: 9,
        todayXp: 325,
      },
      generatedAt: "2026-11-28T00:00:00Z",
    };

    const s0 = tapSentence(snap, 0);
    const s1 = tapSentence(snap, 1);
    const s2 = tapSentence(snap, 2);
    expect(s0).toContain(compactTokens(18_420_000));
    expect(s0).toContain("含缓存");
    expect(s0).not.toContain("计费");
    expect(s1).toContain("Lv.3");
    expect(s1).toContain("6 天");
    expect(s2).toContain("Claude");
    expect(s2).toContain("64%");

    const [line1, line2] = hoverCardLines(snap);
    expect(line1).toContain("18.4M");
    expect(line1).toContain("6 天");
    expect(line1).not.toContain("计费");
    expect(line2).toContain("Lv.3");
    expect(line2).toContain("64%");
  });
});

describe("character catalog and missing-id fallback", () => {
  it("loads bundled own/lensy and falls back to lensy when an id is unknown or official/ is removed", () => {
    expect(PET_CATALOG.some((c) => c.id === DEFAULT_FALLBACK_PET_ID && c.source === "own")).toBe(true);
    expect(resolvePetCharacter("does-not-exist", PET_CATALOG).id).toBe("lensy");
    expect(resolvePetCharacter(undefined, PET_CATALOG).id).toBe("lensy");

    const ownOnly = buildPetCatalog({
      ownMeta: {
        "../assets/pets/own/lensy/pet.json": { id: "lensy", name: "小镜", spriteVersionNumber: 2, placeholder: true },
      },
      ownSheets: {
        "../assets/pets/own/lensy/spritesheet.webp": "/assets/lensy.webp",
      },
      officialMeta: {},
      officialSheets: {},
    });
    expect(ownOnly.map((c) => c.id)).toEqual(["lensy"]);
    expect(resolvePetCharacter("clawd", ownOnly).id).toBe("lensy");
  });
});

describe("idle life art and energy", () => {
  const keys = ["sleep", "work", "focus", "sit", "lie", "eat", "drink", "stretch", "yawn"] as const;
  it("reads the three T89b manifests and tomorrow's 20-row counted atlas independently per entry", () => {
    for (const id of ["lensy","clawd","deepseek-whale"]) {
      const pet = PET_CATALOG.find(p => p.id === id);
      if (!pet) continue; // official art is removable
      expect(pet.crownSpritesheetUrl).toBeTruthy();
      const spec = detectAtlasSpec(pet);
      for (const a of keys) {
        expect(activityPose(a, spec, 0, 0, false)).toMatchObject({row: pet.activities![a]!.row, prop: undefined});
      }
    }
    const activities = Object.fromEntries(keys.map((key,i) => [key, {row:11+i, frames:6, loop:"breathe", fps:3}]));
    const build = (art: unknown) => buildPetCatalog({
      ownMeta: {"./fixture/pet.json": { id:"fixture", rows:20, spriteVersionNumber:2, tokenlens:{
        activities:art, sleepRow:11, frameCounts:Array(20).fill(6),
      }}}, ownSheets:{"./fixture/spritesheet.webp":"fixture.webp"}, officialMeta:{}, officialSheets:{},
    })[0]!;
    expect(Object.keys(build(activities).activities!)).toHaveLength(9);
    const bad = build({...activities, work:{...activities.work,frames:7}, sleep:null, sit:{...activities.sit,clip:"missing"}, lie:{...activities.lie, row:20}});
    expect(Object.keys(bad.activities!)).toHaveLength(5);
    expect(activityPose("work", detectAtlasSpec(bad), 0, 0, true).prop).toBe("work");
  });

  it("samples whole wrapped clips, holds once, and pauses between ≤6 fps bursts", () => {
    const pet = PET_CATALOG.find(p => p.id === "clawd");
    if (!pet) return;
    const spec = detectAtlasSpec(pet);
    // Clawd sits on the seated part of its meditation clip: rows 47–50, 28 frames.
    expect(activityPose("sit",spec,0,0,true)).toMatchObject({row:47,col:0,nextMs:10000});
    expect(activityPose("sit",spec,10000+22*167,0,true)).toMatchObject({row:50,col:3,nextMs:167});
    expect(activityPose("sit",spec,10000+23*167,0,true)).toMatchObject({row:47,col:0,nextMs:10000});
    expect(activityPose("stretch",spec,8000,0,true)).toMatchObject({col:5,nextMs:undefined});
    expect(activityPose("work",spec,8*167,0,true)).toMatchObject({col:0,nextMs:167});
    expect(activityPose("work",spec,16*167,0,true)).toMatchObject({col:0,nextMs:10000});
  });

  it("counts web timer wakes and draws over ten idle minutes, then zero suspended wakes", () => {
    const spec = detectAtlasSpec(resolvePetCharacter("lensy"));
    for (const activity of ["sit","work","sleep"] as const) {
      const {clock, advance, pending} = createFakeClock();
      const frames: SchedulerFrame[] = [];
      const scheduler = createPetScheduler({clock, onFrame:f=>frames.push(f)});
      scheduler.setState("idle",spec,{activity});
      advance(600_000);
      // No external redraws here: each timeout emits once plus one initial paint.
      console.info("T88 web 600s",activity,"callbacks",frames.length-1,"draws",frames.length);
      expect(frames.length).toBeLessThan(850);
      scheduler.setEnvironment({hidden:true});
      expect(pending()).toBe(0);
      scheduler.setEnvironment({hidden:false,reducedMotion:true});
      expect(pending()).toBe(0);
      const fixed = frames.length;
      advance(600_000);
      expect(frames).toHaveLength(fixed);
      scheduler.dispose();
    }
  });
  it("tap and notice suppress props, then resume the same activity timeline", () => {
    const spec = detectAtlasSpec({...resolvePetCharacter("lensy"),activities:undefined});
    const {clock,advance} = createFakeClock();
    const s = createPetScheduler({clock,onFrame:()=>{}});
    s.setState("idle",spec,{activity:"eat"});
    expect(s.currentFrame().pose?.prop).toBe("eat");
    expect(s.triggerTapReaction(0)).toBe(true);
    expect(s.currentFrame().pose).toBeUndefined();
    s.setNoticeWave(3000);
    expect(s.triggerTapReaction(0)).toBe(false);
    advance(3300);
    expect(s.currentFrame().pose?.prop).toBe("eat");
    s.setState("attention",spec,{activity:"eat"});
    expect(s.currentFrame().pose).toBeUndefined();
    s.dispose();
  });
});
