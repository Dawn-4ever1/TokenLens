import { initializeLanguage } from "../i18n/language";
import { subscribeLocale } from "../i18n/locale";
import { interactionsText } from "../i18n/zh-CN/interactions";
import { petWindowText } from "../i18n/zh-CN/petWindow";
import "./pet.css";
import { invoke } from "@tauri-apps/api/core";
import type { PetSnapshot } from "../lib/types";
import { detectAtlasSpec, loadPetLook, type HeadPainter, lookFrameForVector, petSpriteUrl, type ActivityPose, type AtlasSpec } from "./atlas";
import type { PetCharacter } from "./manifest";
import { menuCharacters, windowCharacter } from "./windowCatalog";
import {
  BUBBLE_DURATION_MS,
  HOVER_DELAY_MS,
  nextTapIndex,
  createPointerState,
  evaluatePointerMove,
  finishPointerGesture,
  hoverCardLines,
  oneShotSentence,
  tapSentence,
} from "./interactions";
import { drawPetFrame, prepareActivityProps, type CharacterBox } from "./overlays";
import { createPetScheduler } from "./scheduler";

interface PetDebugCalls {
  openDashboard: number;
  contextMenu: number;
  startDragging: number;
}

declare global {
  interface Window {
    __petCalls?: PetDebugCalls;
    __petApplySnapshot?: (snapshot: PetSnapshot) => void;
    __petSchedulerStats?: () => { animating: boolean; pendingTimers: number; row: number; col: number };
  }
}

const isTauri = (): boolean => typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;

function startTauriDragging(): void {
  if (isTauri()) void invoke<void>("pet_start_drag").catch(() => undefined);
}

const SIZE_DIMENSIONS = {
  small: { width: 102, height: 126 },
  medium: { width: 136, height: 168 },
  large: { width: 170, height: 210 },
} as const;

