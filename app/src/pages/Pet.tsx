import { formatText } from "../i18n/zh-CN/format";
import { useNotice } from "../i18n/react";
import { petText } from "../i18n/zh-CN/pet";
import { Check, ExternalLink, RefreshCw, RotateCcw, Sparkles, Trash2, Volume2 } from "lucide-react";
import { Fragment, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Badge, Button, Card, Dialog, Segmented, Skeleton, Switch, cn } from "@/components/ui";
import { app, errorMessage, isTauri } from "@/lib/api";
import { usePetSettings } from "@/lib/petSettings";
import { exact } from "@/lib/format";
import { useStatus } from "@/lib/status";
import { deleteImportedPet, importedPetCatalog, importedPetSprite, petImportError } from "@/lib/petImport";
import { importedCharacter, type ImportedPack } from "@/pet/imported";
import { PetImportDialog } from "./PetImportDialog";
import type {
  HookClient,
  HookClientStatus,
  PetActivity,
  PetGrowthInfo,
  PetLevel,
  PetLiveCounts,
  PetLivePose,
  PetLiveStatus,
  PetNotificationStatus,
  PetPublicLiveTask,
  PetSettings,
  PetSettingsPatch,
  PetSize,
  PetSnapshot,
  PetState,
  PetTaskDecision,
  SystemNotificationMode,
} from "@/lib/types";
import {
  ATLAS_ROW,
  detectAtlasSpec,
  frameRect,
  loadPetLook, type HeadPainter,
  petSpriteUrl,
  type ActivityPose,
  type AtlasSpec,
} from "@/pet/atlas";

import {
  getPetCatalog,
  hasOfficialCharacters,
  resolvePetCharacter,
  type PetCharacter,
} from "@/pet/catalog";

function officialAttributionText() {
  return petText().attribution;
}
import { BUBBLE_DURATION_MS, nextTapIndex, tapSentence } from "@/pet/interactions";
import { drawPetFrame, prepareActivityProps, measurePreviewCenter, type SpriteCenter } from "@/pet/overlays";
import { createPetScheduler, type PetScheduler } from "@/pet/scheduler";

type PreviewOption = {
  label: string;
  hint: string;
  state?: PetState;
  livePose?: PetLivePose;
  activity?: PetActivity;
  notice?: true;
  sampleBubble?: () => string;
};

const SITTING: PreviewOption = {
  get label() { return petText().sit; }, activity: "sit",
  get hint() { return petText().sitHint; },
};

const PREVIEW_GROUPS: { label: string; options: PreviewOption[] }[] = [
  { get label() { return petText().workingGroup; }, options: [
    { get label() { return petText().work; }, state: "working", activity: "work", get hint() { return petText().workHint; } },
    { get label() { return petText().focus; }, state: "thinking", activity: "focus", get hint() { return petText().focusHint; } },
  ] },
  { get label() { return petText().idleGroup; }, options: [
    { get label() { return petText().stretch; }, activity: "stretch", get hint() { return petText().stretchHint; } },
    SITTING,
    { get label() { return petText().look; }, activity: "look", get hint() { return petText().lookHint; } },
    { get label() { return petText().drink; }, activity: "drink", get hint() { return petText().drinkHint; } },
    { get label() { return petText().eat; }, activity: "eat", get hint() { return petText().eatHint; } },
    { get label() { return petText().play; }, activity: "play", get hint() { return petText().playHint; } },
  ] },
  { get label() { return petText().sleepyGroup; }, options: [
    { get label() { return petText().lie; }, activity: "lie", get hint() { return petText().lieHint; } },
    { get label() { return petText().sleep; }, state: "sleeping", activity: "sleep", get hint() { return petText().sleepHint; } },
    { get label() { return petText().yawn; }, activity: "yawn", get hint() { return petText().yawnHint; } },
  ] },
  { get label() { return petText().alertsGroup; }, options: [
    { get label() { return petText().waiting; }, state: "attention", livePose: "waiting", sampleBubble: () => petText().waitingExample, get hint() { return petText().waitingHint; } },
    { get label() { return petText().liveError; }, state: "attention", livePose: "error", sampleBubble: () => petText().liveErrorExample, get hint() { return petText().liveErrorHint; } },
    { get label() { return petText().done; }, activity: "sit", notice: true, get hint() { return petText().doneHint; } },
    { get label() { return petText().celebrate; }, state: "celebrating", get hint() { return petText().celebrateHint; } },
    { get label() { return petText().exhausted; }, state: "exhausted", get hint() { return petText().exhaustedHint; } },
    { get label() { return petText().attention; }, state: "attention", get hint() { return petText().attentionHint; } },
    { get label() { return petText().paused; }, state: "paused", get hint() { return petText().pausedHint; } },
  ] },
];

function codeyTapLabels() {
  return [petText().wave, petText().hop, petText().smile];
}
function defaultTapLabels() {
  return [petText().wave, petText().hop, petText().glance];
}
function noticeExample() {
  return petText().noticeExample;
}

const SIZES: { key: PetSize; label: string }[] = [
  { key: "small", get label() { return petText().small; } },
  { key: "medium", get label() { return petText().medium; } },
  { key: "large", get label() { return petText().large; } },
];

const SHOW_STAGE_PREVIEW = import.meta.env.VITE_TOKENLENS_STAGE_PREVIEW === "1";

const LEVEL_MILESTONES: { level: PetLevel; stage: string; shortStage: string; minXp: number; look: string }[] = [
  { level: 1, get stage() { return petText().stageOne; }, get shortStage() { return petText().shortStageOne; }, minXp: 0, get look() { return petText().smallBody; } },
  { level: 2, get stage() { return petText().stageTwo; }, get shortStage() { return petText().shortStageTwo; }, minXp: 400, get look() { return petText().paperCrown; } },
  { level: 3, get stage() { return petText().stageThree; }, get shortStage() { return petText().shortStageThree; }, minXp: 1600, get look() { return petText().headband; } },
  { level: 4, get stage() { return petText().stageFour; }, get shortStage() { return petText().shortStageFour; }, minXp: 4800, get look() { return petText().silverCrown; } },
  { level: 5, get stage() { return petText().stageFive; }, get shortStage() { return petText().shortStageFive; }, minXp: 12000, get look() { return petText().goldCrown; } },
];

/** Shown in the preview until the real growth read arrives. */
const PLACEHOLDER_GROWTH: PetGrowthInfo = {
  xp: 0,
  level: 1,
  get stage() { return petText().stageOne; },
  levelStartXp: 0,
  nextLevelXp: 400,
  activeDays: 0,
  currentStreak: 0,
  longestStreak: 0,
  todayXp: 0,
};

function Row({ title, hint, children }: { title: string; hint?: ReactNode; children: ReactNode }) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-x-6 gap-y-2 border-b border-line/60 py-3.5 last:border-0">
      <div className="min-w-0 flex-1 basis-56">
        <div className="text-[13px] font-medium text-ink">{title}</div>
        {hint && <div className="mt-0.5 text-xs leading-5 text-ink-3">{hint}</div>}
      </div>
      <div className="flex shrink-0 items-center gap-2">{children}</div>
    </div>
  );
}

