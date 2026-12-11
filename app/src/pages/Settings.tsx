import { changeLanguage, type Language } from "../i18n/language";
import { useNotice } from "../i18n/react";
import { nativeError } from "../i18n/zh-CN/nativeErrors";
import { settingsText } from "../i18n/zh-CN/settings";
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
  { key: "light", get label() { return <span className="inline-flex items-center gap-1.5"><Sun className="h-3.5 w-3.5" aria-hidden />{settingsText().light}</span>; } },
  { key: "dark", get label() { return <span className="inline-flex items-center gap-1.5"><Moon className="h-3.5 w-3.5" aria-hidden />{settingsText().dark}</span>; } },
  { key: "system", get label() { return <span className="inline-flex items-center gap-1.5"><Monitor className="h-3.5 w-3.5" aria-hidden />{settingsText().system}</span>; } },
];

const REFRESH: { key: string; label: string }[] = [
  { key: "30", get label() { return settingsText().thirtySeconds; } },
  { key: "60", get label() { return settingsText().oneMinute; } },
  { key: "300", get label() { return settingsText().fiveMinutes; } },
  { key: "0", get label() { return settingsText().off; } },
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
    <Card title={settingsText().updates} bodyClassName="pt-1">
      <Row title={settingsText().autoCheck} hint={settingsText().autoCheckHint}>
        <Switch label={settingsText().autoCheck} checked={status?.autoCheck ?? true} disabled={!status || busy || progressing} onChange={(enabled) => void setAutoCheck(enabled)} />
      </Row>
      <Row title={settingsText().currentVersion({ version: appStatus?.appVersion ?? "—" })} hint={settingsText().manualCheckHint}>
        {status?.version && <Button size="sm" variant="ghost" className="text-primary" onClick={() => setDialogOpen(true)}>{settingsText().newVersion({ version: status.version })}</Button>}
        <Button size="sm" disabled={!status || busy || progressing || status.phase === "checking"} onClick={() => void check()}>
          <RefreshCw className={cn("h-3.5 w-3.5", status?.phase === "checking" && "animate-spin")} aria-hidden />
          {status?.phase === "checking" ? settingsText().checking : settingsText().checkNow}
        </Button>
      </Row>
      {status?.phase === "latest" && <p role="status" className="pt-1 text-xs text-ink-2">{settingsText().upToDate}</p>}
      {status?.phase === "error" && <p role="status" className="pt-1 text-xs leading-5 text-bad">{status.error ? nativeError(status.error) : settingsText().updateFailed}</p>}
      {appStatus?.appOutdated && (
        <p role="alert" className="pt-1 text-xs leading-5 text-bad">{settingsText().upgradeRequired({ minimumVersion: appStatus.minAppVersion ?? settingsText().versionBadge })}</p>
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

function LanguageRow() {
  const { settings, update } = useSettings();
  const [saving, setSaving] = useState(false);
  const [failed, setFailed] = useState(false);
  const change = async (language: Language) => {
    if (saving) return;
    setSaving(true);
    try {
      await changeLanguage(language);
      update({ language });
      setFailed(false);
    } catch { setFailed(true); }
    finally { setSaving(false); }
  };
  return <Row title={settingsText().language} hint={failed ? settingsText().languageError : undefined}>
    <fieldset disabled={saving}>
      <Segmented label={settingsText().language} value={settings.language} options={[
        { key: "system", label: settingsText().system }, { key: "zh-CN", label: <span lang="zh-CN">{settingsText().chinese}</span> },
        { key: "en", label: <span lang="en">English</span> },
      ]} onChange={change} />
    </fieldset>
  </Row>;
}

function Appearance() {
  const { settings, update } = useSettings();
  return (
    <Card title={settingsText().appearance} bodyClassName="pt-1">
      <LanguageRow />
      <Row title={settingsText().theme}>
        <Segmented label={settingsText().theme} value={settings.theme} options={THEMES} onChange={(theme) => update({ theme })} />
      </Row>
      <div className="py-3.5">
        <div className="text-[13px] font-medium text-ink">{settingsText().style}</div>
        <div className="mt-0.5 text-xs text-ink-3">{settingsText().styleHint}</div>
        <div role="radiogroup" aria-label={settingsText().style} className="mt-3 grid grid-cols-3 gap-3">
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
      <Row title={settingsText().autoRefresh} hint={settingsText().autoRefreshHint}>
        <Segmented
          label={settingsText().autoRefresh}
          size="sm"
          value={String(settings.refreshSeconds)}
          options={REFRESH}
          onChange={(value) => update({ refreshSeconds: Number(value) })}
        />
      </Row>
      <MenuBarPreference />
      <PetShortcut />
      <Row title={settingsText().exactNumbers} hint={settingsText().exactNumbersHint({ example: exact(3531604092) })}>
        <Switch label={settingsText().exactNumbers} checked={settings.exactNumbers} onChange={(exactNumbers) => update({ exactNumbers })} />
      </Row>
    </Card>
  );
}

function PetShortcut() {
  const { go } = useNav();
  // Shared with the pet page; follows changes made from the tray or the pet's menu.
  const { settings: pet, apply } = usePetSettings();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useNotice(null);

  const toggle = async (enabled: boolean) => {
    setBusy(true);
    setError(null);
    try {
      await apply({ enabled });
    } catch (reason) {
      setError(() => errorMessage(reason));
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <Row
        title={settingsText().desktopPet}
        hint={settingsText().desktopPetHint}
      >
        <Button size="sm" variant="ghost" onClick={() => go("pet")}>{settingsText().openPet}<ChevronRight className="h-3.5 w-3.5" aria-hidden />
        </Button>
        <Switch
          label={settingsText().togglePet}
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
  const [error, setError] = useNotice(null);
  if (status?.platform !== "macos" || status.menuBarTotal == null) return null;
  const change = async (enabled: boolean) => {
    setBusy(true);
    setError(null);
    try {
      set(await app.setMenuBarTotal(enabled));
    } catch (reason) {
      setError(() => errorMessage(reason));
    } finally {
      setBusy(false);
    }
  };
  return (
    <>
      <Row
        title={settingsText().menuBarTotal}
        hint={settingsText().menuBarHint({ scope: status.server ? settingsText().allDevices : settingsText().thisComputer })}
      >
        <Switch label={settingsText().menuBarTotal} checked={status.menuBarTotal} disabled={busy} onChange={(enabled) => void change(enabled)} />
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
      aria-label={settingsText().styleOption({ label, description })}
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
          <div className="display text-[10px] leading-3 text-[var(--ink)]">{settingsText().previewTitle}</div>
          <div className="mt-2 flex items-end justify-between gap-2">
            <span className="num text-[15px] font-semibold leading-4 tracking-[-0.04em] text-[var(--ink)]">3.53B</span>
            <span className="text-[6px] leading-2 text-[var(--ink-3)]">{settingsText().monthTokens}</span>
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
  const [error, setError] = useNotice(null);
  const [busy, setBusy] = useState(false);
  if (!status) return null;
  const c = status.collector;
  const state = collectorState(status);
  const run = (action: () => Promise<AppStatus>) => {
    setBusy(true);
    setError(null);
    action()
      .then(set)
      .catch((reason: unknown) => setError(() => errorMessage(reason)))
      .finally(() => setBusy(false));
  };
  return (
    <Card title={settingsText().collection} bodyClassName="pt-1">
      <Row title={settingsText().launchAtLogin} hint={status.autostart === null ? settingsText().devLaunchHint : settingsText().launchHint}>
        <Switch
          label={settingsText().autostart}
          checked={status.autostart === true}
          disabled={status.autostart === null || busy}
          onChange={(enabled) => run(() => app.setAutostart(enabled))}
        />
      </Row>
      <Row title={settingsText().pause} hint={status.mode === "local" ? settingsText().pauseLocalHint : settingsText().pauseRemoteHint}>
        <Switch label={settingsText().pause} checked={c.paused} disabled={busy} onChange={(paused) => run(() => app.setPaused(paused))} />
      </Row>
      <Row
        title={settingsText().status}
        hint={
          <>{settingsText().collectorStatus({ lastScan: relativeTime(c.lastScanAt), syncLabel: status.mode === "local" ? settingsText().lastWrite : settingsText().lastUpload, lastSync: relativeTime(c.lastUploadAt), lastHeartbeat: relativeTime(c.lastHeartbeatAt), backlog: c.backlog ? settingsText().backlog({ label: status.mode === "local" ? settingsText().pendingWrite : settingsText().pendingUpload, count: c.backlog }) : "", history: c.backfillComplete === false ? (status.mode === "local" ? settingsText().organizingHistory : settingsText().uploadingHistory) : "" })}</>
        }
      >
        <span className="inline-flex items-center gap-1.5 text-[13px] text-ink-2">
          <StatusDot tone={state.tone} />
          {state.label}
        </span>
        <Button size="sm" disabled={busy || c.paused} onClick={() => run(app.syncNow)}>
          <RefreshCw className="h-3.5 w-3.5" aria-hidden />{settingsText().syncNow}</Button>
      </Row>
      {c.lastError && <p className="pb-2 text-xs text-bad">{settingsText().recentError({ lastError: nativeError(c.lastError) })}</p>}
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
  const [error, setError] = useNotice(null);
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
      setError(() => errorMessage(next));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Card title={settingsText().connection} bodyClassName="pt-1">
      <Row title={settingsText().server} hint={connected ? settingsText().connectedHint : settingsText().localHint}>
        <span className="selectable font-mono text-xs text-ink-2">{status.server ?? settingsText().disconnected}</span>
      </Row>
      <Row title={settingsText().deviceId} hint={settingsText().credentialsHint}>
        <span className="selectable font-mono text-xs text-ink-2">{status.deviceId ? shortId(status.deviceId, 16) : "—"}</span>
      </Row>
      <Row
        title={local ? settingsText().localState : settingsText().serverState}
        hint={health.data ? settingsText().serviceSummary({ eventCount: health.data.eventCount, deviceCount: health.data.deviceCount, lastReceived: relativeTime(health.data.lastIngestAt), timeZone: health.data.timeZone }) : undefined}
      >
        {health.data ? (
          <Badge tone={health.data.status === "ok" ? "good" : "warn"}>{health.data.status === "ok" ? settingsText().healthy : health.data.status}</Badge>
        ) : health.error ? <LoadError error={health.error} onRetry={health.reload} compact /> : <span className="text-xs text-ink-3">{settingsText().loading}</span>}
      </Row>
      {thresholds && !local && (
        <Row title={settingsText().presence} hint={settingsText().presenceHint}>
          <span className="text-xs text-ink-2">{settingsText().presenceThreshold({ online: duration(thresholds.onlineMs), longOffline: duration(thresholds.longOfflineMs) })}</span>
        </Row>
      )}
      {connected ? (
        <Row title={settingsText().disconnect} hint={settingsText().disconnectHint}>
          <Button variant="danger" size="sm" onClick={() => { setError(null); setConfirm(true); }}>{settingsText().disconnect}</Button>
        </Row>
      ) : (
        <Row title={settingsText().connect} hint={settingsText().connectHint}>
          <Button size="sm" onClick={() => setConnecting(true)}>{settingsText().connect}</Button>
        </Row>
      )}
      {error && !confirm && <p role="alert" className="pb-2 text-xs text-bad">{error}</p>}
      <ConnectServer open={connecting} onOpenChange={setConnecting} />
      <Dialog open={confirm} onOpenChange={(next) => { if (!busy) setConfirm(next); }} title={settingsText().confirmDisconnect}>
        <p className="text-[13px] leading-6 text-ink-2">{settingsText().disconnectConsequences}</p>
        {error && <p role="alert" className="mt-3 text-xs text-bad">{error}</p>}
        <div className="mt-5 flex justify-end gap-2">
          <Button onClick={() => setConfirm(false)} disabled={busy}>{settingsText().cancel}</Button>
          <Button variant="danger" disabled={busy} onClick={() => void disconnect()}>{busy ? settingsText().disconnecting : settingsText().disconnect}</Button>
        </div>
      </Dialog>
    </Card>
  );
}

function Definitions() {
  const { status } = useStatus();
  const { timeZone, lastLoadedAt } = useData();
  return (
    <Card title={settingsText().methodology} bodyClassName="pt-1">
      <dl className="divide-y divide-line/60 text-[13px] leading-6">
        <Definition term={settingsText().totalTokens}>{settingsText().totalTokensDefinition}</Definition>
        <Definition term={settingsText().cacheHit}>{settingsText().cacheHitDefinition}</Definition>
        <Definition term={settingsText().cost}>{settingsText().costDefinition}</Definition>
        <Definition term={settingsText().qoder}>{settingsText().qoderDefinition}</Definition>
        <Definition term={settingsText().date}>{settingsText().dateDefinition({ timeZone })}</Definition>
        <Definition term={settingsText().privacy}>
          {!status?.server
            ? settingsText().localPrivacy
            : settingsText().cloudPrivacy}
        </Definition>
      </dl>
      <p className="mt-3 text-xs text-ink-3">{settingsText().versionFooter({ version: status?.appVersion ?? "—", lastLoadedAt: lastLoadedAt ? dateTime(lastLoadedAt, timeZone) : "—" })}</p>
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
