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
  cardPointer: string[];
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

  const debugCalls: PetDebugCalls | null = isTauri()
    ? null
    : { openDashboard: 0, contextMenu: 0, startDragging: 0, cardPointer: [] };
  if (debugCalls) window.__petCalls = debugCalls;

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

  type BubbleKind = "urgent" | "notice" | "chatter";
  let bubble: { kind: BubbleKind; read: () => string; timer: number } | null = null;
  let hoverTimer: number | null = null;
  let dragResetTimer: number | null = null;
  const pointer = createPointerState();
  let leftHeld = false;
  let hovering = false;
  let cardHovered = false;
  let cardPinned = false;

  const hasLiveTasks = (): boolean => (snapshot.liveTasks?.length ?? 0) > 0;
  const notifyCardPointer = (state: "enter" | "leave" | "pin" | "unpin"): void => {
    debugCalls?.cardPointer.push(state);
    if (isTauri()) void invoke<void>("pet_card_pointer", { source: "pet", state }).catch(() => undefined);
  };
  const syncCardHover = (): void => {
    const overTasks = hovering && hasLiveTasks() && !pointer.dragging;
    if (cardHovered && !overTasks) {
      cardHovered = false;
      notifyCardPointer("leave");
    } else if (!cardHovered && overTasks && !leftHeld) {
      cardHovered = true;
      notifyCardPointer("enter");
    }
  };
  const syncScheduler = (retriggerBurst: boolean): void => {
    const livePose = snapshot.livePose ?? null;
    const activeActivity = livePose || snapshot.notice || snapshot.oneShot ? null : snapshot.activity;
    prepareActivityProps(spec, activeActivity, scheduler.redraw);
    scheduler.setState(snapshot.state, spec, {
      activity: activeActivity,
      livePose,
      sparkle: snapshot.oneShot === "levelUp" || snapshot.state === "celebrating",
      retriggerBurst,
    });
  };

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
      livePose: snapshot.livePose ?? null,
      liveCounts: snapshot.liveCounts,
      hasSubagents: Boolean(snapshot.liveTasks?.some((t) => t.subagents > 0)),
      level: snapshot.growth.level,
      head, growthDecorations: snapshot.growthDecorations, reducedMotion: reducedMotionQuery?.matches, pose, hasActivity: Boolean(snapshot.activity),
      badges: snapshot.badges,
      sparkle,
    });
    Object.assign(root.dataset, {
      state: snapshot.state,
      livePose: snapshot.livePose ?? "",
      liveTotal: String(snapshot.liveCounts?.total ?? snapshot.liveTasks?.length ?? 0),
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
    if (bubble) clearTimeout(bubble.timer);
    bubble = null;
    bubbleEl.hidden = true;
    bubbleEl.textContent = "";
  };

  const showBubble = (
    read: () => string,
    durationMs = BUBBLE_DURATION_MS,
    kind: BubbleKind = "chatter",
  ): void => {
    if (kind === "chatter" && (!snapshot.bubbles || snapshot.livePose || bubble?.kind === "notice")) return;
    hideHoverCard();
    if (bubble) clearTimeout(bubble.timer);
    bubble = { kind, read, timer: window.setTimeout(hideBubble, durationMs) };
    bubbleEl.textContent = read();
    bubbleEl.hidden = false;
  };

  const urgentTask = (s: PetSnapshot) => s.liveTasks?.find((task) => s.livePose === "waiting"
    ? task.phase === "waitingApproval" || task.phase === "waitingInput"
    : task.phase === "error");

  const syncBubble = (previous: PetSnapshot, fresh: boolean): void => {
    const { livePose, notice, oneShot, activity, activityLine } = snapshot;
    if (livePose) {
      // Expiring the bubble does not end the urgent pose or allow a heartbeat to replay it.
      const task = urgentTask(snapshot);
      const before = urgentTask(previous);
      if (livePose !== previous.livePose || task?.id !== before?.id || task?.approval?.requestId !== before?.approval?.requestId) {
        const tool = task?.toolLabel || "AI";
        showBubble(
          () => livePose === "waiting" ? petWindowText().liveWaiting({ tool }) : petWindowText().liveError({ tool }),
          livePose === "error" ? 10_000 : 6_000, "urgent",
        );
      }
      return;
    }

    // An interruption consumes the original time budget, not the completion itself.
    const age = notice ? Math.max(0, Date.now() - Date.parse(notice.shownAt)) : Infinity;
    if (notice && age < 8_000) {
      if (previous.livePose || notice.shownAt !== previous.notice?.shownAt) {
        showBubble(() => snapshot.notice?.text ?? "", 8_000 - age, "notice");
        scheduler.setNoticeWave(Math.max(0, 3_000 - age));
      } else if (bubble?.kind === "notice") {
        bubbleEl.textContent = notice.text;
      }
      return;
    }

    if (previous.notice) scheduler.setNoticeWave(0);
    if (bubble && (bubble.kind !== "chatter" || !snapshot.bubbles)) hideBubble();
    if (fresh && oneShot) {
      showBubble(() => oneShotSentence(oneShot, snapshot), 3600);
    } else if (fresh && activityLine) {
      showBubble(() => activity === "drink" ? interactionsText().drink : activity === "eat" ? interactionsText().eat : activity === "sleep" ? interactionsText().sleepy : activityLine);
    }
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

  const scheduleHoverCard = (): void => {
    if (!hovering || leftHeld || hasLiveTasks() || snapshot.hoverCard === false || hoverTimer !== null) return;
    hoverTimer = window.setTimeout(() => {
      hoverTimer = null;
      if (hovering && !leftHeld && !hasLiveTasks()) showHoverCard();
    }, HOVER_DELAY_MS);
  };

  subscribeLocale(() => {
    canvas.setAttribute("aria-label", petWindowText().canvasLabel);
    if (!hoverEl.hidden) showHoverCard();
    if (bubble) bubbleEl.textContent = bubble.read();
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
    syncScheduler(true);
  };

  const paintSnapshot = (next: PetSnapshot, bundled: PetCharacter): void => {
    const previous = snapshot;
    const isFreshUpdate = next.generatedAt !== previous.generatedAt;
    const hadLive = hasLiveTasks();
    const appearanceChanged = next.character !== snapshot.character || next.appearanceRevision !== snapshot.appearanceRevision;
    snapshot = next;
    const nowLive = hasLiveTasks();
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
    if (next.hoverCard === false || nowLive) hideHoverCard();

    if (hadLive && !nowLive) {
      if (cardPinned) {
        cardPinned = false;
        notifyCardPointer("unpin");
      }
      scheduleHoverCard();
    }
    syncCardHover();

    // In browser preview (not Tauri), keep the root sized to the logical pet window so tests match reality.
    if (!isTauri()) {
      const dims = SIZE_DIMENSIONS[next.size];
      root.style.width = `${dims.width}px`;
      root.style.height = `${dims.height}px`;
    }

    loadCharacterImage(character);
    syncEnvironment();
    const livePoseChanged = (next.livePose ?? null) !== (previous.livePose ?? null);
    syncScheduler(
      isFreshUpdate && (livePoseChanged || (!next.livePose && (next.state === "working" || next.state === "thinking" || next.oneShot !== null))),
    );

    syncBubble(previous, isFreshUpdate);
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
      syncScheduler(false);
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
    if (event.button !== 0 || !leftHeld) return;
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
      if (decision.direction) {
        root.dataset.dragging = "true";
        scheduler.setDragging(decision.direction);
        // Stop only the animation if the OS takes over. A later drag move can restart it.
        if (dragResetTimer !== null) clearTimeout(dragResetTimer);
        dragResetTimer = window.setTimeout(endDragVisual, 1_200);
      }
      if (decision.startedDrag) {
        if (debugCalls) debugCalls.startDragging += 1;
        if (cardPinned) {
          cardPinned = false;
          notifyCardPointer("unpin");
        }
        syncCardHover();
        startTauriDragging();
      }
      return;
    }

    if (hovering && !leftHeld && spec.version === 2) {
      const rect = canvas.getBoundingClientRect();
      const px = event.clientX - rect.left;
      const py = event.clientY - rect.top;
      const cx = lastBox.x + lastBox.w / 2;
      const cy = lastBox.y + lastBox.h * 0.5;
      const frame = lookFrameForVector(px - cx, py - cy, spec);
      scheduler.setLookFrame(frame);
    }
  });

  const handleTap = (): void => {
    if (hasLiveTasks()) {
      cardPinned = true;
      notifyCardPointer("pin");
      return;
    }
    if (snapshot.activity === "sleep" && !snapshot.notice) {
      if (isTauri()) void invoke<void>("pet_wake").catch(() => undefined);
      return;
    }
    if (scheduler.triggerTapReaction(tapIndex)) {
      const index = tapIndex;
      const sentence = () => tapSentence(snapshot, index);
      tapIndex = nextTapIndex(tapIndex, spec.tapClips?.length);
      showBubble(sentence, BUBBLE_DURATION_MS);
    }
  };

  // Only a real pointerup on the pet can be a tap, never an inferred release.
  const syncPointer = (event: PointerEvent): void => {
    const wasHeld = leftHeld;
    leftHeld = (event.buttons & 1) !== 0;
    const onPet = event.target === canvas;
    const entering = onPet && event.type === "pointerenter";
    if (entering) hovering = true;
    if ((onPet || event.target === window) && event.type === "pointerleave") {
      hovering = false;
      hideHoverCard();
      scheduler.setLookFrame(null);
    }

    let tap = false;
    if ((pointer.down || pointer.dragging) && (!leftHeld || event.type === "pointercancel")) {
      const { wasTap, wasDrag } = finishPointerGesture(pointer);
      if (wasDrag) endDragVisual();
      tap = wasTap && onPet && event.type === "pointerup" && event.button === 0;
    }
    syncCardHover();
    if (tap) handleTap();
    else if (entering || (wasHeld && !leftHeld)) scheduleHoverCard();
  };
  for (const type of ["pointerdown", "pointermove", "pointerup", "pointercancel"] as const) {
    window.addEventListener(type, syncPointer, true);
  }
  // Engines can skip non-bubbling enter/leave when only a window capture listener exists.
  for (const type of ["pointerenter", "pointerleave"] as const) {
    canvas.addEventListener(type, syncPointer);
    window.addEventListener(type, syncPointer);
  }
  window.addEventListener("blur", () => {
    // Focus loss ends our gesture but says nothing about the physical button.
    finishPointerGesture(pointer);
    endDragVisual();
  });

  canvas.addEventListener("dblclick", (event) => {
    event.preventDefault();
    if (debugCalls) debugCalls.openDashboard += 1;
    if (isTauri()) void invoke<void>("pet_open_dashboard").catch(() => undefined);
  });

  canvas.addEventListener("contextmenu", (event) => {
    event.preventDefault();
    hideHoverCard();
    if (debugCalls) debugCalls.contextMenu += 1;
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