export function Pet() {
  const { status } = useStatus();
  const [imported, setImported] = useState<ImportedPack[]>([]);
  const [importOpen, setImportOpen] = useState(false);
  const catalog = useMemo(() => [...getPetCatalog(), ...imported.map((pack) => importedCharacter(pack))], [imported]);
  const showAttribution = useMemo(() => hasOfficialCharacters(catalog), [catalog]);

  // Settings load on their own so a slow growth read never blocks the switches.
  const { settings, apply, reload, accept } = usePetSettings();
  const [growth, setGrowth] = useState<PetGrowthInfo | null>(null);
  const [snapshot, setSnapshot] = useState<PetSnapshot | null>(null);
  const [liveStatus, setLiveStatus] = useState<PetLiveStatus | null>(null);
  const [liveTrusted, setLiveTrusted] = useState(false);
  const [hookRevision, setHookRevision] = useState(0);
  const [notifStatus, setNotifStatus] = useState<PetNotificationStatus | null>(null);
  const [previewLevel, setPreviewLevel] = useState<PetLevel | null>(null);
  const [actionsInFlight, setActionsInFlight] = useState(0);
  const [hookBusy, setHookBusy] = useState<HookClient | null>(null);
  const [taskBusy, setTaskBusy] = useState<string | null>(null);
  const [notifBusy, setNotifBusy] = useState(false);
  const [liveNotice, setLiveNotice] = useNotice(null);
  const [liveError, setLiveError] = useNotice(null);
  const [error, setError] = useNotice(null);
  const [positionResetNote, setPositionResetNote] = useNotice(null);
  const [confirmResetGrowth, setConfirmResetGrowth] = useState(false);
  const [pendingDelete, setPendingDelete] = useState<PetCharacter | null>(null);
  const [deleteError, setDeleteError] = useNotice(null);
  const liveStatusSeqRef = useRef(0);
  const actionBusy = actionsInFlight > 0;
  const runAction = useCallback(async (action: () => Promise<void>) => {
    setActionsInFlight((n) => n + 1);
    try {
      await action();
    } finally {
      setActionsInFlight((n) => n - 1);
    }
  }, []);

  useEffect(() => {
    if (!isTauri()) return;
    let alive = true;
    void importedPetCatalog().then((packs) => {
      if (alive) setImported((current) => {
        const known = new Set(current.map((pack) => pack.key));
        return [...current, ...packs.filter((pack) => !known.has(pack.key))];
      });
    }).catch((reason) => { if (alive) setError(() => petImportError(reason)); });
    return () => { alive = false; };
  }, []);

  const loadLiveStatus = useCallback(async () => {
    // Hiding still supersedes in-flight replies. Defer all reads until visible.
    const seq = ++liveStatusSeqRef.current;
    if (document.hidden) return;
    // A slow notification permission check must not delay revoking stale approvals.
    void app.petNotificationStatus().then((next) => {
      if (seq === liveStatusSeqRef.current) setNotifStatus(next);
    }).catch(() => undefined);
    try {
      const next = await app.petLiveStatus();
      if (seq !== liveStatusSeqRef.current) return;
      setLiveStatus(next);
      setLiveTrusted(true);
    } catch {
      if (seq === liveStatusSeqRef.current) setLiveTrusted(false);
    }
  }, []);

  const loadGrowth = useCallback(async () => {
    setError(null);
    try {
      const [nextGrowth, nextSnapshot] = await Promise.all([
        app.petGrowth(),
        app.petSnapshot().catch(() => null),
      ]);
      setGrowth(nextGrowth);
      if (nextSnapshot) setSnapshot(nextSnapshot);
    } catch (reason) {
      setError(() => errorMessage(reason));
    }
  }, []);

  const loadAll = useCallback(async () => {
    setError(null);
    await Promise.all([
      reload().catch((reason) => setError(() => errorMessage(reason))),
      loadGrowth(),
    ]);
  }, [reload, loadGrowth]);

  useEffect(() => {
    void loadGrowth();
  }, [loadGrowth]);

  // Tray/menu changes, Hook repairs and returning to the page all require a
  // fresh read before cached approvals can start their visible cooldown again.
  useLayoutEffect(() => {
    if (!settings) return;
    const invalidate = () => {
      setLiveTrusted(false);
      void loadLiveStatus();
    };
    invalidate();
    document.addEventListener("visibilitychange", invalidate);
    return () => document.removeEventListener("visibilitychange", invalidate);
  }, [
    settings?.enabled, settings?.clickThrough, settings?.t3LiveEnabled,
    settings?.hookClaudeEnabled, settings?.hookCodexEnabled, settings?.hookQoderEnabled,
    settings?.inlineApprovalEnabled, hookRevision, loadLiveStatus,
  ]);

  const anyLiveEnabled = Boolean(
    settings?.t3LiveEnabled ||
    settings?.hookClaudeEnabled ||
    settings?.hookCodexEnabled ||
    settings?.hookQoderEnabled,
  );

  useEffect(() => {
    if (!anyLiveEnabled) return;
    const id = window.setInterval(() => void loadLiveStatus(), 5_000);
    return () => clearInterval(id);
  }, [anyLiveEnabled, loadLiveStatus]);

  useEffect(() => {
    if (!liveNotice) return;
    const id = window.setTimeout(() => setLiveNotice(null), 4_000);
    return () => clearTimeout(id);
  }, [liveNotice]);

  const applyPatch = useCallback((patch: PetSettingsPatch) => runAction(async () => {
    setError(null);
    try {
      await apply(patch);
      if (patch.resetPosition) {
        setPositionResetNote(() => petText().positionReset);
      }
      if (patch.doneMinDurationSecs !== undefined || patch.systemNotificationMode !== undefined) {
        void loadLiveStatus();
      }
    } catch (reason) {
      setError(() => errorMessage(reason));
    }
  }), [apply, loadLiveStatus, runAction]);

  const hookClientName = (client: HookClient): string =>
    client === "claude"
      ? petText().liveHookClaudeTitle
      : client === "codex"
        ? petText().liveHookCodexTitle
        : petText().liveHookQoderTitle;

  const handleHookAction = useCallback((client: HookClient, action: "install" | "uninstall" | "repair") => runAction(async () => {
    const hadAnyHookBefore = Boolean(
      settings?.hookClaudeEnabled || settings?.hookCodexEnabled || settings?.hookQoderEnabled,
    );
    setHookBusy(client);
    setLiveError(null);
    setLiveNotice(null);
    try {
      let next = action === "install"
        ? await app.petHookInstall(client)
        : action === "uninstall"
          ? await app.petHookUninstall(client)
          : await app.petHookRepair(client);
      setHookRevision((n) => n + 1);
      // Defense in depth: never carry stale inlineApprovalEnabled across 0-hook states.
      const remainingHooks = next.hookClaudeEnabled || next.hookCodexEnabled || next.hookQoderEnabled;
      if (
        (action === "uninstall" && !remainingHooks && next.inlineApprovalEnabled) ||
        (action === "install" && !hadAnyHookBefore && next.inlineApprovalEnabled)
      ) {
        next = await app.setPetSettings({ inlineApprovalEnabled: false });
      }
      accept(next);
      setLiveStatus((prev) => prev
        ? {
          ...prev,
          hooks: {
            ...prev.hooks,
            [client]: action === "uninstall" ? "notInstalled" : "installed",
            inlineApprovalEnabled: next.inlineApprovalEnabled,
          },
        }
        : prev);
      const name = hookClientName(client);
      if (action === "install") setLiveNotice(() => petText().hookInstalledNotice({ name }));
      else if (action === "uninstall") setLiveNotice(() => petText().hookUninstalledNotice({ name }));
      else setLiveNotice(() => petText().hookRepairedNotice({ name }));
    } catch (reason) {
      setLiveError(() => errorMessage(reason));
      await loadLiveStatus();
    } finally {
      setHookBusy(null);
    }
  }), [accept, loadLiveStatus, runAction, settings]);

  const handleSoundTest = useCallback(async () => {
    setLiveError(null);
    try {
      const ok = await app.petSoundTest("done");
      setLiveNotice(() => (ok ? petText().soundPlayed : petText().soundUnavailable));
    } catch (reason) {
      setLiveError(() => errorMessage(reason));
    }
  }, []);

  const handleNotificationTest = useCallback(async () => {
    if (notifBusy) return;
    setNotifBusy(true);
    setLiveError(null);
    try {
      const result = await app.petNotificationTest();
      if (result.status === "sent") setLiveNotice(() => petText().notifySent);
      else if (result.status === "denied") setLiveError(() => petText().notifyDeniedMsg);
      else setLiveError(() => petText().notifyUnavailableMsg);
      await loadLiveStatus();
    } catch (reason) {
      setLiveError(() => errorMessage(reason));
    } finally {
      setNotifBusy(false);
    }
  }, [loadLiveStatus, notifBusy]);

  const handleOpenNotificationSettings = useCallback(async () => {
    if (notifBusy) return;
    setNotifBusy(true);
    setLiveError(null);
    try {
      const ok = await app.petOpenNotificationSettings();
      if (!ok) setLiveError(() => petText().notifySettingsUnavailable);
    } catch (reason) {
      setLiveError(() => errorMessage(reason));
    } finally {
      setNotifBusy(false);
    }
  }, [notifBusy]);

  const handleLiveTaskAction = useCallback(async (
    opKey: string,
    fn: () => Promise<boolean>,
  ) => {
    if (taskBusy !== null) return;
    setTaskBusy(opKey);
    setLiveError(null);
    setLiveNotice(null);
    try {
      const ok = await fn();
      if (ok) {
        setLiveNotice(() => petText().liveTaskActionSent);
      } else {
        setLiveError(() => petText().liveTaskActionStale);
      }
      await loadLiveStatus();
    } catch (reason) {
      setLiveError(() => errorMessage(reason));
      await loadLiveStatus();
    } finally {
      setTaskBusy(null);
    }
  }, [loadLiveStatus, taskBusy]);

  useEffect(() => {
    if (!positionResetNote) return;
    const id = window.setTimeout(() => setPositionResetNote(null), 3000);
    return () => clearTimeout(id);
  }, [positionResetNote]);

  const confirmGrowthReset = () => runAction(async () => {
    setError(null);
    try {
      const next = await app.resetPetGrowth();
      setGrowth(next);
      setConfirmResetGrowth(false);
    } catch (reason) {
      setError(() => errorMessage(reason));
    }
  });

  const confirmDelete = () => runAction(async () => {
    const target = pendingDelete;
    if (!target || actionBusy) return;
    setDeleteError(null);
    try {
      const next = await deleteImportedPet(target.id);
      setImported((current) => current.filter((pack) => pack.key !== target.id));
      accept(next);
      setPendingDelete(null);
      setDeleteError(null);
    } catch (reason) {
      setDeleteError(() => petImportError(reason, petText().deleteFailed));
    }
  });

  const sourceGrowth = growth ?? PLACEHOLDER_GROWTH;
  const shownGrowth = { ...sourceGrowth, stage: LEVEL_MILESTONES[sourceGrowth.level - 1]!.stage };
  const previewMilestone = LEVEL_MILESTONES.find(({ level }) => level === previewLevel);
  const previewGrowth = previewMilestone
    ? { ...shownGrowth, level: previewMilestone.level, stage: previewMilestone.stage }
    : shownGrowth;

  if (!settings) {
    return (
      <div className="space-y-[var(--stack-space)]" data-testid="pet-page">
        {error ? (
          <Card>
            <div role="alert" className="flex flex-wrap items-center justify-between gap-3 py-2 text-sm text-bad">
              <span>{error}</span>
              <Button size="sm" onClick={() => void loadAll()}>{petText().retry}</Button>
            </div>
          </Card>
        ) : (
          <div className="grid grid-cols-1 gap-[var(--grid-gap)] min-[1100px]:grid-cols-2">
            <Skeleton className="h-[340px] rounded-[var(--radius-card)]" />
            <Skeleton className="h-[340px] rounded-[var(--radius-card)]" />
          </div>
        )}
      </div>
    );
  }

  const activeCharacter = resolvePetCharacter(settings.character, catalog);
  const fellBack = settings.character !== activeCharacter.id;
  const isMac = status?.platform === "macos";

  return (
    <div className="space-y-[var(--stack-space)]" data-testid="pet-page">
      <p className="max-w-3xl text-xs leading-5 text-ink-3">{petText().introduction}</p>

      {error && (
        <p role="alert" className="rounded-[var(--radius-control)] border border-bad/30 bg-bad/10 px-3 py-2 text-xs text-bad">
          {error}
        </p>
      )}

      <div className="grid grid-cols-1 gap-[var(--grid-gap)] min-[1100px]:grid-cols-[minmax(0,1.08fr)_minmax(0,1fr)]">
        <Card
          title={petText().floating}
          subtitle={petText().floatingHint}
          action={
            <div className="flex items-center gap-2">
              <Badge tone={settings.enabled ? "good" : "neutral"}>
                {settings.enabled ? petText().enabled : petText().disabled}
              </Badge>
              <Switch
                label={petText().showFloating}
                checked={settings.enabled}
                disabled={actionBusy}
                onChange={(enabled) => void applyPatch({ enabled })}
              />
            </div>
          }
          bodyClassName="flex flex-col pt-2"
        >
          <div className="mb-3 text-xs text-ink-3">{petText().showHint}</div>
          {SHOW_STAGE_PREVIEW && (
            <fieldset className="mb-3 flex min-w-0 flex-wrap gap-1.5" data-testid="pet-growth-preview">
              <legend className="mb-1.5 text-xs font-medium text-ink">{petText().previewStages}</legend>
              {LEVEL_MILESTONES.map(({ level, stage, shortStage, look }) => (
                <Button
                  key={level}
                  size="sm"
                  variant={previewLevel === level ? "primary" : "outline"}
                  aria-pressed={previewLevel === level}
                  aria-label={petText().stageOption({ level, stage, look })}
                  data-testid={"pet-stage-option-" + level}
                  onClick={() => setPreviewLevel(level)}
                >
                  Lv.{level} {shortStage}
                </Button>
              ))}
              <Button
                size="sm"
                variant="ghost"
                aria-pressed={previewLevel === null}
                onClick={() => setPreviewLevel(null)}
              >{petText().currentLevel}</Button>
            </fieldset>
          )}
          <PreviewStage
            character={activeCharacter}
            level={previewGrowth.level}
            stageName={previewGrowth.stage}
            growthDecorations={settings.growthDecorations !== false}
            bubblesEnabled={settings.bubbles}
            snapshot={snapshot}
            growth={previewGrowth}
          />
        </Card>

        {growth ? (
          <GrowthCard growth={growth} />
        ) : (
          <Skeleton className="h-[340px] rounded-[var(--radius-card)]" />
        )}
      </div>

      <Card
        title={petText().gallery}
        subtitle={petText().galleryHint}
        action={isTauri() && <Button size="sm" disabled={actionBusy} onClick={() => setImportOpen(true)}>{petText().importZip}</Button>}
        bodyClassName="pt-2"
      >
        {fellBack && (
          <p className="mb-3 rounded-[var(--radius-control)] border border-line bg-surface-2 px-3 py-2 text-xs text-ink-2">{petText().fallback({ character: settings.character, name: activeCharacter.name })}</p>
        )}
        <div
          role="radiogroup"
          aria-label={petText().chooseCharacter}
          data-testid="pet-gallery"
          className="grid grid-cols-2 gap-3 min-[1100px]:grid-cols-4"
        >
          {catalog.map((item) => {
            const selected = item.id === activeCharacter.id;
            const isCustom = item.source === "custom";
            const customLabel = item.name.trim() || petText().customCharacter;
            return (
              <div key={item.id} className="relative flex min-w-0">
                <button
                  type="button"
                  role="radio"
                  aria-checked={selected}
                  data-pet-character={item.id}
                  disabled={actionBusy}
                  aria-label={isCustom ? customLabel : undefined}
                  onClick={() => void applyPatch({ character: item.id })}
                  className={cn(
                    "flex w-full min-w-0 flex-col rounded-[var(--radius-control)] border bg-surface p-3 text-left transition-colors",
                    selected ? "border-primary ring-1 ring-primary" : "border-line hover:bg-surface-2/80",
                  )}
                >
                  <div className="flex h-24 w-full items-center justify-center rounded-[var(--radius-small)] bg-surface-2/70">
                    {item.thumbnailUrl
                      ? <img src={item.thumbnailUrl} width={72} height={78} alt="" className="h-[78px] w-[72px]" />
                      : <PetThumb character={item} />}
                  </div>
                  <div className="mt-2.5 flex items-center justify-between gap-1.5">
                    <span title={item.name} className="line-clamp-1 min-h-5 min-w-0 whitespace-pre-wrap break-words text-[13px] font-medium text-ink">{item.name}</span>
                    {selected && <Check className="h-3.5 w-3.5 shrink-0 text-primary" aria-hidden />}
                  </div>
                  <div title={item.subtitle} className="mt-0.5 line-clamp-1 min-h-4 whitespace-pre-wrap break-words text-[11px] text-ink-3">{item.subtitle}</div>
                  <div className={cn("mt-2 flex flex-wrap items-center gap-1", isCustom && "pr-8")}>
                    <Badge tone={item.source === "own" ? "primary" : "neutral"}>
                      {isCustom ? petText().custom : item.source === "own" ? petText().original : item.attribution?.kind === "upstream" ? petText().official : petText().tribute}
                    </Badge>
                    {item.placeholder && <Badge tone="neutral">{petText().placeholder}</Badge>}
                  </div>
                </button>
                {isCustom && (
                  <button
                    type="button"
                    disabled={actionBusy}
                    aria-label={petText().deleteNamed({ customLabel })}
                    title={petText().deleteCustom}
                    data-pet-delete={item.id}
                    onClick={() => {
                      setDeleteError(null);
                      setPendingDelete(item);
                    }}
                    className="absolute right-2 bottom-2 inline-flex h-7 w-7 items-center justify-center rounded-[var(--radius-small)] text-ink-3 transition-colors hover:bg-bad/10 hover:text-bad focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-primary disabled:pointer-events-none disabled:opacity-50"
                  >
                    <Trash2 className="h-3.5 w-3.5" aria-hidden />
                  </button>
                )}
              </div>
            );
          })}
        </div>
        <p data-testid="pet-attribution" className="mt-3 text-xs leading-5 text-ink-3">
          {showAttribution
            ? officialAttributionText()
            : petText().originalsOnly}
        </p>
      </Card>

      <LiveButlerCard
        settings={settings}
        liveStatus={liveStatus}
        liveTrusted={liveTrusted}
        notifStatus={notifStatus}
        isMac={isMac}
        busy={actionBusy}
        hookBusy={hookBusy}
        taskBusy={taskBusy}
        notifBusy={notifBusy}
        notice={liveNotice}
        error={liveError}
        onPatch={(patch) => void applyPatch(patch)}
        onRefresh={() => void loadLiveStatus()}
        onHookAction={(client, action) => void handleHookAction(client, action)}
        onSoundTest={() => void handleSoundTest()}
        onNotificationTest={() => void handleNotificationTest()}
        onOpenNotificationSettings={() => void handleOpenNotificationSettings()}
        onTaskFocus={(taskId) => void handleLiveTaskAction(`focus:${taskId}`, () => app.petTaskFocus(taskId))}
        onTaskDismiss={(taskId) => void handleLiveTaskAction(`dismiss:${taskId}`, () => app.petTaskDismiss(taskId))}
        onTaskDecide={(taskId, requestId, decision) =>
          void handleLiveTaskAction(`${taskId}:${requestId}`, () => app.petTaskDecide(taskId, requestId, decision))
        }
      />

      <Card title={petText().interaction} bodyClassName="pt-1">
        <Row title={petText().size} hint={petText().sizeHint}>
          <Segmented
            label={petText().petSize}
            size="sm"
            value={settings.size}
            options={SIZES}
            onChange={(size) => void applyPatch({ size })}
          />
        </Row>
        <Row title={petText().idleActivity} hint={petText().idleHint}>
          <Segmented label={petText().idleActivity} size="sm" value={settings.idleLife ?? "normal"}
            options={[{key:"lively", label:petText().lively}, {key:"normal",label:petText().normal}, {key:"quiet",label:petText().quiet}]}
            onChange={(idleLife) => void applyPatch({idleLife})} />
        </Row>
        <Row title={petText().accessories} hint={petText().accessoriesHint}>
          <Switch label={petText().accessories} checked={settings.growthDecorations !== false} disabled={actionBusy}
            onChange={(growthDecorations) => void applyPatch({ growthDecorations })} />
        </Row>
        <Row title={petText().bubbles} hint={petText().bubblesHint}>
          <Switch
            label={petText().bubblesToggle}
            checked={settings.bubbles}
            disabled={actionBusy}
            onChange={(bubbles) => void applyPatch({ bubbles })}
          />
        </Row>
        <Row title={petText().notifyDone} hint={petText().notifyHint}>
          <Switch
            label={petText().notifyDone}
            checked={settings.agentDoneReminder}
            disabled={actionBusy}
            onChange={(agentDoneReminder) => void applyPatch({ agentDoneReminder })}
          />
        </Row>
        <Row title={petText().hoverCard} hint={petText().hoverHint}>
          <Switch
            label={petText().hoverCard}
            checked={settings.hoverCard}
            disabled={actionBusy}
            onChange={(hoverCard) => void applyPatch({ hoverCard })}
          />
        </Row>
        <Row
          title={petText().clickThrough}
          hint={petText().clickThroughHint}
        >
          <Switch
            label={petText().clickThrough}
            checked={settings.clickThrough}
            disabled={actionBusy}
            onChange={(clickThrough) => void applyPatch({ clickThrough })}
          />
        </Row>
        {isMac && (
          <Row
            title={petText().allSpaces}
            hint={petText().allSpacesHint}
          >
            <Switch
              label={petText().allSpaces}
              checked={settings.macAllSpaces}
              disabled={actionBusy}
              onChange={(macAllSpaces) => void applyPatch({ macAllSpaces })}
            />
          </Row>
        )}
        <Row
          title={petText().resetPosition}
          hint={petText().resetPositionHint}
        >
          {positionResetNote && (
            <span role="status" className="text-xs text-good">{positionResetNote}</span>
          )}
          <Button
            size="sm"
            disabled={actionBusy}
            onClick={() => void applyPatch({ resetPosition: true })}
          >
            <RotateCcw className="h-3.5 w-3.5" aria-hidden />{petText().resetPosition}</Button>
        </Row>
        <Row
          title={petText().resetGrowth}
          hint={petText().resetGrowthHint}
        >
          <Button
            size="sm"
            variant="danger"
            disabled={actionBusy}
            onClick={() => setConfirmResetGrowth(true)}
          >{petText().resetGrowth}</Button>
        </Row>
      </Card>

      {importOpen && <PetImportDialog
        onClose={() => setImportOpen(false)}
        onImported={(pack, next) => {
          setImported((current) => current.some(({ key }) => key === pack.key) ? current : [...current, pack]);
          accept(next);
          setImportOpen(false);
        }}
      />}

      <Dialog
        open={Boolean(pendingDelete)}
        onOpenChange={(open) => {
          if (!actionBusy && !open) {
            setPendingDelete(null);
            setDeleteError(null);
          }
        }}
        title={petText().deleteTitle}
      >
        <p className="text-[13px] leading-6 text-ink-2">{petText().deleteMessage({ character: <span data-testid="delete-pet-name" className="whitespace-pre-wrap break-words font-medium text-ink">{pendingDelete?.name.trim() || petText().customCharacter}</span> })}</p>
        {pendingDelete && pendingDelete.id === activeCharacter.id && (
          <p className="mt-2.5 rounded-[var(--radius-control)] border border-line bg-surface-2/80 px-3 py-2 text-xs leading-5 text-ink-2">{petText().deleteActiveHint}</p>
        )}
        {deleteError && (
          <p role="alert" className="mt-3 text-xs leading-5 text-bad">{deleteError}</p>
        )}
        <div className="mt-5 flex justify-end gap-2">
          <Button
            onClick={() => {
              setPendingDelete(null);
              setDeleteError(null);
            }}
            disabled={actionBusy}
          >{petText().cancel}</Button>
          <Button variant="danger" disabled={actionBusy} onClick={() => void confirmDelete()}>
            {actionBusy ? petText().deleting : petText().confirmDelete}
          </Button>
        </div>
      </Dialog>

      <Dialog
        open={confirmResetGrowth}
        onOpenChange={(open) => { if (!actionBusy) setConfirmResetGrowth(open); }}
        title={petText().resetTitle}
      >
        <p className="text-[13px] leading-6 text-ink-2">{petText().resetHint}</p>
        <div className="mt-5 flex justify-end gap-2">
          <Button onClick={() => setConfirmResetGrowth(false)} disabled={actionBusy}>{petText().cancel}</Button>
          <Button variant="danger" disabled={actionBusy} onClick={() => void confirmGrowthReset()}>
            {actionBusy ? petText().resetting : petText().confirmReset}
          </Button>
        </div>
      </Dialog>
    </div>
  );
}

