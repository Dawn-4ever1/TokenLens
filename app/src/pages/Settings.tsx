import { Check, ChevronRight, Monitor, Moon, RefreshCw, Sun } from "lucide-react";
import { useState, type ReactNode } from "react";
import { LoadError } from "@/components/common";
import { collectorState } from "@/components/Shell";
import { UpdateProgress } from "@/components/UpdateNotice";
import { Badge, Button, Card, Dialog, Segmented, StatusDot, Switch, cn } from "@/components/ui";
import { app, errorMessage } from "@/lib/api";
import { useData, useDashboard } from "@/lib/data";
import { dateTime, duration, exact, relativeTime, shortId } from "@/lib/format";
import { useNav } from "@/lib/nav";
import { DIRECTIONS, useSettings, type Direction, type ThemeMode } from "@/lib/settings";
import { useStatus } from "@/lib/status";
import { updateInProgress, useUpdates } from "@/lib/updates";
import type { AppStatus, Devices, Health } from "@/lib/types";
import { usePetSettings } from "@/lib/petSettings";
import { ConnectServer } from "./Pairing";

const THEMES: { key: ThemeMode; label: ReactNode }[] = [
  { key: "light", label: <span className="inline-flex items-center gap-1.5"><Sun className="h-3.5 w-3.5" aria-hidden />浅色</span> },
  { key: "dark", label: <span className="inline-flex items-center gap-1.5"><Moon className="h-3.5 w-3.5" aria-hidden />深色</span> },
  { key: "system", label: <span className="inline-flex items-center gap-1.5"><Monitor className="h-3.5 w-3.5" aria-hidden />跟随系统</span> },
];

const REFRESH: { key: string; label: string }[] = [
  { key: "30", label: "30 秒" },
  { key: "60", label: "1 分钟" },
  { key: "300", label: "5 分钟" },
  { key: "0", label: "不自动" },
];

export function Settings() {
  return (
    <div className="mx-auto max-w-3xl space-y-[var(--stack-space)]">
      <Appearance />
      <Updates />
      <Collection />
      <Connection />
      <Definitions />
    </div>
  );
}

function Updates() {
  const { status, busy, check, setAutoCheck, setDialogOpen } = useUpdates();
  const { status: appStatus } = useStatus();
  const progressing = updateInProgress(status);
  return (
    <Card title="应用更新" bodyClassName="pt-1">
      <Row title="自动检查更新" hint="启动后约 10 秒检查，之后每 24 小时一次。优先读取 GitHub 的公开版本信息，失败时尝试 TokenLens 官网；不发送用量或账号信息，下载和安装前会征求你同意">
        <Switch label="自动检查更新" checked={status?.autoCheck ?? true} disabled={!status || busy || progressing} onChange={(enabled) => void setAutoCheck(enabled)} />
      </Row>
      <Row title={`当前版本 ${appStatus?.appVersion ?? "—"}`} hint="关闭自动检查后，仍可在这里手动检查">
        {status?.version && <Button size="sm" variant="ghost" className="text-primary" onClick={() => setDialogOpen(true)}>有新版本 {status.version}</Button>}
        <Button size="sm" disabled={!status || busy || progressing || status.phase === "checking"} onClick={() => void check()}>
          <RefreshCw className={cn("h-3.5 w-3.5", status?.phase === "checking" && "animate-spin")} aria-hidden />
          {status?.phase === "checking" ? "正在检查…" : "检查更新"}
        </Button>
      </Row>
      {status?.phase === "latest" && <p role="status" className="pt-1 text-xs text-ink-2">已是最新版本</p>}
      {status?.phase === "error" && <p role="status" className="pt-1 text-xs leading-5 text-bad">{status.error || "更新没有完成，请稍后重试。"}</p>}
      {appStatus?.appOutdated && (
        <p role="alert" className="pt-1 text-xs leading-5 text-bad">
          当前应用版本低于服务器最低要求（{appStatus.minAppVersion ?? "新版本"}），同步已暂停，请检查并更新应用。
        </p>
      )}
      {status && progressing && <div className="pt-2"><UpdateProgress status={status} /></div>}
    </Card>
  );
}

