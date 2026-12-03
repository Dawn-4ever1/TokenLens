import { Check, RotateCcw, Sparkles, Trash2 } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Badge, Button, Card, Dialog, Segmented, Skeleton, Switch, cn } from "@/components/ui";
import { app, errorMessage, isTauri } from "@/lib/api";
import { usePetSettings } from "@/lib/petSettings";
import { exact } from "@/lib/format";
import { useStatus } from "@/lib/status";
import { deleteImportedPet, importedPetCatalog, importedPetSprite, petImportError } from "@/lib/petImport";
import { importedCharacter, type ImportedPack } from "@/pet/imported";
import { PetImportDialog } from "./PetImportDialog";
import type {
  PetActivity,
  PetGrowthInfo,
  PetLevel,
  PetSettingsPatch,
  PetSize,
  PetSnapshot,
  PetState,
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

const PET_STATES: { key: PetState; label: string; hint: string }[] = [
  { key: "idle", label: "平时", hint: "静置待机，偶有眨眼" },
  { key: "working", label: "干活", hint: "最近 90 秒有新用量" },
  { key: "thinking", label: "专注", hint: "今天用量达到或超过近 30 天日均" },
  { key: "sleeping", label: "睡觉", hint: "今天还没使用，或超过 2 小时无新用量" },
  { key: "celebrating", label: "庆祝", hint: "升级、当日首次使用或刷新日纪录" },
  { key: "exhausted", label: "额度用完", hint: "任一未重置的订阅额度窗口达到 100%" },
  { key: "attention", label: "需处理", hint: "上传被拒、凭据失效或需要重新登录" },
  { key: "paused", label: "暂停", hint: "后台采集已暂停" },
];
import {
  getPetCatalog,
  hasOfficialCharacters,
  resolvePetCharacter,
  type PetCharacter,
} from "@/pet/catalog";

const OFFICIAL_ATTRIBUTION_TEXT =
  "Clawd 等第三方产品角色的设计与商标归各自权利方所有。Clawd 取自 Anthropic 的 Claude 应用，Codey 取自 OpenAI 的 Codex 官方演示，小鲸鱼按 DeepSeek 标志适配。";
import { BUBBLE_DURATION_MS, nextTapIndex, tapSentence } from "@/pet/interactions";
import { drawPetFrame, prepareActivityProps, measurePreviewCenter, type SpriteCenter } from "@/pet/overlays";
import { createPetScheduler, type PetScheduler } from "@/pet/scheduler";

const ACTIVITIES: Record<PetActivity, string> = {
  work: "办公", focus: "专注办公", sit: "坐下", eat: "吃饭", drink: "喝水", lie: "躺下",
  sleep: "盖被睡觉", stretch: "伸懒腰", yawn: "打哈欠", look: "东张西望", play: "玩一会儿",
};

const SIZES: { key: PetSize; label: string }[] = [
  { key: "small", label: "小" },
  { key: "medium", label: "标准" },
  { key: "large", label: "大" },
];

const SHOW_STAGE_PREVIEW = import.meta.env.VITE_TOKENLENS_STAGE_PREVIEW === "1";

const LEVEL_MILESTONES: { level: PetLevel; stage: string; minXp: number; look: string }[] = [
  { level: 1, stage: "初见 · 幼苗", minXp: 0, look: "0.92× 体型" },
  { level: 2, stage: "熟悉 · 学徒", minXp: 400, look: "纸折小皇冠" },
  { level: 3, stage: "默契 · 搭档", minXp: 1600, look: "星星头箍" },
  { level: 4, stage: "资深 · 大师", minXp: 4800, look: "银色小冠" },
  { level: 5, stage: "传奇 · 老友", minXp: 12000, look: "金色星冠 + 光晕" },
];

/** Shown in the preview until the real growth read arrives. */
const PLACEHOLDER_GROWTH: PetGrowthInfo = {
  xp: 0,
  level: 1,
  stage: "初见 · 幼苗",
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
  const [previewLevel, setPreviewLevel] = useState<PetLevel | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [positionResetNote, setPositionResetNote] = useState<string | null>(null);
  const [confirmResetGrowth, setConfirmResetGrowth] = useState(false);
  const [pendingDelete, setPendingDelete] = useState<PetCharacter | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const actionBusy = busy || deleting;

  useEffect(() => {
    if (!isTauri()) return;
    let alive = true;
    void importedPetCatalog().then((packs) => {
      if (alive) setImported((current) => {
        const known = new Set(current.map((pack) => pack.key));
        return [...current, ...packs.filter((pack) => !known.has(pack.key))];
      });
    }).catch((reason) => { if (alive) setError(petImportError(reason)); });
    return () => { alive = false; };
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
      setError(errorMessage(reason));
    }
  }, []);

  const loadAll = useCallback(async () => {
    setError(null);
    await Promise.all([reload().catch((reason) => setError(errorMessage(reason))), loadGrowth()]);
  }, [reload, loadGrowth]);

  useEffect(() => {
    void loadGrowth();
  }, [loadGrowth]);

  const applyPatch = useCallback(async (patch: PetSettingsPatch) => {
    setBusy(true);
    setError(null);
    try {
      await apply(patch);
      if (patch.resetPosition) {
        setPositionResetNote("已重置到主屏右下角");
      }
    } catch (reason) {
      setError(errorMessage(reason));
    } finally {
      setBusy(false);
    }
  }, [apply]);

  useEffect(() => {
    if (!positionResetNote) return;
    const id = window.setTimeout(() => setPositionResetNote(null), 3000);
    return () => clearTimeout(id);
  }, [positionResetNote]);

  const confirmGrowthReset = async () => {
    setBusy(true);
    setError(null);
    try {
      const next = await app.resetPetGrowth();
      setGrowth(next);
      setConfirmResetGrowth(false);
    } catch (reason) {
      setError(errorMessage(reason));
    } finally {
      setBusy(false);
    }
  };

  const confirmDelete = async () => {
    const target = pendingDelete;
    if (!target || deleting) return;
    setDeleting(true);
    setDeleteError(null);
    try {
      const next = await deleteImportedPet(target.id);
      setImported((current) => current.filter((pack) => pack.key !== target.id));
      accept(next);
      setPendingDelete(null);
      setDeleteError(null);
    } catch (reason) {
      setDeleteError(petImportError(reason, "暂时无法删除这个自定义形象，请重试。"));
    } finally {
      setDeleting(false);
    }
  };

  const shownGrowth = growth ?? PLACEHOLDER_GROWTH;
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
              <Button size="sm" onClick={() => void loadAll()}>重试</Button>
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
      <p className="max-w-3xl text-xs leading-5 text-ink-3">
        在桌面角落养一只跟随用量和额度变化的小宠物。只使用本机已有统计和订阅额度，不往工具装钩子、不联网、不上传新数据；关闭开关即销毁窗口，不留后台进程。
      </p>

      {error && (
        <p role="alert" className="rounded-[var(--radius-control)] border border-bad/30 bg-bad/10 px-3 py-2 text-xs text-bad">
          {error}
        </p>
      )}

      <div className="grid grid-cols-1 gap-[var(--grid-gap)] min-[1100px]:grid-cols-[minmax(0,1.08fr)_minmax(0,1fr)]">
        <Card
          title="桌面悬浮宠物"
          subtitle="置顶透明小窗，不进任务栏 / 程序坞，也不抢键盘焦点"
          action={
            <div className="flex items-center gap-2">
              <Badge tone={settings.enabled ? "good" : "neutral"}>
                {settings.enabled ? "已开启" : "已关闭"}
              </Badge>
              <Switch
                label="在桌面显示悬浮宠物"
                checked={settings.enabled}
                disabled={actionBusy}
                onChange={(enabled) => void applyPatch({ enabled })}
              />
            </div>
          }
          bodyClassName="flex flex-col pt-2"
        >
          <div className="mb-3 text-xs text-ink-3">
            打开右上角「在桌面显示悬浮宠物」开关后即刻出现；点击宠物打招呼，双击回到看板，右键打开系统菜单。
          </div>
          {SHOW_STAGE_PREVIEW && (
            <fieldset className="mb-3 flex min-w-0 flex-wrap gap-1.5" data-testid="pet-growth-preview">
              <legend className="mb-1.5 text-xs font-medium text-ink">成长阶段试看</legend>
              {LEVEL_MILESTONES.map(({ level, stage, look }) => (
                <Button
                  key={level}
                  size="sm"
                  variant={previewLevel === level ? "primary" : "outline"}
                  aria-pressed={previewLevel === level}
                  aria-label={"Lv." + level + " " + stage + "，" + look}
                  data-testid={"pet-stage-option-" + level}
                  onClick={() => setPreviewLevel(level)}
                >
                  Lv.{level} {stage.split(" · ")[1]}
                </Button>
              ))}
              <Button
                size="sm"
                variant="ghost"
                aria-pressed={previewLevel === null}
                onClick={() => setPreviewLevel(null)}
              >
                当前等级
              </Button>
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
        title="形象画廊"
        subtitle="所有形象共用同一份成长进度；切换形象只换外观，不丢等级和设置"
        action={isTauri() && <Button size="sm" disabled={actionBusy} onClick={() => setImportOpen(true)}>导入 ZIP</Button>}
        bodyClassName="pt-2"
      >
        {fellBack && (
          <p className="mb-3 rounded-[var(--radius-control)] border border-line bg-surface-2 px-3 py-2 text-xs text-ink-2">
            原选形象（{settings.character}）当前不可用，已自动回退为「{activeCharacter.name}」，等级和设置已完整保留。
          </p>
        )}
        <div
          role="radiogroup"
          aria-label="选择宠物形象"
          data-testid="pet-gallery"
          className="grid grid-cols-2 gap-3 min-[1100px]:grid-cols-4"
        >
          {catalog.map((item) => {
            const selected = item.id === activeCharacter.id;
            const isCustom = item.source === "custom";
            const customLabel = item.name.trim() || "自定义形象";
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
                      {isCustom ? "自定义" : item.source === "own" ? "原创形象" : item.attribution?.kind === "upstream" ? "原版形象" : "致敬形象"}
                    </Badge>
                    {item.placeholder && <Badge tone="neutral">占位图</Badge>}
                  </div>
                </button>
                {isCustom && (
                  <button
                    type="button"
                    disabled={actionBusy}
                    aria-label={`删除 ${customLabel}`}
                    title="删除自定义形象"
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
            ? OFFICIAL_ATTRIBUTION_TEXT
            : "本版本内置的宠物均为原创形象。"}
        </p>
      </Card>

      <Card title="显示与交互" bodyClassName="pt-1">
        <Row title="大小" hint="调整悬浮宠物窗口尺寸（小 75% · 标准 100% · 大 125%）">
          <Segmented
            label="宠物大小"
            size="sm"
            value={settings.size}
            options={SIZES}
            onChange={(size) => void applyPatch({ size })}
          />
        </Row>
        <Row title="挂机小动作" hint="活泼时更常换动作。安静时坐着休息，久了会躺下睡觉。">
          <Segmented label="挂机小动作" size="sm" value={settings.idleLife ?? "normal"}
            options={[{key:"lively", label:"活泼"}, {key:"normal",label:"正常"}, {key:"quiet",label:"安静"}]}
            onChange={(idleLife) => void applyPatch({idleLife})} />
        </Row>
        <Row title="等级装饰" hint="头顶的纸冠、星星头箍、银冠和金冠，关掉不影响等级">
          <Switch label="等级装饰" checked={settings.growthDecorations !== false} disabled={actionBusy}
            onChange={(growthDecorations) => void applyPatch({ growthDecorations })} />
        </Row>
        <Row title="偶尔说话（气泡）" hint="轻点宠物或升级、当日首次使用、破纪录时在头顶冒出一句短提示">
          <Switch
            label="偶尔说话"
            checked={settings.bubbles}
            disabled={actionBusy}
            onChange={(bubbles) => void applyPatch({ bubbles })}
          />
        </Row>
        <Row title="AI 做完时提醒" hint="Claude Code、Codex 跑完一轮超过 1 分钟的任务时，宠物会挥手提醒你。只读本机记录里的“这一轮结束”标记，不读对话内容。">
          <Switch
            label="AI 做完时提醒"
            checked={settings.agentDoneReminder}
            disabled={actionBusy}
            onChange={(agentDoneReminder) => void applyPatch({ agentDoneReminder })}
          />
        </Row>
        <Row title="悬停显示状态卡片" hint="鼠标停留约 0.3 秒显示今日总量（含缓存读取）、连续天数、等级和最高额度">
          <Switch
            label="悬停显示状态卡片"
            checked={settings.hoverCard}
            disabled={actionBusy}
            onChange={(hoverCard) => void applyPatch({ hoverCard })}
          />
        </Row>
        <Row
          title="鼠标穿透"
          hint="开启后点击会穿透到下层窗口，宠物透明度降为 80%；需要恢复时可从系统托盘（菜单栏）或本页面关闭"
        >
          <Switch
            label="鼠标穿透"
            checked={settings.clickThrough}
            disabled={actionBusy}
            onChange={(clickThrough) => void applyPatch({ clickThrough })}
          />
        </Row>
        {isMac && (
          <Row
            title="在所有桌面显示"
            hint="切换 macOS 多个桌面空间时让宠物始终跟随（不会覆盖全屏应用）"
          >
            <Switch
              label="在所有桌面显示"
              checked={settings.macAllSpaces}
              disabled={actionBusy}
              onChange={(macAllSpaces) => void applyPatch({ macAllSpaces })}
            />
          </Row>
        )}
        <Row
          title="重置位置"
          hint="拖动过远或换过显示器时，把宠物放回主屏工作区右下角"
        >
          {positionResetNote && (
            <span role="status" className="text-xs text-good">{positionResetNote}</span>
          )}
          <Button
            size="sm"
            disabled={actionBusy}
            onClick={() => void applyPatch({ resetPosition: true })}
          >
            <RotateCcw className="h-3.5 w-3.5" aria-hidden />
            重置位置
          </Button>
        </Row>
        <Row
          title="重置养成"
          hint="等级和经验清零，从下一个统计日开始重新累计；不会删除任何用量记录"
        >
          <Button
            size="sm"
            variant="danger"
            disabled={actionBusy}
            onClick={() => setConfirmResetGrowth(true)}
          >
            重置养成
          </Button>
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
          if (!deleting && !open) {
            setPendingDelete(null);
            setDeleteError(null);
          }
        }}
        title="删除自定义形象？"
      >
        <p className="text-[13px] leading-6 text-ink-2">
          将从本机删除自定义形象「<span data-testid="delete-pet-name" className="whitespace-pre-wrap break-words font-medium text-ink">{pendingDelete?.name.trim() || "自定义形象"}</span>」。删除后无法恢复，如需再次使用请重新导入 ZIP；成长等级和其他设置不会受影响。
        </p>
        {pendingDelete && pendingDelete.id === activeCharacter.id && (
          <p className="mt-2.5 rounded-[var(--radius-control)] border border-line bg-surface-2/80 px-3 py-2 text-xs leading-5 text-ink-2">
            这是当前正在使用的形象，删除后会自动切换回「小镜」。
          </p>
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
            disabled={deleting}
          >
            取消
          </Button>
          <Button variant="danger" disabled={deleting} onClick={() => void confirmDelete()}>
            {deleting ? "正在删除…" : "确认删除"}
          </Button>
        </div>
      </Dialog>

      <Dialog
        open={confirmResetGrowth}
        onOpenChange={(open) => { if (!busy) setConfirmResetGrowth(open); }}
        title="重置养成进度？"
      >
        <p className="text-[13px] leading-6 text-ink-2">
          等级和经验会清零，今天及以前的使用都不再计入，从下一个统计日起重新累计。你的用量统计、会话和设备记录都不会受到影响。
        </p>
        <div className="mt-5 flex justify-end gap-2">
          <Button onClick={() => setConfirmResetGrowth(false)} disabled={busy}>取消</Button>
          <Button variant="danger" disabled={busy} onClick={() => void confirmGrowthReset()}>
            {busy ? "正在重置…" : "确认重置"}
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
  const [selection, select] = useState<{ state: PetState } | { activity: PetActivity }>({ state: "idle" });
  const selectedState = "state" in selection ? selection.state : null;
  const previewState = selectedState ?? "idle";
  const activityPreview = "activity" in selection ? selection : null;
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
  const [bubble, setBubble] = useState<string | null>(null);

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
        level,
        head: headRef.current, growthDecorations,
        reducedMotion: window.matchMedia("(prefers-reduced-motion: reduce)").matches,
        badges: previewSnapshot.badges,
        sparkle, pose, hasActivity: Boolean(activityPreview),
        previewCenter: paintCenterRef.current ?? { x: 0.5, y: 0.56 },
        characterHeightRatio: 0.66,
      });
      canvas.dataset.previewProp = pose?.prop ?? "";
      canvas.dataset.previewRow = String(row);
      canvas.dataset.previewCol = String(col);
      canvas.dataset.previewLoaded = String(imageRef.current !== null);
      canvas.dataset.previewCrowned = String(crownedRef.current);
    },
    [character, level, growthDecorations, previewSnapshot.badges, previewState, activityPreview],
  );

  const drawRef = useRef(drawFrame);
  drawRef.current = drawFrame;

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
    return () => {
      document.removeEventListener("visibilitychange", syncEnv);
      mq?.removeEventListener("change", syncEnv);
      scheduler.dispose();
      schedulerRef.current = null;
    };
  }, []);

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
    prepareActivityProps(specRef.current, activityPreview?.activity, () => schedulerRef.current?.redraw());
    schedulerRef.current?.setState(previewState, specRef.current, {
      sparkle: previewState === "celebrating",
      activity: activityPreview?.activity,
      restartActivity: true,
      retriggerBurst: true,
    });
  }, [previewState, character, level, activityPreview]);

  useEffect(() => {
    if (!bubblesEnabled) setBubble(null);
    return () => {
      if (bubbleTimerRef.current !== null) {
        clearTimeout(bubbleTimerRef.current);
        bubbleTimerRef.current = null;
      }
    };
  }, [bubblesEnabled]);

  const handleStageTap = (index = tapIndexRef.current) => {
    if (!schedulerRef.current?.triggerTapReaction(index)) return;
    tapIndexRef.current = nextTapIndex(index, specRef.current.tapClips?.length);
    if (!bubblesEnabled) return;
    setBubble(tapSentence(previewSnapshot, index));
    if (bubbleTimerRef.current !== null) clearTimeout(bubbleTimerRef.current);
    bubbleTimerRef.current = window.setTimeout(() => {
      bubbleTimerRef.current = null;
      setBubble(null);
    }, BUBBLE_DURATION_MS);
  };

  const stateMeta = PET_STATES.find((item) => item.key === previewState) ?? PET_STATES[0]!;

  return (
    <div className="flex flex-1 flex-col gap-3">
      <div
        className="relative grid min-h-[202px] flex-1 place-items-center rounded-[var(--radius-control)] border border-line bg-surface-2/60"
        data-testid="pet-preview-stage"
      >
        {bubble && (
          <div
            role="status"
            data-testid="pet-stage-bubble"
            className="pointer-events-none absolute inset-x-2 top-2 z-10 mx-auto w-fit max-w-56 rounded-[var(--radius-small)] border border-line bg-raised px-2 py-1 text-center text-[11px] leading-4 text-ink shadow-sm"
          >
            {bubble}
          </div>
        )}
        <button
          type="button"
          onClick={() => handleStageTap()}
          aria-label="点一下试看宠物反应"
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
          <p className="mt-1 text-xs leading-5 text-ink-3">
            当前试看：<span className="font-medium text-ink-2">{activityPreview ? ACTIVITIES[activityPreview.activity] : stateMeta.label}</span>{activityPreview ? "。" : " — " + stateMeta.hint + "。"}{character.tapClips?.length ? "点按宠物可轮换全部 " + character.tapClips.length + " 种互动动作。" : "点按宠物试看招手、小跳和左右张望。"}
          </p>
        </div>

        <fieldset className="min-w-0 border-t border-line pt-2.5">
          <legend className="pr-2 text-xs font-semibold text-ink">动作预览</legend>
          <div className="grid grid-cols-[auto_minmax(0,1fr)] items-baseline gap-x-3 gap-y-2.5">
            <span className="text-xs text-ink-2">状态</span>
            <div role="radiogroup" aria-label="试看宠物状态" className="flex flex-wrap gap-1.5">
              {PET_STATES.map(({ key, label }) => (
                <Button
                  key={key}
                  size="sm"
                  role="radio"
                  aria-checked={selectedState === key}
                  variant={selectedState === key ? "primary" : "outline"}
                  onClick={() => select({ state: key })}
                >
                  {label}
                </Button>
              ))}
            </div>
            <span id="pet-preview-daily-label" className="text-xs text-ink-2">日常动作</span>
            <div role="group" aria-labelledby="pet-preview-daily-label" className="flex flex-wrap gap-1.5">
              {(Object.keys(ACTIVITIES) as PetActivity[]).map((activity) => (
                <Button
                  key={activity}
                  size="sm"
                  aria-pressed={activityPreview?.activity === activity}
                  variant={activityPreview?.activity === activity ? "primary" : "outline"}
                  onClick={() => select({ activity })}
                >
                  {ACTIVITIES[activity]}
                </Button>
              ))}
            </div>
            {Boolean(character.tapClips?.length) && (
              <>
                <label htmlFor="pet-preview-interaction" className="text-xs text-ink-2">互动动作</label>
                <select
                  id="pet-preview-interaction"
                  className="w-fit max-w-full rounded-[var(--radius-control)] border border-line bg-surface px-2 py-1 text-xs text-ink"
                  value=""
                  onChange={(event) => { if (event.target.value !== "") handleStageTap(Number(event.target.value)); }}
                >
                  <option value="">选择动作试看</option>
                  {character.tapClips?.map((clip, index) => <option key={clip.row} value={index}>{clip.label}</option>)}
                </select>
              </>
            )}
          </div>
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
      title="成长与等级"
      action={
        <Badge tone="primary" className="gap-1">
          <Sparkles className="h-3 w-3" aria-hidden />
          Lv.{growth.level} · {growth.stage}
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
              ? "已满级 · 继续累计"
              : `${exact(growth.xp)} / ${exact(growth.nextLevelXp!)} XP`}
          </span>
        </div>
        <div
          role="progressbar"
          aria-label="成长进度"
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={progress}
          className="mt-2 h-2 w-full overflow-hidden rounded-[var(--radius-small)] bg-surface-2"
        >
          <div className="h-full rounded-[var(--radius-small)] bg-primary" style={{ width: `${progress}%` }} />
        </div>
        <div className="mt-1.5 text-[11px] text-ink-3">
          {isMax
            ? "所有阶段饰品已解锁，之后每天的使用仍会继续记录经验值"
            : `距离 Lv.${growth.level + 1} 还差 ${exact(remaining)} XP`}
        </div>
      </div>

      <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-4 min-[1100px]:grid-cols-2">
        <StatTile label="累计活跃天数" value={`${exact(growth.activeDays)} 天`} />
        <StatTile label="当前连续" value={`${exact(growth.currentStreak)} 天`} />
        <StatTile label="最长连续" value={`${exact(growth.longestStreak)} 天`} />
        <StatTile label="今日已得 XP" value={`+${exact(growth.todayXp)}`} />
      </div>

      <div className="rounded-[var(--radius-control)] border border-line/80 bg-surface-2/50 p-3">
        <div className="text-xs font-medium text-ink">怎么长大</div>
        <p className="mt-1 text-[11px] leading-5 text-ink-3">
          活跃、连签和会话合计最多 {nonTokenCap} XP，token 最多 {tokenCap} XP，每个活跃日合计上限 {nonTokenCap + tokenCap} XP。退出账号或断签不会扣除已得经验。
        </p>
        <ul className="mt-2 space-y-1 text-[11px] leading-5 text-ink-2">
          <li>· 每个活跃日（当天有用量）+{dailyBase} XP</li>
          <li>· 连续使用每天额外 +{streakStep} XP，最高 +{streakMax} XP/天</li>
          <li>
            · 当天 token 各档可叠加：{tokenTiers.map(({ threshold, xp }) =>
              `≥${threshold >= 10_000 && threshold % 10_000 === 0 ? `${exact(threshold / 10_000)} 万` : exact(threshold)} 加 ${xp} XP`,
            ).join("、")}
          </li>
          <li>· 完成会话每个 +{sessionXp} XP，上限为活跃天数 × {sessionCapPerDay} XP</li>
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