function PreviewStage({
  character,
  level,
  stageName,
  bubblesEnabled,
  growthDecorations,
  snapshot,
  growth,
}: {
  character: PetCharacter;
  level: PetLevel;
  stageName: string;
  bubblesEnabled: boolean;
  growthDecorations: boolean;
  snapshot: PetSnapshot | null;
  growth: PetGrowthInfo;
}) {
  // A new request also replays an already-selected one-shot.
  const [selection, select] = useState({ option: SITTING });
  const { option } = selection;
  const previewState = option.state ?? "idle";
  const previewLivePose = option.livePose ?? null;
  const previewLiveCounts: PetLiveCounts | undefined = previewLivePose === "waiting"
    ? { waiting: 1, error: 0, running: 0, total: 1 }
    : previewLivePose === "error"
      ? { waiting: 0, error: 1, running: 0, total: 1 }
      : undefined;
  const activity = option.activity;
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const schedulerRef = useRef<PetScheduler | null>(null);
  const imageRef = useRef<HTMLImageElement | null>(null);
  const crownedRef = useRef(false);
  const headRef = useRef<HeadPainter>(undefined);
  const decorated = growthDecorations && level > 1;
  const spriteUrl = petSpriteUrl(character, growthDecorations ? level : 1);
  const paintCenterRef = useRef<SpriteCenter | undefined>(undefined);
  const specRef = useRef<AtlasSpec>(detectAtlasSpec(character));
  const tapIndexRef = useRef(0);
  const bubbleTimerRef = useRef<number | null>(null);
  const [noticeVisible, setNoticeVisible] = useState(false);
  const [bubble, setBubble] = useNotice(null);

  const previewSnapshot = useMemo<PetSnapshot>(
    () => ({
      character: character.id,
      size: "medium",
      clickThrough: false,
      bubbles: bubblesEnabled,
      hoverCard: true,
      state: previewState,
      oneShot: previewState === "celebrating" ? "levelUp" : null,
      badges: {
        quotaWarn: previewState === "exhausted",
        offline: previewState === "attention",
        paused: previewState === "paused",
      },
      // Never invent usage: without a live snapshot the preview says "—".
      today: snapshot?.today ?? { totalTokens: null, scope: "local" },
      quota: snapshot?.quota ?? null,
      growth: {
        xp: growth.xp,
        level: growth.level,
        stage: stageName,
        levelStartXp: growth.levelStartXp,
        nextLevelXp: growth.nextLevelXp,
        activeDays: growth.activeDays,
        currentStreak: growth.currentStreak,
        longestStreak: growth.longestStreak,
        todayXp: growth.todayXp,
      },
      generatedAt: snapshot?.generatedAt ?? "2026-11-28T00:00:00Z",
    }),
    [character.id, bubblesEnabled, previewState, snapshot, growth, stageName],
  );

  const drawFrame = useCallback(
    (row: number, col: number, sparkle: boolean, pose?: ActivityPose) => {
      const canvas = canvasRef.current;
      if (!canvas) return;
      const ctx = canvas.getContext("2d");
      if (!ctx) return;
      const cssW = 156;
      const cssH = 184;
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      if (canvas.width !== cssW * dpr || canvas.height !== cssH * dpr) {
        canvas.width = cssW * dpr;
        canvas.height = cssH * dpr;
      }
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      drawPetFrame({
        ctx,
        width: cssW,
        height: cssH,
        image: imageRef.current,
        character,
        spec: specRef.current,
        row,
        col,
        state: previewState,
        livePose: previewLivePose,
        liveCounts: previewLiveCounts,
        level,
        head: headRef.current, growthDecorations,
        reducedMotion: window.matchMedia("(prefers-reduced-motion: reduce)").matches,
        badges: previewSnapshot.badges,
        sparkle, pose, hasActivity: Boolean(activity),
        previewCenter: paintCenterRef.current ?? { x: 0.5, y: 0.56 },
        characterHeightRatio: 0.66,
      });
      canvas.dataset.previewProp = pose?.prop ?? "";
      canvas.dataset.previewLivePose = previewLivePose ?? "";
      canvas.dataset.previewRow = String(row);
      canvas.dataset.previewCol = String(col);
      canvas.dataset.previewLoaded = String(imageRef.current !== null);
      canvas.dataset.previewCrowned = String(crownedRef.current);
    },
    [character, level, growthDecorations, previewSnapshot.badges, previewState, previewLivePose, previewLiveCounts, activity],
  );

  const drawRef = useRef(drawFrame);
  drawRef.current = drawFrame;

  useEffect(() => { tapIndexRef.current = 0; }, [character.id]);

  useEffect(() => {
    let alive = true;
    specRef.current = detectAtlasSpec(character);
    imageRef.current = null;
    crownedRef.current = false;
    headRef.current = undefined;
    paintCenterRef.current = undefined;
    // The canvas still shows the previous look until the new one loads and draws.
    if (canvasRef.current) canvasRef.current.dataset.previewLoaded = "false";
    const load = character.source === "custom"
      ? importedPetSprite(character.id).then(({ spriteUrl, headAnchors }) =>
          loadPetLook({ ...character, headAnchors, spritesheetUrl: spriteUrl }, spriteUrl, decorated))
      : loadPetLook(character, spriteUrl, decorated);
    void load.then(({ image, crowned, head }) => {
      if (!alive || !image) return;
      imageRef.current = image;
      crownedRef.current = crowned;
      headRef.current = head;
      specRef.current = detectAtlasSpec(character, image.naturalWidth, image.naturalHeight);
      paintCenterRef.current = measurePreviewCenter(image, specRef.current);
      schedulerRef.current?.redraw();
    }).catch(() => undefined);
    return () => { alive = false; };
  }, [character, spriteUrl, decorated]);

  useEffect(() => {
    const scheduler = createPetScheduler({
      onFrame: (frame) => drawRef.current(frame.row, frame.col, frame.sparkle, frame.pose),
    });
    schedulerRef.current = scheduler;
    const mq = typeof matchMedia === "function" ? matchMedia("(prefers-reduced-motion: reduce)") : null;
    const syncEnv = () => scheduler.setEnvironment({ hidden: document.hidden, reducedMotion: Boolean(mq?.matches) });
    syncEnv();
    document.addEventListener("visibilitychange", syncEnv);
    mq?.addEventListener("change", syncEnv);
    const { activity, notice, state = "idle", livePose = null } = selection.option;
    prepareActivityProps(specRef.current, livePose ? null : activity, () => scheduler.redraw());
    scheduler.setState(state, specRef.current, {
      activity, livePose, restartActivity: true, sparkle: state === "celebrating", retriggerBurst: true,
    });
    setBubble(null);
    setNoticeVisible(Boolean(notice));
    let noticeTimer: number | undefined;
    if (notice) {
      scheduler.setNoticeWave(3000);
      noticeTimer = window.setTimeout(() => setNoticeVisible(false), 8000);
    }
    return () => {
      clearTimeout(noticeTimer);
      document.removeEventListener("visibilitychange", syncEnv);
      mq?.removeEventListener("change", syncEnv);
      scheduler.dispose();
      schedulerRef.current = null;
    };
  }, [selection, character, level]);

  useEffect(() => {
    if (!bubblesEnabled) setBubble(null);
    return () => {
      if (bubbleTimerRef.current !== null) {
        clearTimeout(bubbleTimerRef.current);
        bubbleTimerRef.current = null;
      }
    };
  }, [bubblesEnabled]);

  const handleStageTap = (requestedIndex?: number) => {
    const index = requestedIndex ?? tapIndexRef.current;
    if (requestedIndex !== undefined) {
      // An explicit tryout can interrupt even a notice or celebration. Canvas
      // taps keep the desktop scheduler’s normal priority and rotation.
      schedulerRef.current?.setNoticeWave(0);
      schedulerRef.current?.setState(previewState, specRef.current, { activity, livePose: previewLivePose });
      setNoticeVisible(false);
    }
    if (!schedulerRef.current?.triggerTapReaction(index, { force: requestedIndex !== undefined })) return;
    tapIndexRef.current = nextTapIndex(index, specRef.current.tapClips?.length);
    if (!bubblesEnabled) return;
    setBubble(() => tapSentence(previewSnapshot, index));
    if (bubbleTimerRef.current !== null) clearTimeout(bubbleTimerRef.current);
    bubbleTimerRef.current = window.setTimeout(() => {
      bubbleTimerRef.current = null;
      setBubble(null);
    }, BUBBLE_DURATION_MS);
  };

  const tapLabels = character.tapClips?.length ? character.tapClips.map(clip => clip.label) : character.id === "codex" ? codeyTapLabels() : defaultTapLabels();
  const visibleBubble = noticeVisible ? noticeExample() : bubble ?? (option.sampleBubble ? option.sampleBubble() : null);

  return (
    <div className="flex flex-1 flex-col gap-3">
      <div
        className="relative grid min-h-[202px] flex-1 place-items-center rounded-[var(--radius-control)] border border-line bg-surface-2/60"
        data-testid="pet-preview-stage"
      >
        {visibleBubble && (
          <div
            role="status"
            data-testid="pet-stage-bubble"
            className="pointer-events-none absolute inset-x-2 top-2 z-10 mx-auto w-fit max-w-56 rounded-[var(--radius-small)] border border-line bg-raised px-2 py-1 text-center text-[11px] leading-4 text-ink shadow-sm"
          >
            {visibleBubble}
          </div>
        )}
        <button
          type="button"
          onClick={() => handleStageTap()}
          aria-label={petText().tapPreview}
          className="rounded-[var(--radius-small)] focus-visible:outline-2"
        >
          <canvas
            ref={canvasRef}
            width={156}
            height={184}
            data-testid="pet-preview-canvas"
            data-preview-state={previewState}
            data-preview-character={character.id}
            data-preview-level={String(level)}
            className="block h-[184px] w-[156px]"
          />
        </button>
      </div>

      <div className="flex min-w-0 flex-col gap-3">
        <div>
          <div className="flex flex-wrap items-center gap-2">
            <span className="min-w-0 max-w-full whitespace-pre-wrap break-words text-sm font-semibold text-ink">{character.name}</span>
            <Badge tone="primary">Lv.{level} · {stageName}</Badge>
          </div>
          <p aria-live="polite" data-testid="pet-preview-hint" className="mt-1 text-xs leading-5 text-ink-2">
            <strong className="mr-2 text-ink">{option.label}</strong>{option.hint}
          </p>
        </div>

        <fieldset className="min-w-0 border-t border-line pt-2.5">
          <legend className="pr-2 text-xs font-semibold text-ink">{petText().actionPreview}</legend>
          <div className="grid grid-cols-[auto_minmax(0,1fr)] items-baseline gap-x-3 gap-y-2.5">
            {PREVIEW_GROUPS.map(({ label, options }) => (
              <Fragment key={label}>
                <span id={`pet-preview-${label}`} className="text-xs text-ink-2">{label}</span>
                <div role="group" aria-labelledby={`pet-preview-${label}`} className="flex flex-wrap gap-1.5">
                  {options.map(item => (
                    <Button
                      key={item.label}
                      size="sm"
                      aria-pressed={option === item}
                      variant={option === item ? "primary" : "outline"}
                      onClick={() => select({ option: item })}
                    >
                      {item.label}
                    </Button>
                  ))}
                </div>
              </Fragment>
            ))}
            <span id="pet-preview-tap" className="text-xs text-ink-2">{petText().tapGroup}</span>
            <div role="group" aria-labelledby="pet-preview-tap" className="flex flex-wrap gap-1.5">
              {tapLabels.map((label, index) => (
                <Button key={label} size="sm" variant="outline" onClick={() => handleStageTap(index)}>
                  {label}
                </Button>
              ))}
            </div>
          </div>
          <p className="mt-2.5 text-xs leading-5 text-ink-3">{petText().previewHint}</p>
        </fieldset>
      </div>
    </div>
  );
}

