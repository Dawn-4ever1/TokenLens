import { initializeLanguage } from "../i18n/language";
import { subscribeLocale } from "../i18n/locale";
import { petCardText } from "../i18n/zh-CN/petCard";
import "./card.css";
import { invoke } from "@tauri-apps/api/core";
import type { PetLiveCounts, PetPublicLiveTask, PetSnapshot, PetTaskDecision } from "../lib/types";
import { compactTokens, hoverCardLines } from "./interactions";

const VISIBLE_ARM_MS = 400;

interface PetCardDebugCalls {
  focus: string[];
  dismiss: string[];
  decide: { taskId: string; requestId: string; decision: PetTaskDecision }[];
  pointer: string[];
}

declare global {
  interface Window {
    __petCardCalls?: PetCardDebugCalls;
    __petCardApplySnapshot?: (snapshot: PetSnapshot) => void;
  }
}

const isTauri = (): boolean => typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;

function formatElapsed(secs: number): string {
  const s = Math.max(0, Math.floor(secs));
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m`;
  return `${Math.floor(m / 60)}h${m % 60}m`;
}

function phaseLabel(phase: PetPublicLiveTask["phase"]): string {
  const t = petCardText();
  switch (phase) {
    case "waitingApproval":
      return t.phaseWaitingApproval;
    case "waitingInput":
      return t.phaseWaitingInput;
    case "error":
      return t.phaseError;
    case "running":
      return t.phaseRunning;
    case "completed":
      return t.phaseCompleted;
  }
}

function headerSummary(snapshot: PetSnapshot): { text: string; tone: "waiting" | "error" | "running" } {
  const t = petCardText();
  const counts = snapshot.liveCounts ?? { waiting: 0, error: 0, running: 0, total: 0 };
  const parts: string[] = [];
  if (counts.waiting > 0) parts.push(t.waitingCount({ count: counts.waiting }));
  if (counts.error > 0) parts.push(t.errorCount({ count: counts.error }));
  if (counts.running > 0) parts.push(t.runningCount({ count: counts.running }));
  const done = Math.max(0, counts.total - counts.waiting - counts.error - counts.running);
  if (parts.length === 0 && done > 0) parts.push(t.doneCount({ count: done }));
  const tone = counts.waiting > 0 ? "waiting" : counts.error > 0 ? "error" : "running";
  return { text: parts.length > 0 ? parts.join(" · ") : t.emptyTitle, tone };
}

function ambiguousApprovalTaskIds(tasks: readonly PetPublicLiveTask[], counts?: PetLiveCounts): Set<string> {
  const buckets = new Map<string, string[]>();
  const ambiguous = new Set<string>();
  const projectedWaiting = tasks.filter((t) => t.phase === "waitingApproval" || t.phase === "waitingInput").length;
  const hasHiddenWaiting = (counts?.waiting ?? 0) > projectedWaiting;
  for (const task of tasks) {
    if (task.phase !== "waitingApproval" || !task.approval) continue;
    if (hasHiddenWaiting || !task.project) {
      ambiguous.add(task.id);
      continue;
    }
    const sig = `${task.tool}\0${task.project}\0${task.approval.actionLabel}`;
    const list = buckets.get(sig) ?? [];
    list.push(task.id);
    buckets.set(sig, list);
  }
  for (const ids of buckets.values()) {
    if (ids.length > 1) for (const id of ids) ambiguous.add(id);
  }
  return ambiguous;
}

function cardLayoutFingerprint(tasks: readonly PetPublicLiveTask[], total: number): string {
  const visible = tasks.slice(0, 4);
  const heights = visible
    .map((task) => (task.phase === "waitingApproval" && task.approval ? "1" : "0"))
    .join("");
  const overflow = total > visible.length ? "1" : "0";
  const approvals = visible
    .map((task, row) =>
      task.phase === "waitingApproval" && task.approval
        ? `${row}:${task.id}:${task.approval.requestId}`
        : "",
    )
    .filter(Boolean)
    .join(",");
  return `${heights}|${overflow}|${approvals}`;
}

function windowGeometry(): string {
  return `${Math.round(window.screenX)},${Math.round(window.screenY)},${Math.round(window.innerWidth)},${Math.round(window.innerHeight)}`;
}

interface TaskRowDom {
  root: HTMLDivElement;
  toolTag: HTMLSpanElement;
  titleEl: HTMLSpanElement;
  phasePill: HTMLSpanElement;
  projectEl: HTMLSpanElement;
  subEl: HTMLSpanElement;
  elapsedEl: HTMLSpanElement;
  dismissBtn: HTMLButtonElement;
  approvalKey: string | null;
  approvalEl: HTMLDivElement | null;
  approvalLabelEl: HTMLDivElement | null;
  allowBtn: HTMLButtonElement | null;
  denyBtn: HTMLButtonElement | null;
  jumpBtn: HTMLButtonElement | null;
  baseElapsedSecs: number;
  running: boolean;
}

function boot(): void {
  const root = document.getElementById("pet-card-root");
  if (!root) return;

  const debugCalls: PetCardDebugCalls | null = isTauri()
    ? null
    : { focus: [], dismiss: [], decide: [], pointer: [] };
  if (debugCalls) window.__petCardCalls = debugCalls;

  let current: PetSnapshot | null = null;
  let snapshotVersion = 0;
  let snapshotReceivedAt = Date.now();
  let armTimer: number | null = null;
  let elapsedTimer: number | null = null;
  let feedbackTimer: number | null = null;
  let pressedApprovalKey: string | null = null;
  let lastLayoutFingerprint: string | null = null;
  let lastWindowGeometry = windowGeometry();
  const approvalSeenAt = new Map<string, number>();
  const inFlightKeys = new Set<string>();
  const rowDom = new Map<string, TaskRowDom>();

  // Build persistent shell once so task refreshes preserve focus and scroll position.
  const card = document.createElement("div");
  card.className = "pet-card";
  card.dataset.testid = "pet-card";

  const header = document.createElement("div");
  header.className = "pet-card-header";
  const summaryEl = document.createElement("div");
  summaryEl.className = "pet-card-summary";
  const summaryDot = document.createElement("span");
  summaryDot.className = "pet-card-dot";
  const summaryText = document.createElement("span");
  summaryEl.append(summaryDot, summaryText);

  const closeBtn = document.createElement("button");
  closeBtn.type = "button";
  closeBtn.className = "pet-card-close";
  closeBtn.textContent = "×";
  header.append(summaryEl, closeBtn);

  const feedbackEl = document.createElement("div");
  feedbackEl.className = "pet-card-feedback";
  feedbackEl.setAttribute("role", "status");
  feedbackEl.hidden = true;

  const listEl = document.createElement("div");
  listEl.className = "pet-card-list";

  const overflowEl = document.createElement("div");
  overflowEl.className = "pet-card-overflow";
  overflowEl.hidden = true;

  const footerEl = document.createElement("div");
  footerEl.className = "pet-card-footer";

  card.append(header, feedbackEl, listEl, overflowEl, footerEl);
  root.append(card);

  const showFeedback = (text: string): void => {
    feedbackEl.textContent = text;
    feedbackEl.hidden = false;
    if (feedbackTimer !== null) clearTimeout(feedbackTimer);
    feedbackTimer = window.setTimeout(() => {
      feedbackTimer = null;
      feedbackEl.hidden = true;
      feedbackEl.textContent = "";
    }, 3_500);
  };

  const refreshSnapshot = async (): Promise<void> => {
    if (!isTauri()) return;
    const baseVersion = snapshotVersion;
    const fresh = await invoke<PetSnapshot>("pet_snapshot").catch(() => null);
    if (fresh && snapshotVersion === baseVersion) applySnapshot(fresh);
  };

  const sendPointer = (state: "enter" | "leave" | "unpin"): void => {
    debugCalls?.pointer.push(state);
    if (isTauri()) void invoke<void>("pet_card_pointer", { source: "card", state }).catch(() => undefined);
  };

  const focusTask = async (taskId: string): Promise<void> => {
    const opKey = `focus:${taskId}`;
    if (inFlightKeys.has(opKey)) return;
    inFlightKeys.add(opKey);
    render();
    debugCalls?.focus.push(taskId);
    try {
      if (isTauri()) {
        const ok = await invoke<boolean>("pet_card_focus", { taskId }).catch(() => false);
        if (!ok) {
          showFeedback(petCardText().actionExpired);
          void refreshSnapshot();
        }
      }
    } finally {
      inFlightKeys.delete(opKey);
      render();
    }
  };

  const dismissTask = async (taskId: string): Promise<void> => {
    const opKey = `dismiss:${taskId}`;
    if (inFlightKeys.has(opKey)) return;
    inFlightKeys.add(opKey);
    render();
    debugCalls?.dismiss.push(taskId);
    try {
      if (isTauri()) {
        const ok = await invoke<boolean>("pet_card_dismiss", { taskId }).catch(() => false);
        if (!ok) {
          showFeedback(petCardText().actionExpired);
          void refreshSnapshot();
        }
      }
    } finally {
      inFlightKeys.delete(opKey);
      render();
    }
  };

  const decideTask = async (taskId: string, requestId: string, decision: PetTaskDecision): Promise<void> => {
    const opKey = `${taskId}:${requestId}`;
    if (inFlightKeys.has(opKey)) return;
    inFlightKeys.add(opKey);
    render();
    debugCalls?.decide.push({ taskId, requestId, decision });
    try {
      if (isTauri()) {
        const ok = await invoke<boolean>("pet_card_decide", { taskId, requestId, decision }).catch(() => false);
        if (!ok) {
          showFeedback(petCardText().actionExpired);
          void refreshSnapshot();
        }
      }
    } finally {
      inFlightKeys.delete(opKey);
      render();
    }
  };

  closeBtn.addEventListener("click", () => sendPointer("unpin"));

  const createRowDom = (taskId: string): TaskRowDom => {
    const row = document.createElement("div");
    row.className = "pet-task";
    row.dataset.taskId = taskId;

    const rowHeader = document.createElement("div");
    rowHeader.className = "pet-task-row";

    const main = document.createElement("button");
    main.type = "button";
    main.className = "pet-task-main";
    main.addEventListener("click", () => void focusTask(taskId));

    const info = document.createElement("div");
    info.className = "pet-task-info";

    const top = document.createElement("div");
    top.className = "pet-task-top";
    const toolTag = document.createElement("span");
    toolTag.className = "pet-tool-tag";
    const titleEl = document.createElement("span");
    titleEl.className = "pet-task-title";
    top.append(toolTag, titleEl);

    const meta = document.createElement("div");
    meta.className = "pet-task-meta";
    const phasePill = document.createElement("span");
    phasePill.className = "pet-pill";
    const projectEl = document.createElement("span");
    const subEl = document.createElement("span");
    subEl.className = "pet-pill";
    const elapsedEl = document.createElement("span");
    meta.append(phasePill, projectEl, subEl, elapsedEl);

    info.append(top, meta);
    main.append(info);

    const dismissBtn = document.createElement("button");
    dismissBtn.type = "button";
    dismissBtn.className = "pet-task-dismiss";
    dismissBtn.textContent = "×";
    dismissBtn.addEventListener("click", () => void dismissTask(taskId));

    rowHeader.append(main, dismissBtn);
    row.append(rowHeader);

    return {
      root: row,
      toolTag,
      titleEl,
      phasePill,
      projectEl,
      subEl,
      elapsedEl,
      dismissBtn,
      approvalKey: null,
      approvalEl: null,
      approvalLabelEl: null,
      allowBtn: null,
      denyBtn: null,
      jumpBtn: null,
      baseElapsedSecs: 0,
      running: false,
    };
  };

  const syncElapsed = (): void => {
    if (!current || document.hidden) return;
    const deltaSecs = Math.max(0, Math.floor((Date.now() - snapshotReceivedAt) / 1000));
    for (const dom of rowDom.values()) {
      const shown = dom.running ? dom.baseElapsedSecs + deltaSecs : dom.baseElapsedSecs;
      dom.elapsedEl.textContent = formatElapsed(shown);
    }
  };

  const syncElapsedTimer = (): void => {
    if (elapsedTimer !== null) {
      clearInterval(elapsedTimer);
      elapsedTimer = null;
    }
    if (document.hidden || !current?.liveTasks?.some((task) => task.phase === "running" || task.phase === "waitingApproval" || task.phase === "waitingInput")) {
      return;
    }
    elapsedTimer = window.setInterval(syncElapsed, 5_000);
  };

  const render = (): void => {
    const t = petCardText();
    root.setAttribute("aria-label", t.regionLabel);
    closeBtn.setAttribute("aria-label", t.close);
    if (!current) {
      card.hidden = true;
      return;
    }
    card.hidden = false;

    const allTasks = current.liveTasks ?? [];
    const tasks = allTasks.slice(0, 4);
    const total = current.liveCounts?.total ?? allTasks.length;
    const layoutFingerprint = cardLayoutFingerprint(allTasks, total);
    const geometry = windowGeometry();
    if (
      (lastLayoutFingerprint !== null && lastLayoutFingerprint !== layoutFingerprint) ||
      lastWindowGeometry !== geometry
    ) {
      approvalSeenAt.clear();
      pressedApprovalKey = null;
    }
    lastLayoutFingerprint = layoutFingerprint;
    lastWindowGeometry = geometry;
    const ambiguousIds = ambiguousApprovalTaskIds(allTasks, current.liveCounts);
    const now = Date.now();
    const isVisible = !document.hidden;
    const prevFocused = document.activeElement instanceof HTMLElement && listEl.contains(document.activeElement)
      ? document.activeElement
      : null;

    const summaryInfo = headerSummary(current);
    summaryDot.dataset.tone = summaryInfo.tone;
    summaryText.textContent = summaryInfo.text;

    const activeApprovalKeys = new Set<string>();
    let earliestArmRemaining: number | null = null;

    const keepIds = new Set(tasks.map((task) => task.id));
    for (const [id, dom] of rowDom) {
      if (!keepIds.has(id)) {
        dom.root.remove();
        rowDom.delete(id);
      }
    }

    const deltaSecs = Math.max(0, Math.floor((now - snapshotReceivedAt) / 1000));

    for (let i = 0; i < tasks.length; i += 1) {
      const task = tasks[i]!;
      let dom = rowDom.get(task.id);
      if (!dom) {
        dom = createRowDom(task.id);
        rowDom.set(task.id, dom);
      }
      if (listEl.children[i] !== dom.root) {
        listEl.insertBefore(dom.root, listEl.children[i] ?? null);
      }

      dom.root.dataset.phase = task.phase;
      dom.toolTag.textContent = `[${task.toolLabel}]`;
      dom.titleEl.textContent = task.title;

      if (task.phase === "waitingApproval" || task.phase === "waitingInput") {
        dom.phasePill.dataset.tone = "waiting";
      } else if (task.phase === "error") {
        dom.phasePill.dataset.tone = "error";
      } else {
        delete dom.phasePill.dataset.tone;
      }
      dom.phasePill.textContent = phaseLabel(task.phase);

      const showProject = Boolean(task.project && task.project !== task.title);
      dom.projectEl.hidden = !showProject;
      dom.projectEl.textContent = showProject ? task.project! : "";

      dom.subEl.hidden = task.subagents <= 0;
      dom.subEl.textContent = task.subagents > 0 ? t.subagents({ count: task.subagents }) : "";

      dom.baseElapsedSecs = task.elapsedSecs;
      dom.running = task.phase === "running" || task.phase === "waitingApproval" || task.phase === "waitingInput";
      dom.elapsedEl.textContent = formatElapsed(dom.running ? task.elapsedSecs + deltaSecs : task.elapsedSecs);

      const canDismiss = task.phase === "error" || task.phase === "completed";
      dom.dismissBtn.hidden = !canDismiss;
      dom.dismissBtn.setAttribute("aria-label", t.dismiss);

      const approval = task.phase === "waitingApproval" ? task.approval : null;
      if (!approval) {
        if (dom.approvalEl) {
          dom.approvalEl.remove();
          dom.approvalEl = null;
          dom.approvalLabelEl = null;
          dom.allowBtn = null;
          dom.denyBtn = null;
          dom.jumpBtn = null;
          dom.approvalKey = null;
        }
        continue;
      }

      const ambiguous =
        ambiguousIds.has(task.id) ||
        (!approval.highRisk && approval.canInlineDeny && !approval.canInlineAllow);
      const allowAllowed = !approval.highRisk && !ambiguous && approval.canInlineAllow;
      const denyAllowed = !approval.highRisk && approval.canInlineDeny;
      const approvalKey = `${task.id}:${approval.requestId}:${allowAllowed ? "1" : "0"}:${denyAllowed ? "1" : "0"}:${approval.highRisk ? "1" : "0"}:${ambiguous ? "1" : "0"}`;
      const timingKey = `${task.id}:${approval.requestId}`;
      const busy = inFlightKeys.has(timingKey);
      const anyBusy = inFlightKeys.size > 0;
      const eligibleToArm = isVisible && !anyBusy && allowAllowed && approval.armed;
      let locallyArmed = false;
      if (eligibleToArm) {
        activeApprovalKeys.add(timingKey);
        let seen = approvalSeenAt.get(timingKey);
        if (seen === undefined) {
          seen = now;
          approvalSeenAt.set(timingKey, seen);
        }
        const remaining = VISIBLE_ARM_MS - (now - seen);
        if (remaining > 0 && (earliestArmRemaining === null || remaining < earliestArmRemaining)) {
          earliestArmRemaining = remaining;
        }
        locallyArmed = remaining <= 0;
      } else {
        approvalSeenAt.delete(timingKey);
      }
      const fullyArmed = eligibleToArm && locallyArmed;

      // Rebuild the approval block whenever the request identity or capability set changes
      // so a pointer release on a replaced request can never reuse an earlier Allow button.
      if (dom.approvalKey !== approvalKey || !dom.approvalEl) {
        dom.approvalEl?.remove();
        const box = document.createElement("div");
        box.className = "pet-approval";
        box.dataset.requestId = approval.requestId;

        const labelEl = document.createElement("div");
        labelEl.className = "pet-approval-label";
        box.append(labelEl);

        const actions = document.createElement("div");
        actions.className = "pet-approval-actions";

        let allowBtn: HTMLButtonElement | null = null;
        if (allowAllowed) {
          allowBtn = document.createElement("button");
          allowBtn.type = "button";
          allowBtn.className = "pet-btn pet-btn-primary";
          allowBtn.dataset.action = "allow";
          allowBtn.dataset.requestId = approval.requestId;
          allowBtn.addEventListener("pointerdown", () => {
            pressedApprovalKey = timingKey;
          });
          allowBtn.addEventListener("click", (ev) => {
            // Verify pointer clicks began on the exact same request identity (keyboard detail===0 allowed).
            if (ev.detail > 0 && pressedApprovalKey !== timingKey) return;
            pressedApprovalKey = null;
            void decideTask(task.id, approval.requestId, "allow");
          });
          actions.append(allowBtn);
        }

        let denyBtn: HTMLButtonElement | null = null;
        if (denyAllowed) {
          denyBtn = document.createElement("button");
          denyBtn.type = "button";
          denyBtn.className = "pet-btn pet-btn-danger";
          denyBtn.dataset.action = "deny";
          denyBtn.dataset.requestId = approval.requestId;
          denyBtn.addEventListener("pointerdown", () => {
            pressedApprovalKey = timingKey;
          });
          denyBtn.addEventListener("click", (ev) => {
            if (ev.detail > 0 && pressedApprovalKey !== timingKey) return;
            pressedApprovalKey = null;
            void decideTask(task.id, approval.requestId, "deny");
          });
          actions.append(denyBtn);
        }

        const jumpBtn = document.createElement("button");
        jumpBtn.type = "button";
        jumpBtn.className = "pet-btn";
        jumpBtn.dataset.action = "jump";
        jumpBtn.addEventListener("click", () => {
          if (task.channel === "hook" && approval.requestId) {
            void decideTask(task.id, approval.requestId, "terminal");
          } else {
            void focusTask(task.id);
          }
        });
        actions.append(jumpBtn);

        box.append(actions);
        dom.root.append(box);
        dom.approvalKey = approvalKey;
        dom.approvalEl = box;
        dom.approvalLabelEl = labelEl;
        dom.allowBtn = allowBtn;
        dom.denyBtn = denyBtn;
        dom.jumpBtn = jumpBtn;
      }

      if (dom.approvalLabelEl) {
        dom.approvalLabelEl.textContent = approval.highRisk
          ? t.highRiskNote
          : ambiguous
            ? t.ambiguousNote
            : approval.actionLabel;
      }
      if (dom.allowBtn) {
        dom.allowBtn.disabled = busy || !fullyArmed;
        dom.allowBtn.textContent = fullyArmed ? t.allow : t.arming;
      }
      if (dom.denyBtn) {
        dom.denyBtn.disabled = busy;
        dom.denyBtn.textContent = t.deny;
      }
      if (dom.jumpBtn) {
        dom.jumpBtn.disabled = busy;
        dom.jumpBtn.textContent = task.channel === "t3"
          ? t.reviewT3
          : approval.highRisk || ambiguous
            ? t.reviewTerminal
            : t.openTerminal;
      }
    }

    for (const key of [...approvalSeenAt.keys()]) {
      if (!activeApprovalKeys.has(key)) approvalSeenAt.delete(key);
    }

    if (prevFocused && prevFocused.isConnected && document.activeElement !== prevFocused) {
      prevFocused.focus({ preventScroll: true });
    }

    if (armTimer !== null) {
      clearTimeout(armTimer);
      armTimer = null;
    }
    if (earliestArmRemaining !== null) {
      armTimer = window.setTimeout(() => {
        armTimer = null;
        render();
      }, earliestArmRemaining + 10);
    }

    if (total > tasks.length) {
      overflowEl.hidden = false;
      overflowEl.textContent = t.overflow({ count: total - tasks.length });
    } else {
      overflowEl.hidden = true;
      overflowEl.textContent = "";
    }

    const [line1, line2] = hoverCardLines(current);
    const totalTok = current.today.totalTokens;
    footerEl.textContent = totalTok === null ? `${line1} · ${line2}` : `${compactTokens(totalTok)} · ${line2}`;
  };

  const applySnapshot = (next: PetSnapshot): void => {
    snapshotVersion += 1;
    current = next;
    snapshotReceivedAt = Date.now();
    render();
    syncElapsedTimer();
  };

  if (!isTauri()) window.__petCardApplySnapshot = applySnapshot;

  root.addEventListener("pointerenter", () => sendPointer("enter"));
  root.addEventListener("pointerleave", () => sendPointer("leave"));
  document.addEventListener("visibilitychange", () => {
    if (document.hidden) {
      approvalSeenAt.clear();
      pressedApprovalKey = null;
      lastLayoutFingerprint = null;
    }
    render();
    syncElapsedTimer();
    if (!document.hidden) syncElapsed();
  });
  window.addEventListener("resize", () => {
    if (!current || document.hidden) return;
    approvalSeenAt.clear();
    pressedApprovalKey = null;
    lastWindowGeometry = windowGeometry();
    render();
  });
  subscribeLocale(() => render());

  if (isTauri()) {
    let received = false;
    void import("@tauri-apps/api/event")
      .then(({ listen }) => listen<PetSnapshot>("pet://snapshot", (event) => {
        received = true;
        applySnapshot(event.payload);
      }))
      .catch(() => undefined)
      .then(async () => {
        const initial = await invoke<PetSnapshot>("pet_snapshot").catch(() => null);
        if (!received && initial) applySnapshot(initial);
      });
  } else {
    void import("./previewCardSnapshot").then(({ demoCardSnapshot }) => applySnapshot(demoCardSnapshot(location.search)));
  }
}

void initializeLanguage(true).then(boot);