function boot(initialCharacter: PetCharacter): void {
  const root = document.getElementById("pet-root");
  const canvas = document.getElementById("pet-canvas") as HTMLCanvasElement | null;
  const bubbleEl = document.getElementById("pet-bubble");
  const hoverEl = document.getElementById("pet-hover-card");
  if (!root || !canvas || !bubbleEl || !hoverEl) return;

  canvas.setAttribute("aria-label", petWindowText().canvasLabel);
  const ctx = canvas.getContext("2d");
  if (!ctx) return;

  const calls: PetDebugCalls = { openDashboard: 0, contextMenu: 0, startDragging: 0 };
  if (!isTauri()) window.__petCalls = calls;

  let snapshot: PetSnapshot = {
    character: "clawd",
    size: "medium",
    clickThrough: false,
    bubbles: true,
    hoverCard: true,
    state: "idle",
    oneShot: null,
    badges: { quotaWarn: false, offline: false, paused: false },
    today: { totalTokens: null, scope: "local" },
    quota: null,
    growth: { xp: 0, level: 1, stage: petWindowText().stageOne, levelStartXp: 0, nextLevelXp: 400, activeDays: 0, currentStreak: 0, longestStreak: 0, todayXp: 0 },
    generatedAt: "",
  };
  let character = initialCharacter;
  let spec: AtlasSpec = detectAtlasSpec(character);
  let currentImage: HTMLImageElement | null = null;
  let requestedUrl: string | null = null;
  let requestingImport: symbol | null = null;
  let crowned = false;
  let head: HeadPainter;
  let requestedDecorated = false;
  let loadToken = 0;
  let lastBox: CharacterBox = { x: 20, y: 58, w: 96, h: 104 };
  let tapIndex = 0;
  let lastGeneratedAt = "";

  let visibleNotice: string | null = null;
  let bubbleTimer: number | null = null;
  let hoverTimer: number | null = null;
  let dragResetTimer: number | null = null;
  let hovering = false;

  const pointer = createPointerState();

  const render = (row: number, col: number, sparkle: boolean, pose?: ActivityPose): void => {
    const rect = canvas.getBoundingClientRect();
    const cssW = Math.max(64, Math.round(rect.width || SIZE_DIMENSIONS[snapshot.size].width));
    const cssH = Math.max(80, Math.round(rect.height || SIZE_DIMENSIONS[snapshot.size].height));
    const dpr = Math.min(window.devicePixelRatio || 1, 3);
    const targetW = Math.round(cssW * dpr);
    const targetH = Math.round(cssH * dpr);
    if (canvas.width !== targetW || canvas.height !== targetH) {
      canvas.width = targetW;
      canvas.height = targetH;
    }
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    lastBox = drawPetFrame({
      ctx,
      width: cssW,
      height: cssH,
      image: currentImage,
      character,
      spec,
      row,
      col,
      state: snapshot.state,
      level: snapshot.growth.level,
      head, growthDecorations: snapshot.growthDecorations, reducedMotion: reducedMotionQuery?.matches, pose, hasActivity: Boolean(snapshot.activity),
      badges: snapshot.badges,
      sparkle,
    });
    Object.assign(root.dataset, {
      state: snapshot.state,
      character: character.id,
      level: String(snapshot.growth.level),
      crowned: String(crowned),
      loaded: String(currentImage !== null),
      activity: snapshot.activity ?? "",
      prop: pose?.prop ?? "",
      row: String(row),
      col: String(col),
      quotaWarn: String(snapshot.badges.quotaWarn),
      offline: String(snapshot.badges.offline),
      paused: String(snapshot.badges.paused || snapshot.state === "paused"),
      sparkle: String(sparkle),
    });
  };

  const scheduler = createPetScheduler({
    onFrame: (frame) => render(frame.row, frame.col, frame.sparkle, frame.pose),
  });

  if (!isTauri()) {
    window.__petSchedulerStats = () => {
      const f = scheduler.currentFrame();
      return { animating: scheduler.isAnimating(), pendingTimers: scheduler.pendingTimers(), row: f.row, col: f.col };
    };
  }

  const reducedMotionQuery = typeof matchMedia === "function" ? matchMedia("(prefers-reduced-motion: reduce)") : null;
  const syncEnvironment = (): void => {
    scheduler.setEnvironment({
      hidden: document.hidden,
      reducedMotion: Boolean(reducedMotionQuery?.matches),
    });
  };
  document.addEventListener("visibilitychange", syncEnvironment);
  reducedMotionQuery?.addEventListener("change", syncEnvironment);

  const hideBubble = (): void => {
    if (bubbleTimer !== null) {
      clearTimeout(bubbleTimer);
      bubbleTimer = null;
    }
    bubbleEl.hidden = true;
    bubbleEl.textContent = "";
  };

  let readBubble: (() => string) | undefined;
  const showBubble = (text: string | (() => string), durationMs = BUBBLE_DURATION_MS, notice = false): void => {
    if (!notice && (!snapshot.bubbles || visibleNotice !== null)) return;
    hideHoverCard();
    if (bubbleTimer !== null) clearTimeout(bubbleTimer);
    readBubble = typeof text === "function" ? text : undefined;
    bubbleEl.textContent = typeof text === "function" ? text() : text;
    bubbleEl.hidden = false;
    bubbleTimer = window.setTimeout(() => {
      bubbleTimer = null;
      visibleNotice = null;
      bubbleEl.textContent = "";
      bubbleEl.hidden = true;
    }, durationMs);
  };

  const hideHoverCard = (): void => {
    if (hoverTimer !== null) {
      clearTimeout(hoverTimer);
      hoverTimer = null;
    }
    hoverEl.hidden = true;
  };

  const showHoverCard = (): void => {
    if (snapshot.hoverCard === false || pointer.dragging || !bubbleEl.hidden) return;
    const [line1, line2] = hoverCardLines(snapshot);
    hoverEl.textContent = "";
    const first = document.createElement("div");
    first.className = "pet-hover-line";
    first.textContent = line1;
    const second = document.createElement("div");
    second.className = "pet-hover-line";
    second.textContent = line2;
    hoverEl.append(first, second);
    hoverEl.hidden = false;
  };

  subscribeLocale(() => {
    canvas.setAttribute("aria-label", petWindowText().canvasLabel);
    if (!hoverEl.hidden) showHoverCard();
    if (!bubbleEl.hidden && readBubble) bubbleEl.textContent = readBubble();
  });

  /** Decode only the current look. Ignore any load that finished after a switch. */
  const loadCharacterImage = (nextChar: PetCharacter): void => {
    const level = snapshot.growthDecorations === false ? 1 : snapshot.growth.level;
    const decorated = level > 1;
    const url = petSpriteUrl(nextChar, level);
    if (requestedUrl === url && requestedDecorated === decorated) return;
    requestedDecorated = decorated;
    const token = ++loadToken;
    requestedUrl = url;
    currentImage = null;
    crowned = false;
    head = undefined;
    spec = detectAtlasSpec(nextChar);
    void loadPetLook(nextChar, url, decorated).then(({ image, crowned: wearingCrown, head: painter }) => {
      if (token !== loadToken) return;
      currentImage = image;
      crowned = wearingCrown;
      head = painter;
      if (image) Object.assign(spec, detectAtlasSpec(nextChar, image.naturalWidth, image.naturalHeight));
      scheduler.redraw();
    });
  };

  const requestImportedSprite = async (id: string, retry = true): Promise<void> => {
    // Only this request can update or release the current selection's slot.
    const request = Symbol();
    requestingImport = request;
    const imported = await import("./imported")
      .then(({ loadSelectedImportedCharacter }) => requestingImport === request ? loadSelectedImportedCharacter(id) : null)
      .catch(() => null);
    if (requestingImport !== request) return;
    requestingImport = null;
    if (!imported) {
      if (retry) void requestImportedSprite(id, false);
      return;
    }
    character = imported;
    tapIndex = 0;
    loadCharacterImage(character);
    prepareActivityProps(spec, snapshot.activity, scheduler.redraw);
    scheduler.setState(snapshot.state, spec, { activity: snapshot.notice ? null : snapshot.activity, retriggerBurst: true, sparkle: snapshot.state === "celebrating" });
  };

  const paintSnapshot = (next: PetSnapshot, bundled: PetCharacter): void => {
    const isFreshUpdate = next.generatedAt !== lastGeneratedAt;
    const appearanceChanged = next.character !== snapshot.character || next.appearanceRevision !== snapshot.appearanceRevision;
    lastGeneratedAt = next.generatedAt;
    snapshot = next;
    const custom = isTauri() && next.character.startsWith("custom-");
    if (appearanceChanged) requestingImport = null;
    if (custom && !requestingImport && (appearanceChanged || next.character !== character.id)) {
      void requestImportedSprite(next.character);
    }
    if (!custom || next.character !== character.id) {
      const nextCharacter = bundled;
      if (nextCharacter.id !== character.id) tapIndex = 0;
      character = nextCharacter;
    }

    root.dataset.clickThrough = String(next.clickThrough);
    root.dataset.size = next.size;
    if (!next.notice && visibleNotice !== null) {
      visibleNotice = null;
      hideBubble();
      scheduler.setNoticeWave(0);
    } else if (!next.bubbles && !next.notice) hideBubble();
    if (next.hoverCard === false) hideHoverCard();

    // In browser preview (not Tauri), keep the root sized to the logical pet window so tests match reality.
    if (!isTauri()) {
      const dims = SIZE_DIMENSIONS[next.size];
      root.style.width = `${dims.width}px`;
      root.style.height = `${dims.height}px`;
    }

    loadCharacterImage(character);
    syncEnvironment();

    const hasSparkle = next.oneShot === "levelUp" || next.state === "celebrating";
    prepareActivityProps(spec, next.activity, scheduler.redraw);
    scheduler.setState(next.state, spec, {
      activity: next.notice || next.oneShot ? null : next.activity,
      sparkle: hasSparkle,
      retriggerBurst: isFreshUpdate && (next.state === "working" || next.state === "thinking" || next.oneShot !== null),
    });

    if (next.notice && next.notice.shownAt !== visibleNotice) {
      const age = Math.max(0, Date.now() - Date.parse(next.notice.shownAt));
      if (age < 8_000) {
        visibleNotice = next.notice.shownAt;
        showBubble(next.notice.text, 8_000 - age, true);
        scheduler.setNoticeWave(Math.max(0, 3_000 - age));
      }
    } else if (next.notice && next.notice.shownAt === visibleNotice) {
      bubbleEl.textContent = next.notice.text;
    } else if (isFreshUpdate && next.oneShot && next.bubbles) {
      const shot = next.oneShot;
      showBubble(() => oneShotSentence(shot, snapshot), 3600);
    } else if (isFreshUpdate && next.activityLine && !next.notice) {
      const line = next.activityLine;
      const activity = next.activity;
      showBubble(() => activity === "drink" ? interactionsText().drink : activity === "eat" ? interactionsText().eat : activity === "sleep" ? interactionsText().sleepy : line);
    }
    if (!hoverEl.hidden) showHoverCard();
  };

  let selection = 0;
  const applySnapshot = (next: PetSnapshot) => {
    const request = ++selection;
    // Synchronous updates on the current character preserve one-shot events.
    if (next.character === character.id) { paintSnapshot(next, character); return; }
    // Handle notices, wake and custom sprite revisions immediately. Only the
    // image swap waits for first-time manifest loading.
    paintSnapshot(next, character);
    void windowCharacter(next.character).then(bundled => {
      if (selection !== request || character.id === bundled.id || next.character === character.id) return;
      character = bundled;
      tapIndex = 0;
      loadCharacterImage(character);
      prepareActivityProps(spec, snapshot.activity, scheduler.redraw);
      scheduler.setState(snapshot.state, spec, {
        activity: snapshot.notice || snapshot.oneShot ? null : snapshot.activity,
        sparkle: snapshot.state === "celebrating" || snapshot.oneShot === "levelUp",
      });
    });
  };
  if (!isTauri()) window.__petApplySnapshot = applySnapshot;

  const endDragVisual = (): void => {
    if (dragResetTimer !== null) {
      clearTimeout(dragResetTimer);
      dragResetTimer = null;
    }
    root.dataset.dragging = "false";
    scheduler.setDragging(null);
  };

  canvas.addEventListener("pointerdown", (event) => {
    if (event.button !== 0) return;
    pointer.down = true;
    pointer.startX = event.clientX;
    pointer.startY = event.clientY;
    pointer.dragging = false;
    pointer.dragDirection = null;
    hideHoverCard();
  });

  canvas.addEventListener("pointermove", (event) => {
    if (pointer.down) {
      const decision = evaluatePointerMove(pointer, event.clientX, event.clientY);
      if (decision.direction && (decision.startedDrag || pointer.dragging)) {
        root.dataset.dragging = "true";
        scheduler.setDragging(decision.direction);
      }
      if (decision.startedDrag) {
        calls.startDragging += 1;
        startTauriDragging();
        // Native OS drag can consume pointerup; ensure visual drag settles cleanly.
        if (dragResetTimer !== null) clearTimeout(dragResetTimer);
        dragResetTimer = window.setTimeout(() => {
          pointer.down = false;
          pointer.dragging = false;
          pointer.dragDirection = null;
          endDragVisual();
        }, 1200);
      }
      return;
    }

    if (hovering && spec.version === 2) {
      const rect = canvas.getBoundingClientRect();
      const px = event.clientX - rect.left;
      const py = event.clientY - rect.top;
      const cx = lastBox.x + lastBox.w / 2;
      const cy = lastBox.y + lastBox.h * 0.5;
      const frame = lookFrameForVector(px - cx, py - cy, spec);
      scheduler.setLookFrame(frame);
    }
  });

  const handlePointerRelease = (): void => {
    const { wasTap, wasDrag } = finishPointerGesture(pointer);
    if (wasDrag) {
      endDragVisual();
      return;
    }
    if (wasTap && snapshot.activity === "sleep" && !snapshot.notice) {
      if (isTauri()) void invoke<void>("pet_wake").catch(() => undefined);
      return;
    }
    if (wasTap && scheduler.triggerTapReaction(tapIndex)) {
      const index = tapIndex;
      const sentence = () => tapSentence(snapshot, index);
      tapIndex = nextTapIndex(tapIndex, spec.tapClips?.length);
      showBubble(sentence, BUBBLE_DURATION_MS);
    }
  };

  canvas.addEventListener("pointerup", handlePointerRelease);
  canvas.addEventListener("pointercancel", () => {
    finishPointerGesture(pointer);
    endDragVisual();
  });

  canvas.addEventListener("dblclick", (event) => {
    event.preventDefault();
    calls.openDashboard += 1;
    if (isTauri()) void invoke<void>("pet_open_dashboard").catch(() => undefined);
  });

  canvas.addEventListener("pointerenter", () => {
    hovering = true;
    if (snapshot.hoverCard === false) return;
    if (hoverTimer !== null) clearTimeout(hoverTimer);
    hoverTimer = window.setTimeout(() => {
      hoverTimer = null;
      if (hovering) showHoverCard();
    }, HOVER_DELAY_MS);
  });

  canvas.addEventListener("pointerleave", () => {
    hovering = false;
    hideHoverCard();
    scheduler.setLookFrame(null);
  });

  canvas.addEventListener("contextmenu", (event) => {
    event.preventDefault();
    hideHoverCard();
    calls.contextMenu += 1;
    // The bundled characters are known here; pass them so the native menu
    // can offer them even if the dashboard never opened this session.
    if (isTauri()) void menuCharacters().then(catalog => invoke<void>("pet_context_menu", { catalog })).catch(() => undefined);
  });

  window.addEventListener("resize", () => scheduler.redraw());

  // Initial load: fetch snapshot once from Rust in Tauri, or render query snapshot in browser mode.
  if (isTauri()) {
    let receivedEvent = false;
    void import("@tauri-apps/api/event").then(({ listen }) => listen<PetSnapshot>("pet://snapshot", (event) => {
      receivedEvent = true;
      applySnapshot(event.payload);
    })).catch(() => undefined).then(async () => {
      const initial = await invoke<PetSnapshot>("pet_snapshot").catch(() => snapshot);
      if (!receivedEvent) applySnapshot(initial);
    });
  } else {
    void import("./previewSnapshot").then(({ snapshotFromQuery }) => applySnapshot(snapshotFromQuery(location.search)));
  }
}

void initializeLanguage(true).then(() => windowCharacter(new URLSearchParams(location.search).get("character") ?? "clawd")).then(boot);