function GrowthCard({ growth }: { growth: PetGrowthInfo }) {
  const isMax = growth.nextLevelXp === null;
  const span = isMax ? 1 : Math.max(1, growth.nextLevelXp! - growth.levelStartXp);
  const progress = isMax ? 100 : Math.min(100, Math.max(0, Math.round(((growth.xp - growth.levelStartXp) / span) * 100)));
  const remaining = isMax ? 0 : Math.max(0, growth.nextLevelXp! - growth.xp);

  const rules = growth.rules;
  const dailyBase = rules?.attendanceXp ?? 100;
  const streakStep = rules?.streakStepXp ?? 10;
  const streakMax = rules?.streakCapXp ?? 50;
  const tokenTiers = rules?.tokenTiers ?? [
    { threshold: 1, xp: 50 },
    { threshold: 100_000, xp: 50 },
    { threshold: 1_000_000, xp: 75 },
  ];
  const tokenCap = tokenTiers.reduce((sum, tier) => sum + tier.xp, 0);
  const sessionXp = rules?.sessionXp ?? 5;
  const sessionCapPerDay = rules?.sessionCapPerDayXp ?? 25;
  const nonTokenCap = dailyBase + streakMax + sessionCapPerDay;

  return (
    <Card
      title={petText().growth}
      action={
        <Badge tone="primary" className="gap-1">
          <Sparkles className="h-3 w-3" aria-hidden />
          Lv.{growth.level} · {LEVEL_MILESTONES[growth.level - 1]!.stage}
        </Badge>
      }
      bodyClassName="pt-2 space-y-4"
    >
      <div data-testid="pet-growth-summary">
        <div className="flex items-baseline justify-between gap-2">
          <span className="num text-2xl font-semibold tracking-tight text-ink">
            {exact(growth.xp)} <span className="text-xs font-normal text-ink-3">XP</span>
          </span>
          <span className="num text-xs text-ink-3">
            {isMax
              ? petText().maxLevel
              : `${exact(growth.xp)} / ${exact(growth.nextLevelXp!)} XP`}
          </span>
        </div>
        <div
          role="progressbar"
          aria-label={petText().progress}
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={progress}
          className="mt-2 h-2 w-full overflow-hidden rounded-[var(--radius-small)] bg-surface-2"
        >
          <div className="h-full rounded-[var(--radius-small)] bg-primary" style={{ width: `${progress}%` }} />
        </div>
        <div className="mt-1.5 text-[11px] text-ink-3">
          {isMax
            ? petText().unlocked
            : petText().untilNext({ nextLevel: growth.level + 1, remainingXp: exact(remaining) })}
        </div>
      </div>

      <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-4 min-[1100px]:grid-cols-2">
        <StatTile label={petText().activeDays} value={petText().days({ count: growth.activeDays })} />
        <StatTile label={petText().currentStreak} value={petText().days({ count: growth.currentStreak })} />
        <StatTile label={petText().longestStreak} value={petText().days({ count: growth.longestStreak })} />
        <StatTile label={petText().todayXp} value={`+${exact(growth.todayXp)}`} />
      </div>

      <div className="rounded-[var(--radius-control)] border border-line/80 bg-surface-2/50 p-3">
        <div className="text-xs font-medium text-ink">{petText().growthRules}</div>
        <p className="mt-1 text-[11px] leading-5 text-ink-3">{petText().dailyCap({ nonTokenCap, tokenCap, totalCap: nonTokenCap + tokenCap })}</p>
        <ul className="mt-2 space-y-1 text-[11px] leading-5 text-ink-2">
          <li>{petText().attendance({ dailyBase })}</li>
          <li>{petText().streak({ streakStep, streakMax })}</li>
          <li>{petText().tokenTiers({ tokenTiers: tokenTiers.map(({ threshold, xp }) =>
              petText().tier({ threshold: petText().tierThreshold({ tokens: threshold }), xp }),
            ).join(formatText().listSeparator) })}</li>
          <li>{petText().sessionRule({ sessionXp, sessionCapPerDay })}</li>
        </ul>
        <div className="mt-2.5 flex flex-wrap gap-1.5">
          {LEVEL_MILESTONES.map((tier) => (
            <span
              key={tier.level}
              className={cn(
                "inline-flex items-center gap-1 rounded-[var(--radius-small)] border px-2 py-0.5 text-[11px]",
                tier.level === growth.level
                  ? "border-primary bg-primary-soft font-medium text-primary"
                  : tier.level < growth.level
                    ? "border-line bg-surface text-ink-2"
                    : "border-line/70 bg-surface/60 text-ink-3",
              )}
            >
              <span className="num">Lv.{tier.level}</span>
              <span>{tier.look}</span>
              <span className="num opacity-75">({exact(tier.minXp)})</span>
            </span>
          ))}
        </div>
      </div>
    </Card>
  );
}