function Row({ title, hint, children }: { title: string; hint?: ReactNode; children: ReactNode }) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-x-6 gap-y-2 border-b border-line/60 py-3.5 last:border-0">
      <div className="min-w-0 flex-1 basis-60">
        <div className="text-[13px] font-medium text-ink">{title}</div>
        {hint && <div className="mt-0.5 text-xs leading-5 text-ink-3">{hint}</div>}
      </div>
      <div className="flex shrink-0 items-center gap-2">{children}</div>
    </div>
  );
}

function Appearance() {
  const { settings, update } = useSettings();
  return (
    <Card title="外观" bodyClassName="pt-1">
      <Row title="主题">
        <Segmented label="主题" value={settings.theme} options={THEMES} onChange={(theme) => update({ theme })} />
      </Row>
      <div className="py-3.5">
        <div className="text-[13px] font-medium text-ink">视觉风格</div>
        <div className="mt-0.5 text-xs text-ink-3">改变字体、密度、卡片和图表样式；数据、功能和操作方式保持一致。</div>
        <div role="radiogroup" aria-label="视觉风格" className="mt-3 grid grid-cols-3 gap-3">
          {DIRECTIONS.map((direction) => (
            <DirectionCard
              key={direction.key}
              direction={direction.key}
              label={direction.label}
              description={direction.description}
              active={settings.direction === direction.key}
              onPick={() => update({ direction: direction.key })}
            />
          ))}
        </div>
      </div>
      <Row title="自动刷新" hint="窗口可见时按此间隔刷新。切回时也会刷新，10 秒内不重复读取。">
        <Segmented
          label="自动刷新"
          size="sm"
          value={String(settings.refreshSeconds)}
          options={REFRESH}
          onChange={(value) => update({ refreshSeconds: Number(value) })}
        />
      </Row>
      <MenuBarPreference />
      <PetShortcut />
      <Row title="显示精确数字" hint={`Token 数显示每一位（如 ${exact(3531604092)}），而不是简写（3.53B）。在任意页面点一下 token 数也能切换`}>
        <Switch label="显示精确数字" checked={settings.exactNumbers} onChange={(exactNumbers) => update({ exactNumbers })} />
      </Row>
    </Card>
  );
}

function PetShortcut() {
  const { go } = useNav();
  // Shared with the pet page; follows changes made from the tray or the pet's menu.
  const { settings: pet, apply } = usePetSettings();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const toggle = async (enabled: boolean) => {
    setBusy(true);
    setError(null);
    try {
      await apply({ enabled });
    } catch (reason) {
      setError(errorMessage(reason));
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <Row
        title="桌面宠物"
        hint="在桌面角落显示跟随用量变化的小宠物；可在「宠物」页挑选形象、查看成长和调整显示方式"
      >
        <Button size="sm" variant="ghost" onClick={() => go("pet")}>
          前往宠物页
          <ChevronRight className="h-3.5 w-3.5" aria-hidden />
        </Button>
        <Switch
          label="桌面宠物开关"
          checked={pet?.enabled ?? false}
          disabled={!pet || busy}
          onChange={(enabled) => void toggle(enabled)}
        />
      </Row>
      {error && <p role="alert" className="pb-2 text-xs text-bad">{error}</p>}
    </>
  );
}

function MenuBarPreference() {
  const { status, set } = useStatus();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  if (status?.platform !== "macos" || status.menuBarTotal == null) return null;
  const change = async (enabled: boolean) => {
    setBusy(true);
    setError(null);
    try {
      set(await app.setMenuBarTotal(enabled));
    } catch (reason) {
      setError(errorMessage(reason));
    } finally {
      setBusy(false);
    }
  };
  return (
    <>
      <Row
        title="Mac 顶部显示今日用量"
        hint={`在状态栏图标旁显示${status.server ? "当前空间全部设备" : "这台电脑"}的今日总 Tokens，包含缓存读取；数字约每 10 分钟更新，关闭后只显示图标。不影响后台采集`}
      >
        <Switch label="Mac 顶部显示今日用量" checked={status.menuBarTotal} disabled={busy} onChange={(enabled) => void change(enabled)} />
      </Row>
      {error && <p role="alert" className="pb-2 text-xs text-bad">{error}</p>}
    </>
  );
}

function DirectionCard({ direction, label, description, active, onPick }: { direction: Direction; label: string; description: string; active: boolean; onPick: () => void }) {
  const { dark } = useSettings();
  return (
    <button
      type="button"
      role="radio"
      aria-checked={active}
      aria-label={`${label}：${description}`}
      onClick={onPick}
      className={cn("min-w-0 rounded-[var(--radius-card)] border p-2.5 text-left transition-colors", active ? "border-primary ring-1 ring-primary" : "border-line hover:bg-surface-2")}
    >
      <DirectionPreview direction={direction} dark={dark} />
      <div className="mt-2 flex items-center gap-1.5 text-[13px] font-medium text-ink">
        {label}
        {active && <Check className="h-3.5 w-3.5 text-primary" aria-hidden />}
      </div>
      <div className="mt-0.5 text-[11px] leading-4 text-ink-3">{description}</div>
    </button>
  );
}

/** A miniature dashboard, not a colour swatch: geometry matches the real direction. */
function DirectionPreview({ direction, dark }: { direction: Direction; dark: boolean }) {
  const bar = { editorial: { width: 14, radius: 2.5 }, graphite: { width: 11, radius: 1 }, paper: { width: 7, radius: 0 } }[direction];
  return (
    <div
      data-direction-preview={direction}
      data-direction={direction}
      className={cn("h-[92px] overflow-hidden border border-[var(--border)] bg-[var(--bg)] p-2.5", dark && "dark")}
      style={{ borderRadius: "var(--radius-card)", fontFamily: "var(--font-body)" }}
      aria-hidden
    >
      <div className="flex h-full gap-2.5">
        <div className="w-3 shrink-0 border-r border-[var(--border)] pr-1.5">
          <div className="mt-1 h-1.5 rounded-[var(--radius-small)] bg-[var(--primary)]" />
          <div className="mt-2 space-y-1.5">
            {[0, 1, 2].map((item) => <div key={item} className="h-1 rounded-[var(--radius-small)] bg-[var(--ink-3)] opacity-60" />)}
          </div>
        </div>
        <div className="min-w-0 flex-1">
          <div className="display text-[10px] leading-3 text-[var(--ink)]">用量总览</div>
          <div className="mt-2 flex items-end justify-between gap-2">
            <span className="num text-[15px] font-semibold leading-4 tracking-[-0.04em] text-[var(--ink)]">3.53B</span>
            <span className="text-[6px] leading-2 text-[var(--ink-3)]">本月 Tokens</span>
          </div>
          <div
            className="mt-1.5 border-[var(--border)] bg-[var(--surface)] p-1.5"
            style={{
              borderWidth: direction === "paper" ? "1px 0 0" : 1,
              borderRadius: "var(--radius-card)",
              boxShadow: "var(--shadow-card)",
            }}
          >
            <svg viewBox="0 0 134 40" className="h-6 w-full">
              <path d="M1 36H133" stroke="var(--chart-grid)" strokeWidth="1" strokeDasharray={direction === "paper" ? "3 2" : undefined} />
              {[11, 17, 14, 24, 21, 30].map((height, index) => (
                <rect
                  key={index}
                  x={14 + index * 21 - bar.width / 2}
                  y={36 - height}
                  width={bar.width}
                  height={height}
                  rx={bar.radius}
                  fill="var(--primary)"
                />
              ))}
            </svg>
          </div>
          <div className="mt-2 flex gap-1.5">
            <span className="h-1 flex-[3] rounded-[var(--radius-small)] bg-[var(--primary)]" />
            <span className="h-1 flex-1 rounded-[var(--radius-small)] bg-[var(--accent)]" />
            <span className="h-1 flex-1 rounded-[var(--radius-small)] bg-[var(--ink-3)] opacity-50" />
          </div>
        </div>
      </div>
    </div>
  );
}

function Collection() {
  const { status, set } = useStatus();
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  if (!status) return null;
  const c = status.collector;
  const state = collectorState(status);
  const run = (action: () => Promise<AppStatus>) => {
    setBusy(true);
    setError(null);
    action()
      .then(set)
      .catch((reason: unknown) => setError(errorMessage(reason)))
      .finally(() => setBusy(false));
  };
  return (
    <Card title="采集" bodyClassName="pt-1">
      <Row title="开机时自动在后台运行" hint={status.autostart === null ? "开发版不提供开机启动" : "登录后在后台采集，不会弹出窗口"}>
        <Switch
          label="开机启动"
          checked={status.autostart === true}
          disabled={status.autostart === null || busy}
          onChange={(enabled) => run(() => app.setAutostart(enabled))}
        />
      </Row>
      <Row title="暂停采集" hint={status.mode === "local" ? "暂停后不读取日志；恢复后会把暂停期间的用量补上" : "暂停后不读取日志、不上传；恢复后会把暂停期间的用量补上"}>
        <Switch label="暂停采集" checked={c.paused} disabled={busy} onChange={(paused) => run(() => app.setPaused(paused))} />
      </Row>
      <Row
        title="状态"
        hint={
          <>
            最后扫描 {relativeTime(c.lastScanAt)} · {status.mode === "local" ? "最后写入" : "最后上传"} {relativeTime(c.lastUploadAt)} · 最后心跳 {relativeTime(c.lastHeartbeatAt)}
            {c.backlog ? ` · ${status.mode === "local" ? "待写入" : "待上传"} ${exact(c.backlog)} 条` : ""}
            {c.backfillComplete === false ? (status.mode === "local" ? " · 历史数据仍在整理" : " · 历史数据仍在上传") : ""}
          </>
        }
      >
        <span className="inline-flex items-center gap-1.5 text-[13px] text-ink-2">
          <StatusDot tone={state.tone} />
          {state.label}
        </span>
        <Button size="sm" disabled={busy || c.paused} onClick={() => run(app.syncNow)}>
          <RefreshCw className="h-3.5 w-3.5" aria-hidden /> 立即同步
        </Button>
      </Row>
      {c.lastError && <p className="pb-2 text-xs text-bad">最近的错误：{c.lastError}</p>}
      {error && <p className="pb-2 text-xs text-bad">{error}</p>}
    </Card>
  );
}

function Connection() {
  const { status, set } = useStatus();
  const { query } = useData();
  const local = status?.mode === "local";
  const health = useDashboard<Health>("health");
  const devices = useDashboard<Devices>(local ? null : "devices", query());
  const [confirm, setConfirm] = useState(false);
  const [connecting, setConnecting] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  if (!status) return null;
  const thresholds = devices.data?.thresholds;
  const connected = Boolean(status.server);
  const disconnect = async () => {
    setBusy(true);
    setError(null);
    try {
      set(await app.unpair());
      setConfirm(false);
    } catch (next) {
      setError(errorMessage(next));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Card title="连接" bodyClassName="pt-1">
      <Row title="服务器" hint={connected ? "本机记录和服务器同步同时运行" : "未连接，数据保存在这台电脑上"}>
        <span className="selectable font-mono text-xs text-ink-2">{status.server ?? "未连接"}</span>
      </Row>
      <Row title="这台电脑的设备 ID" hint="看板页面拿不到读取数据用的凭据">
        <span className="selectable font-mono text-xs text-ink-2">{status.deviceId ? shortId(status.deviceId, 16) : "—"}</span>
      </Row>
      <Row
        title={local ? "本机服务状态" : "服务器状态"}
        hint={health.data ? `${exact(health.data.eventCount)} 条用量 · ${health.data.deviceCount} 台设备 · 最后接收 ${relativeTime(health.data.lastIngestAt)} · 时区 ${health.data.timeZone}` : undefined}
      >
        {health.data ? (
          <Badge tone={health.data.status === "ok" ? "good" : "warn"}>{health.data.status === "ok" ? "正常" : health.data.status}</Badge>
        ) : health.error ? <LoadError error={health.error} onRetry={health.reload} compact /> : <span className="text-xs text-ink-3">读取中…</span>}
      </Row>
      {thresholds && !local && (
        <Row title="在线判定" hint="由服务器决定，所有设备一致">
          <span className="text-xs text-ink-2">{duration(thresholds.onlineMs)} 内有心跳算在线，超过 {duration(thresholds.longOfflineMs)} 算长期未上线</span>
        </Row>
      )}
      {connected ? (
        <Row title="断开服务器" hint="停止服务器同步，之后只显示这台电脑；本机采集继续，服务器历史保留">
          <Button variant="danger" size="sm" onClick={() => { setError(null); setConfirm(true); }}>断开服务器</Button>
        </Row>
      ) : (
        <Row title="连接服务器" hint="合并查看多台设备，也可以直接在「设备 → 添加设备」连接">
          <Button size="sm" onClick={() => setConnecting(true)}>连接服务器</Button>
        </Row>
      )}
      {error && !confirm && <p role="alert" className="pb-2 text-xs text-bad">{error}</p>}
      <ConnectServer open={connecting} onOpenChange={setConnecting} />
      <Dialog open={confirm} onOpenChange={(next) => { if (!busy) setConfirm(next); }} title="断开服务器？">
        <p className="text-[13px] leading-6 text-ink-2">会停止服务器同步，之后只显示这台电脑。本机采集和已有数据继续保留，服务器上的历史也不会删除。以后可在「云端」页重新连接。</p>
        {error && <p role="alert" className="mt-3 text-xs text-bad">{error}</p>}
        <div className="mt-5 flex justify-end gap-2">
          <Button onClick={() => setConfirm(false)} disabled={busy}>取消</Button>
          <Button variant="danger" disabled={busy} onClick={() => void disconnect()}>{busy ? "正在断开…" : "断开服务器"}</Button>
        </div>
      </Dialog>
    </Card>
  );
}

function Definitions() {
  const { status } = useStatus();
  const { timeZone, lastLoadedAt } = useData();
  return (
    <Card title="口径说明" bodyClassName="pt-1">
      <dl className="divide-y divide-line/60 text-[13px] leading-6">
        <Definition term="总 tokens">输入 + 输出 + 缓存读取 + 缓存写入 + 推理，五类互斥相加。缓存读取通常占九成以上，所以总量不等于计费 token。</Definition>
        <Definition term="缓存命中率">缓存读取 ÷（输入 + 缓存读取 + 缓存写入）。不含输出和推理。</Definition>
        <Definition term="成本">按公开 API 价格折算的「API 等价成本」，不是订阅或中转站账单。价格来自 LiteLLM、OpenRouter、models.dev 三份公开价格表，每天更新一次（本机数据由这台电脑算价，服务器数据由服务器算价），价格变了历史会一起重算。没有价格的模型不计入，会单独提示；Qoder 只显示 credits，不折算美元。</Definition>
        <Definition term="Qoder 折算">Qoder IDE 记录的真实 token 会直接统计；仅记录 credits 的旧会话，国际版按校准汇率折算成 token，国内版保留原始 credits 不折算，原始 credits 均会保留显示。</Definition>
        <Definition term="日期">按 {timeZone} 的自然日统计；跨设备的时间都换算到这个时区。</Definition>
        <Definition term="隐私">
          {!status?.server
            ? "未连接服务器时数据只保存在这台电脑上，会每天下载公开价格表，并按「自动检查更新」的设置读取公开版本信息，失败时尝试 TokenLens 官网；这些请求都不携带用量或账号信息。"
            : "本机保留数据，同时向已连接的服务器同步数字统计、会话标题和项目名；看板显示本机与同一空间的其他设备。提示词、回答、代码和完整路径不会离开这台电脑。"}
        </Definition>
      </dl>
      <p className="mt-3 text-xs text-ink-3">
        应用版本 {status?.appVersion ?? "—"} · 数据更新于 {lastLoadedAt ? dateTime(lastLoadedAt, timeZone) : "—"}
      </p>
    </Card>
  );
}

function Definition({ term, children }: { term: string; children: ReactNode }) {
  return (
    <div className="grid grid-cols-[96px_minmax(0,1fr)] gap-3 py-2.5">
      <dt className="font-medium text-ink">{term}</dt>
      <dd className="text-ink-2">{children}</dd>
    </div>
  );
}