function StatTile({ label, value }: { label: string; value: string }) {
  return (
    <div className="rounded-[var(--radius-control)] border border-line/80 bg-surface-2/50 px-3 py-2">
      <div className="text-[11px] text-ink-3">{label}</div>
      <div className="num mt-0.5 text-base font-semibold text-ink">{value}</div>
    </div>
  );
}

function formatLiveElapsed(secs: number): string {
  const s = Math.max(0, Math.floor(secs));
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m`;
  return `${Math.floor(m / 60)}h${m % 60}m`;
}

function hookBadge(status: HookClientStatus): { label: string; tone: "neutral" | "good" | "warn" | "bad" | "primary" } {
  const t = petText();
  switch (status) {
    case "connected":
      return { label: t.hookStatusConnected, tone: "good" };
    case "installed":
      return { label: t.hookStatusInstalled, tone: "primary" };
    case "installedPendingConfirmation":
      return { label: t.hookStatusPending, tone: "warn" };
    case "stalePath":
      return { label: t.hookStatusStale, tone: "warn" };
    case "invalidConfig":
      return { label: t.hookStatusInvalid, tone: "bad" };
    default:
      return { label: t.hookStatusNotInstalled, tone: "neutral" };
  }
}

function liveTaskPhaseInfo(phase: PetPublicLiveTask["phase"]): { label: string; tone: "neutral" | "good" | "warn" | "bad" | "primary" } {
  const t = petText();
  switch (phase) {
    case "waitingApproval":
      return { label: t.liveTaskPhaseWaitingApproval, tone: "warn" };
    case "waitingInput":
      return { label: t.liveTaskPhaseWaitingInput, tone: "warn" };
    case "error":
      return { label: t.liveTaskPhaseError, tone: "bad" };
    case "completed":
      return { label: t.liveTaskPhaseCompleted, tone: "good" };
    default:
      return { label: t.liveTaskPhaseRunning, tone: "primary" };
  }
}

const DASHBOARD_VISIBLE_ARM_MS = 400;

function ambiguousLiveApprovalIds(
  tasks: readonly PetPublicLiveTask[],
  rawTasks: readonly PetPublicLiveTask[],
  counts?: PetLiveCounts,
): Set<string> {
  const buckets = new Map<string, string[]>();
  const ambiguous = new Set<string>();
  const projectedWaiting = rawTasks.filter((t) => t.phase === "waitingApproval" || t.phase === "waitingInput").length;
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

function taskAllowedBySettings(task: PetPublicLiveTask, settings: PetSettings): boolean {
  if (!settings.enabled) return false;
  if (task.channel === "t3") return settings.t3LiveEnabled;
  if (task.tool === "claude") return settings.hookClaudeEnabled;
  if (task.tool === "codex") return settings.hookCodexEnabled;
  if (task.tool === "qoder") return settings.hookQoderEnabled;
  return false;
}

function LiveButlerCard({
  settings,
  liveStatus,
  liveTrusted,
  notifStatus,
  isMac,
  busy,
  hookBusy,
  taskBusy,
  notifBusy,
  notice,
  error,
  onPatch,
  onRefresh,
  onHookAction,
  onSoundTest,
  onNotificationTest,
  onOpenNotificationSettings,
  onTaskFocus,
  onTaskDismiss,
  onTaskDecide,
}: {
  settings: PetSettings;
  liveStatus: PetLiveStatus | null;
  liveTrusted: boolean;
  notifStatus: PetNotificationStatus | null;
  isMac: boolean;
  busy: boolean;
  hookBusy: HookClient | null;
  taskBusy: string | null;
  notifBusy: boolean;
  notice: string | null;
  error: string | null;
  onPatch: (patch: PetSettingsPatch) => void;
  onRefresh: () => void;
  onHookAction: (client: HookClient, action: "install" | "uninstall" | "repair") => void;
  onSoundTest: () => void;
  onNotificationTest: () => void;
  onOpenNotificationSettings: () => void;
  onTaskFocus: (taskId: string) => void;
  onTaskDismiss: (taskId: string) => void;
  onTaskDecide: (taskId: string, requestId: string, decision: PetTaskDecision) => void;
}) {
  const t = petText();
  const approvalSeenRef = useRef<Map<string, number>>(new Map());
  const pressedApprovalRef = useRef<string | null>(null);
  const [armTick, setArmTick] = useState(0);

  const hooks = liveStatus?.hooks;
  const resolveStatus = (client: HookClient): HookClientStatus => {
    const enabled = client === "claude"
      ? settings.hookClaudeEnabled
      : client === "codex"
        ? settings.hookCodexEnabled
        : settings.hookQoderEnabled;
    const cached = hooks?.[client];
    // Confirmed settings take precedence over stale installed/connected status if a refresh failed after uninstall.
    if (!enabled) {
      return cached === "invalidConfig" || cached === "stalePath" ? cached : "notInstalled";
    }
    if (cached && cached !== "notInstalled") return cached;
    return "installed";
  };

  const claudeStatus = resolveStatus("claude");
  const codexStatus = resolveStatus("codex");
  const qoderStatus = resolveStatus("qoder");
  const isInstalledStatus = (s: HookClientStatus) =>
    s === "installed" || s === "installedPendingConfirmation" || s === "connected" || s === "stalePath";
  const hasAnyHook = Boolean(
    (settings.hookClaudeEnabled && isInstalledStatus(claudeStatus)) ||
    (settings.hookCodexEnabled && isInstalledStatus(codexStatus)) ||
    (settings.hookQoderEnabled && isInstalledStatus(qoderStatus)),
  );

  const t3Info = (() => {
    const s = liveStatus?.t3;
    if (!s) return null;
    if (s.kind === "notFound") return { label: t.liveT3Missing, tone: "neutral" as const };
    if (s.running) {
      return settings.t3LiveEnabled
        ? { label: t.liveT3Running, tone: "good" as const }
        : { label: t.liveT3DetectedRunning, tone: "primary" as const };
    }
    return { label: t.liveT3Idle, tone: "neutral" as const };
  })();

  const hookRows: {
    client: HookClient;
    title: string;
    path: string;
    status: HookClientStatus;
    hint: string;
    extraHint?: string;
  }[] = [
    {
      client: "claude",
      title: t.liveHookClaudeTitle,
      path: t.liveHookClaudePath,
      status: claudeStatus,
      hint: t.liveHookClaudeHint,
    },
    {
      client: "codex",
      title: t.liveHookCodexTitle,
      path: t.liveHookCodexPath,
      status: codexStatus,
      hint: t.liveHookCodexHint,
      extraHint: codexStatus === "installedPendingConfirmation" ? t.liveHookCodexPendingHint : undefined,
    },
    {
      client: "qoder",
      title: t.liveHookQoderTitle,
      path: t.liveHookQoderPath,
      status: qoderStatus,
      hint: t.liveHookQoderHint,
      extraHint: (qoderStatus === "installed" || qoderStatus === "connected") ? t.liveHookQoderRestartHint : undefined,
    },
  ];

  const rawLiveTasks = liveStatus?.liveTasks ?? [];
  // Filter cached live tasks immediately against confirmed settings so a transient refresh
  // failure after disabling a channel never leaves stale tasks or clickable approvals.
  const liveTasks = useMemo(
    () => rawLiveTasks.filter((task) => taskAllowedBySettings(task, settings)),
    [rawLiveTasks, settings],
  );
  const ambiguousIds = useMemo(
    () => ambiguousLiveApprovalIds(liveTasks, rawLiveTasks, liveStatus?.liveCounts),
    [liveTasks, rawLiveTasks, liveStatus?.liveCounts],
  );
  const inlinePermitted = liveTrusted && hasAnyHook && settings.enabled && !settings.clickThrough && settings.inlineApprovalEnabled;
  const rowActionBusy = busy || taskBusy !== null;
  const eligibleApprovalKeysSignature = useMemo(
    () => rowActionBusy
      ? ""
      : liveTasks
        .filter((task) =>
          task.phase === "waitingApproval" &&
          task.approval &&
          inlinePermitted &&
          !task.approval.highRisk &&
          !ambiguousIds.has(task.id) &&
          task.approval.canInlineAllow &&
          task.approval.armed)
        .map((task) => `${task.id}:${task.approval!.requestId}`)
        .join("|"),
    [liveTasks, inlinePermitted, ambiguousIds, rowActionBusy],
  );

  // Record first-visible timestamp only when the page is visible, controls are not busy,
  // and the Allow button is eligible to arm (not ambiguous, inline permitted, backend armed).
  useEffect(() => {
    if (rowActionBusy || !inlinePermitted) {
      approvalSeenRef.current.clear();
      pressedApprovalRef.current = null;
      return;
    }
    const now = Date.now();
    const active = new Set(eligibleApprovalKeysSignature ? eligibleApprovalKeysSignature.split("|") : []);
    let earliest: number | null = null;
    for (const key of active) {
      let seen = approvalSeenRef.current.get(key);
      if (seen === undefined) {
        seen = now;
        approvalSeenRef.current.set(key, seen);
      }
      const rem = DASHBOARD_VISIBLE_ARM_MS - (now - seen);
      if (rem > 0 && (earliest === null || rem < earliest)) earliest = rem;
    }
    for (const key of [...approvalSeenRef.current.keys()]) {
      if (!active.has(key)) approvalSeenRef.current.delete(key);
    }
    if (earliest === null) return;
    const id = window.setTimeout(() => setArmTick((n) => n + 1), earliest);
    return () => clearTimeout(id);
  }, [eligibleApprovalKeysSignature, rowActionBusy, inlinePermitted, armTick]);

  const nowMs = Date.now();
  const notifDenied = notifStatus?.state === "denied";
  const notifUnavailable = notifStatus !== null && (!notifStatus.bundleReady || notifStatus.state === "unavailable");

  return (
    <Card
      data-testid="pet-live-card"
      title={t.liveTitle}
      subtitle={t.liveSubtitle}
      action={
        <div className="flex flex-wrap items-center gap-1.5">
          <Badge tone="primary">{t.liveOptInBadge}</Badge>
          <Button size="sm" variant="ghost" disabled={busy} onClick={onRefresh} aria-label={t.liveRefresh}>
            <RefreshCw className="h-3.5 w-3.5" aria-hidden />
            {t.liveRefresh}
          </Button>
        </div>
      }
      bodyClassName="pt-1"
    >
      {error && (
        <p role="alert" data-testid="pet-live-error" className="mb-2 mt-2 rounded-[var(--radius-control)] border border-bad/30 bg-bad/10 px-3 py-2 text-xs text-bad">
          {error}
        </p>
      )}
      {notice && (
        <p role="status" data-testid="pet-live-notice" className="mb-2 mt-2 rounded-[var(--radius-control)] border border-good/30 bg-good/10 px-3 py-2 text-xs text-good">
          {notice}
        </p>
      )}

      <Row
        title={t.liveT3Title}
        hint={t.liveT3Hint}
      >
        {t3Info && (
          <Badge data-testid="pet-live-t3-status" tone={t3Info.tone}>
            {t3Info.label}
          </Badge>
        )}
        <Switch
          label={t.liveT3Title}
          checked={settings.t3LiveEnabled}
          disabled={busy}
          onChange={(t3LiveEnabled) => onPatch({ t3LiveEnabled })}
        />
      </Row>

      <div className="border-b border-line/60 py-3.5">
        <div className="text-[13px] font-medium text-ink">{t.liveHooksHeading}</div>
        <p className="mt-0.5 text-xs leading-5 text-ink-3">{t.liveHooksIntro}</p>
        <div className="mt-3 divide-y divide-line/60 rounded-[var(--radius-control)] border border-line/80 bg-surface-2/40">
          {hookRows.map((row) => {
            const badge = hookBadge(row.status);
            const rowBusy = hookBusy === row.client;
            const installed = isInstalledStatus(row.status);
            return (
              <div
                key={row.client}
                data-testid={`pet-hook-row-${row.client}`}
                className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 px-3 py-2.5"
              >
                <div className="min-w-0 flex-1 basis-56">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-[13px] font-medium text-ink">{row.title}</span>
                    <code className="rounded-[var(--radius-small)] bg-surface px-1.5 py-0.5 text-[11px] text-ink-3">{row.path}</code>
                    <Badge tone={badge.tone}>{badge.label}</Badge>
                  </div>
                  <div className="mt-1 text-xs leading-5 text-ink-3">{row.hint}</div>
                  {row.status === "stalePath" && (
                    <div className="mt-0.5 text-xs leading-5 text-warn">{t.liveHookStaleHint}</div>
                  )}
                  {row.status === "invalidConfig" && (
                    <div className="mt-0.5 text-xs leading-5 text-bad">{t.liveHookInvalidHint}</div>
                  )}
                  {row.extraHint && (
                    <div className="mt-0.5 text-xs leading-5 text-ink-2">{row.extraHint}</div>
                  )}
                </div>
                <div className="flex shrink-0 flex-wrap items-center gap-1.5">
                  {row.status === "stalePath" && (
                    <Button
                      size="sm"
                      variant="primary"
                      disabled={busy}
                      onClick={() => onHookAction(row.client, "repair")}
                    >
                      {rowBusy ? t.hookWorking : t.hookRepair}
                    </Button>
                  )}
                  {installed ? (
                    <Button
                      size="sm"
                      variant="danger"
                      disabled={busy}
                      onClick={() => onHookAction(row.client, "uninstall")}
                    >
                      {rowBusy ? t.hookWorking : t.hookUninstall}
                    </Button>
                  ) : (
                    <Button
                      size="sm"
                      variant="outline"
                      disabled={busy}
                      onClick={() => onHookAction(row.client, "install")}
                    >
                      {rowBusy ? t.hookWorking : t.hookEnable}
                    </Button>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      </div>

      <Row
        title={t.inlineApprovalTitle}
        hint={
          <>
            <span>{t.inlineApprovalHint}</span>
            {!hasAnyHook && <span className="mt-1 block text-ink-2">{t.inlineApprovalNeedHook}</span>}
          </>
        }
      >
        <Switch
          label={t.inlineApprovalTitle}
          checked={hasAnyHook && settings.inlineApprovalEnabled}
          disabled={busy || !hasAnyHook}
          onChange={(inlineApprovalEnabled) => onPatch({ inlineApprovalEnabled })}
        />
      </Row>

      <Row title={t.doneThresholdTitle} hint={t.doneThresholdHint}>
        <Segmented
          label={t.doneThresholdTitle}
          size="sm"
          value={String(settings.doneMinDurationSecs) as "15" | "60" | "0"}
          options={[
            { key: "15", label: t.doneThreshold15 },
            { key: "60", label: t.doneThreshold60 },
            { key: "0", label: t.doneThreshold0 },
          ]}
          onChange={(v) => onPatch({ doneMinDurationSecs: Number(v) as 0 | 15 | 60 })}
        />
      </Row>

      <Row title={t.soundTitle} hint={t.soundHint}>
        <Button size="sm" variant="outline" disabled={busy} onClick={onSoundTest}>
          <Volume2 className="h-3.5 w-3.5" aria-hidden />
          {t.soundTest}
        </Button>
        <Switch
          label={t.soundTitle}
          checked={settings.soundEnabled}
          disabled={busy}
          onChange={(soundEnabled) => onPatch({ soundEnabled })}
        />
      </Row>

      <Row
        title={t.notifyBannerTitle}
        hint={
          <>
            <span>{t.notifyBannerHint}</span>
            {(notifDenied || isMac) && (
              <span className="mt-1 block text-ink-2">{t.notifyMacAdHocHint}</span>
            )}
          </>
        }
      >
        <div className="flex flex-wrap items-center justify-end gap-2">
          {notifDenied && <Badge tone="bad">{t.notifyDeniedBadge}</Badge>}
          {notifUnavailable && <Badge tone="warn">{t.notifyUnavailableBadge}</Badge>}
          <Segmented
            label={t.notifyBannerTitle}
            size="sm"
            value={settings.systemNotificationMode}
            options={[
              { key: "off", label: t.notifyOff },
              { key: "whenOccluded", label: t.notifyWhenOccluded },
              { key: "always", label: t.notifyAlways },
            ] as { key: SystemNotificationMode; label: string }[]}
            onChange={(systemNotificationMode) => onPatch({ systemNotificationMode })}
          />
          <Button size="sm" variant="outline" disabled={busy || notifBusy} onClick={onNotificationTest}>
            {t.notifyTest}
          </Button>
          {(notifDenied || isMac) && (
            <Button size="sm" variant="ghost" disabled={busy || notifBusy} onClick={onOpenNotificationSettings}>
              <ExternalLink className="h-3.5 w-3.5" aria-hidden />
              {t.notifyOpenSettings}
            </Button>
          )}
        </div>
      </Row>

      {liveTasks.length > 0 && (
        <div data-testid="pet-live-tasks" className="pt-3.5">
          <div className="text-[13px] font-medium text-ink">{t.liveTasksHeading}</div>
          <div className="mt-2 space-y-2">
            {liveTasks.map((task) => {
              const phase = liveTaskPhaseInfo(task.phase);
              const approval = task.approval;
              const approvalKey = approval ? `${task.id}:${approval.requestId}` : null;
              const ambiguous = ambiguousIds.has(task.id);
              const seenAt = approvalKey && !rowActionBusy ? approvalSeenRef.current.get(approvalKey) : undefined;
              const locallyArmed = seenAt !== undefined && nowMs - seenAt >= DASHBOARD_VISIBLE_ARM_MS;
              const canAllow = Boolean(
                approval &&
                inlinePermitted &&
                !approval.highRisk &&
                !ambiguous &&
                approval.canInlineAllow,
              );
              const canDeny = Boolean(
                approval &&
                inlinePermitted &&
                !approval.highRisk &&
                approval.canInlineDeny,
              );
              const fullyArmed = Boolean(!rowActionBusy && canAllow && approval?.armed && locallyArmed);
              return (
                <div
                  key={task.id}
                  data-live-task-id={task.id}
                  className="rounded-[var(--radius-control)] border border-line/80 bg-surface-2/50 px-3 py-2.5"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex min-w-0 flex-wrap items-center gap-1.5">
                      <span className="text-xs font-semibold text-ink">[{task.toolLabel}]</span>
                      {task.project && (
                        <Badge tone="neutral" data-testid="pet-live-task-project">{task.project}</Badge>
                      )}
                      {task.title && task.title !== task.project && (
                        <span className="truncate text-xs text-ink-2">{task.title}</span>
                      )}
                      <Badge tone={phase.tone}>{phase.label}</Badge>
                      {task.subagents > 0 && (
                        <Badge tone="neutral">{t.liveTaskSubagents({ count: task.subagents })}</Badge>
                      )}
                      <span className="num text-[11px] text-ink-3">{formatLiveElapsed(task.elapsedSecs)}</span>
                    </div>
                    <div className="flex shrink-0 flex-wrap items-center gap-1.5">
                      {approval && approvalKey && task.phase === "waitingApproval" && (
                        <Fragment key={approvalKey}>
                          {canAllow && (
                            <Button
                              key={`allow:${approvalKey}`}
                              size="sm"
                              variant="primary"
                              disabled={rowActionBusy || !fullyArmed}
                              onPointerDown={() => { pressedApprovalRef.current = approvalKey; }}
                              onClick={(ev) => {
                                if (ev.detail > 0 && pressedApprovalRef.current !== approvalKey) return;
                                pressedApprovalRef.current = null;
                                onTaskDecide(task.id, approval.requestId, "allow");
                              }}
                            >
                              {fullyArmed ? t.liveTaskAllow : t.liveTaskArming}
                            </Button>
                          )}
                          {canDeny && (
                            <Button
                              key={`deny:${approvalKey}`}
                              size="sm"
                              variant="danger"
                              disabled={rowActionBusy}
                              onPointerDown={() => { pressedApprovalRef.current = approvalKey; }}
                              onClick={(ev) => {
                                if (ev.detail > 0 && pressedApprovalRef.current !== approvalKey) return;
                                pressedApprovalRef.current = null;
                                onTaskDecide(task.id, approval.requestId, "deny");
                              }}
                            >
                              {t.liveTaskDeny}
                            </Button>
                          )}
                          <Button
                            key={`jump:${approvalKey}`}
                            size="sm"
                            variant="outline"
                            disabled={rowActionBusy}
                            onClick={() => {
                              if (task.channel === "hook" && approval.requestId) {
                                onTaskDecide(task.id, approval.requestId, "terminal");
                              } else {
                                onTaskFocus(task.id);
                              }
                            }}
                          >
                            {task.channel === "t3" ? t.liveTaskReviewT3 : t.liveTaskReviewTerminal}
                          </Button>
                        </Fragment>
                      )}
                      {(!approval || task.phase !== "waitingApproval") && (
                        <Button size="sm" variant="outline" disabled={rowActionBusy} onClick={() => onTaskFocus(task.id)}>
                          {t.liveTaskFocus}
                        </Button>
                      )}
                      {(task.phase === "error" || task.phase === "completed") && (
                        <Button size="sm" variant="ghost" disabled={rowActionBusy} onClick={() => onTaskDismiss(task.id)}>
                          {t.liveTaskDismiss}
                        </Button>
                      )}
                    </div>
                  </div>
                  {approval && task.phase === "waitingApproval" && (
                    <div className="mt-1.5 text-[11px] text-ink-2">
                      {approval.highRisk ? t.liveTaskHighRisk : ambiguous ? t.liveTaskAmbiguous : approval.actionLabel}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        </div>
      )}
    </Card>
  );
}

/** Draws static frame 0 (idle) of a character spritesheet for the gallery card. */
function PetThumb({ character }: { character: PetCharacter }) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  useEffect(() => {
    let alive = true;
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    const img = new Image();
    img.decoding = "async";
    const paint = () => {
      if (!alive || !canvasRef.current) return;
      const spec = detectAtlasSpec(character, img.naturalWidth, img.naturalHeight);
      const rect = frameRect(spec, ATLAS_ROW.idle, 0);
      const cssW = 76;
      const cssH = 82;
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      canvas.width = cssW * dpr;
      canvas.height = cssH * dpr;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, cssW, cssH);
      ctx.imageSmoothingEnabled = !character.pixelArt;
      const center = measurePreviewCenter(img, spec) ?? { x: 0.5, y: 0.5 };
      const scale = Math.min(cssW / rect.sw, cssH / rect.sh);
      const w = rect.sw * scale;
      const h = rect.sh * scale;
      ctx.drawImage(img, rect.sx, rect.sy, rect.sw, rect.sh, cssW / 2 - center.x * w, cssH / 2 - center.y * h, w, h);
    };
    img.onload = () => {
      if (typeof img.decode === "function") img.decode().then(paint, paint);
      else paint();
    };
    img.src = character.spritesheetUrl;
    return () => { alive = false; };
  }, [character]);
  return <canvas ref={canvasRef} width={76} height={82} className="block h-[82px] w-[76px]" aria-hidden />;
}
