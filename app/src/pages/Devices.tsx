import { useLocale } from "../i18n/react";
import { useNotice } from "../i18n/react";
import { devicesText } from "../i18n/zh-CN/devices";
import { Check, KeyRound, Laptop, MoreHorizontal, Pencil, Plus, ShieldOff } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { CaveatList, ClientName, LoadError, Num, ShareBar } from "@/components/common";
import { Badge, Button, Card, Dialog, EmptyState, Field, Popover, PopoverContent, PopoverTrigger, Segmented, Skeleton, StatusDot, Tip, cn, inputClass } from "@/components/ui";
import { app, errorMessage } from "@/lib/api";
import { useData, useDashboard } from "@/lib/data";
import { compact, dateTime, duration, relativeTime, shortId } from "@/lib/format";
import { clientColor, coverageColumns, formFactorLabel, platformLabel } from "@/lib/labels";
import { useStatus } from "@/lib/status";
import type { DeviceStatus, DeviceUsage, Devices as DevicesData, FormFactor } from "@/lib/types";
import { deviceTone } from "./Overview";
import { ConnectServer } from "./Pairing";

export function Devices() {
  const { query, refresh, setFilters, timeZone } = useData();
  const { status } = useStatus();
  const connected = Boolean(status?.server);
  const selfHosted = Boolean(status?.server && status.server !== status.cloudServer && !status.accountEmail);
  const devices = useDashboard<DevicesData>("devices", query());
  const [adding, setAdding] = useState(false);
  const [connecting, setConnecting] = useState(false);
  const data = devices.data;
  const max = Math.max(0, ...(data?.usage ?? []).map((usage) => usage.totalTokens));
  const pruneDevice = (deviceId: string) => {
    setFilters((previous) =>
      previous.devices.includes(deviceId)
        ? { ...previous, devices: previous.devices.filter((id) => id !== deviceId) }
        : previous,
    );
    refresh();
  };
  return (
    <div className="space-y-[var(--stack-space)]">
      <div className="flex flex-wrap items-center gap-3">
        <p className="min-w-[200px] flex-1 text-xs leading-5 text-ink-3">
          {connected
            ? devicesText().cloudIntro
            : devicesText().localIntro}
        </p>
        <Button variant="primary" onClick={() => setAdding(true)}>
          <Plus className="h-4 w-4" aria-hidden />{devicesText().addButton}</Button>
      </div>
      {devices.error ? <LoadError error={devices.error} onRetry={devices.reload} compact /> : null}
      {!data ? (
        !devices.error && <div className="grid grid-cols-1 gap-[var(--grid-gap)] min-[1100px]:grid-cols-2">
          {[0, 1].map((i) => <Skeleton key={i} className="h-56 rounded-[var(--radius-card)]" />)}
        </div>
      ) : (
        <>
          <CaveatList devices={data.devices} caveats={data.caveats} />
          {data.devices.length === 0 ? (
            <Card><EmptyState title={devicesText().empty} hint={devicesText().preparing} /></Card>
          ) : (
            <div className="grid grid-cols-1 gap-[var(--grid-gap)] min-[1100px]:grid-cols-2">
              {data.devices.map((device) => (
                <DeviceCard
                  key={device.deviceId}
                  device={device}
                  usage={data.usage.find((item) => item.deviceId === device.deviceId)}
                  max={max}
                  minCollectorVersion={data.minCollectorVersion}
                  timeZone={timeZone}
                  connected={connected}
                  onChanged={refresh}
                  onRevoked={() => pruneDevice(device.deviceId)}
                />
              ))}
            </div>
          )}
          <Coverage data={data} timeZone={timeZone} />
        </>
      )}
      <AddDevice
        open={adding}
        onOpenChange={setAdding}
        connected={connected}
        selfHosted={selfHosted}
        onConnect={() => {
          setAdding(false);
          setConnecting(true);
        }}
      />
      <ConnectServer open={connecting} onOpenChange={setConnecting} />
    </div>
  );
}

function DeviceCard({
  device,
  usage,
  max,
  minCollectorVersion,
  timeZone,
  connected,
  onChanged,
  onRevoked,
}: {
  device: DeviceStatus;
  usage: DeviceUsage | undefined;
  max: number;
  minCollectorVersion: string;
  timeZone: string;
  /** Controls cloud credentials; never selects which dashboard is shown. */
  connected: boolean;
  onChanged: () => void;
  onRevoked: () => void;
}) {
  const tone = deviceTone(device);
  const [dialog, setDialog] = useState<"rename" | "form-factor" | "rotate" | "revoke" | null>(null);
  const kind = [platformLabel(device.platform), formFactorLabel(device.formFactor)].filter(Boolean).join(" ");
  const os = device.osName ? `${device.osName}${device.osVersion ? ` ${device.osVersion}` : ""}` : null;
  const clients = (usage?.byClient ?? []).filter((slice) => slice.totalTokens > 0);
  const total = usage?.totalTokens ?? 0;
  return (
    <Card
      title={
        <span className="flex min-w-0 items-center gap-2">
          <StatusDot tone={tone.tone} />
          <span className="truncate">{device.displayName}</span>
          {device.isCurrent && <Badge tone="primary">{devicesText().current}</Badge>}
          {device.outdated && (
            <Tip content={devicesText().versionHint({ minCollectorVersion })}>
              <span>
                <Badge tone="warn">{devicesText().upgrade}</Badge>
              </span>
            </Tip>
          )}
        </span>
      }
      subtitle={[kind, os, tone.label].filter(Boolean).join(" · ")}
      action={<DeviceMenu device={device} connected={connected} onPick={setDialog} />}
    >
      <div className="flex items-end justify-between gap-3">
        <div>
          <div className="text-xs text-ink-3">{devicesText().inRange}</div>
          <Num value={total} className="display text-2xl text-ink" />
          <span className="ml-1 text-xs text-ink-3">tokens</span>
        </div>
        <span className={cn("text-xs", device.backfillComplete ? "text-ink-3" : "text-[color-mix(in_oklch,var(--warn)_60%,var(--ink))]")}>
          {device.backfillComplete
            ? devicesText().historyReady
            : devicesText().backfillStatus({
                status: !connected && device.isCurrent ? devicesText().localBackfill : devicesText().remoteBackfill,
                count: device.outboxBacklog ? compact(device.outboxBacklog) : null,
              })}
        </span>
      </div>
      <ShareBar value={total} max={max} color="var(--primary)" className="mt-2" />
      {clients.length > 0 && (
        <ul className="mt-3 space-y-1.5">
          {clients.slice(0, 5).map((slice) => (
            <li key={slice.key} className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-3 text-[13px]">
              <ClientName id={slice.key} label={slice.label} className="text-ink-2" />
              <Num value={slice.totalTokens} className="text-ink" />
              <ShareBar value={slice.totalTokens} max={total} color={clientColor(slice.key)} className="col-span-2 h-1" />
            </li>
          ))}
        </ul>
      )}
      <dl className="mt-4 grid grid-cols-2 gap-x-4 gap-y-2 border-t border-line/70 pt-3 text-xs min-[1300px]:grid-cols-3">
        <Info label={devicesText().lastSeen} value={relativeTime(device.lastSeenAt)} title={dateTime(device.lastSeenAt, timeZone)} />
        <Info label={!connected && device.isCurrent ? devicesText().lastWrite : devicesText().lastUpload} value={relativeTime(device.lastUploadAt)} title={dateTime(device.lastUploadAt, timeZone)} />
        <Info label={devicesText().lastScan} value={relativeTime(device.lastScanAt)} title={device.lastScanDurationMs !== null ? devicesText().elapsed({ duration: duration(device.lastScanDurationMs) }) : undefined} />
        <Info label={devicesText().collectorVersion} value={device.collectorVersion ?? "—"} />
        <Info label={devicesText().parserVersion} value={device.tokscaleRev ? device.tokscaleRev.slice(0, 8) : "—"} title={device.tokscaleRev ?? undefined} mono />
        <Info label={devicesText().pairedAt} value={dateTime(device.createdAt, timeZone, false, true)} />
      </dl>
      <RenameDialog open={dialog === "rename"} device={device} onClose={() => setDialog(null)} onDone={onChanged} />
      <FormFactorDialog open={dialog === "form-factor"} device={device} onClose={() => setDialog(null)} onDone={onChanged} />
      <RotateDialog open={dialog === "rotate"} onClose={() => setDialog(null)} onDone={onChanged} />
      {!connected && device.isCurrent ? (
        <LocalDeviceDialog open={dialog === "revoke"} onClose={() => setDialog(null)} onChanged={onChanged} />
      ) : (
        <RevokeDialog open={dialog === "revoke"} device={device} onClose={() => setDialog(null)} onDone={onRevoked} />
      )}
    </Card>
  );
}

function Info({ label, value, title, mono }: { label: string; value: string; title?: string; mono?: boolean }) {
  return (
    <div className="min-w-0">
      <dt className="text-ink-3">{label}</dt>
      <Tip content={title}>
        <dd className={cn("mt-0.5 truncate text-ink-2", mono && "font-mono")}>{value}</dd>
      </Tip>
    </div>
  );
}

function DeviceMenu({
  device,
  connected,
  onPick,
}: {
  device: DeviceStatus;
  connected: boolean;
  onPick: (action: "rename" | "form-factor" | "rotate" | "revoke") => void;
}) {
  const [open, setOpen] = useState(false);
  const item = "flex w-full items-center gap-2 rounded-md px-2.5 py-1.5 text-left text-[13px] hover:bg-surface-2";
  const pick = (action: "rename" | "form-factor" | "rotate" | "revoke") => {
    setOpen(false);
    onPick(action);
  };
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button variant="ghost" size="icon" aria-label={devicesText().actions({ displayName: device.displayName })}>
          <MoreHorizontal className="h-4 w-4" />
        </Button>
      </PopoverTrigger>
      <PopoverContent className="w-52 p-1.5">
        <button type="button" className={item} onClick={() => pick("rename")}>
          <Pencil className="h-3.5 w-3.5 text-ink-3" aria-hidden />{devicesText().renameAction}</button>
        <button type="button" className={item} onClick={() => pick("form-factor")}>
          <Laptop className="h-3.5 w-3.5 text-ink-3" aria-hidden />{devicesText().formAction}</button>
        {device.isCurrent && connected && (
          <button type="button" className={item} onClick={() => pick("rotate")}>
            <KeyRound className="h-3.5 w-3.5 text-ink-3" aria-hidden />{devicesText().rotateAction}</button>
        )}
        <button type="button" className={cn(item, "text-bad")} onClick={() => pick("revoke")}>
          <ShieldOff className="h-3.5 w-3.5" aria-hidden />{devicesText().removeDevice}</button>
      </PopoverContent>
    </Popover>
  );
}

function LocalDeviceDialog({ open, onClose, onChanged }: { open: boolean; onClose: () => void; onChanged: () => void }) {
  const { set } = useStatus();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useNotice(null);
  useEffect(() => {
    if (open) setError(null);
  }, [open]);
  const confirm = async () => {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      set(await app.removeLocalDevice());
      onChanged();
      onClose();
    } catch (reason) {
      setError(() => errorMessage(reason));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Dialog open={open} onOpenChange={(next) => !busy && !next && onClose()} title={devicesText().removeLocal}>
      <div className="space-y-2 text-[13px] leading-6 text-ink-2">
        <p>{devicesText().removeLocalHint}</p>
        <p className="rounded-lg bg-bad/10 px-3 py-2 text-bad">{devicesText().removeLocalRecovery}</p>
      </div>
      {error && <p role="alert" className="mt-3 text-xs text-bad">{error}</p>}
      <div className="mt-5 flex justify-end gap-2">
        <Button onClick={onClose} disabled={busy}>{devicesText().cancel}</Button>
        <Button variant="danger" onClick={() => void confirm()} disabled={busy}>
          {busy ? devicesText().removing : devicesText().remove}
        </Button>
      </div>
    </Dialog>
  );
}

// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u001f\u007f]/;

export function validDisplayName(name: string): boolean {
  const trimmed = name.trim();
  return trimmed.length >= 1 && [...trimmed].length <= 64 && !CONTROL.test(trimmed);
}

function RenameDialog({ open, device, onClose, onDone }: { open: boolean; device: DeviceStatus; onClose: () => void; onDone: () => void }) {
  const [name, setName] = useState(device.displayName);
  const [error, setError] = useNotice(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (open) {
      setName(device.displayName);
      setError(null);
    }
  }, [open, device.displayName]);
  const submit = () => {
    if (busy) return;
    if (!validDisplayName(name)) {
      setError(() => devicesText().invalidName);
      return;
    }
    setBusy(true);
    setError(null);
    app
      .renameDevice(device.deviceId, name.trim())
      .then(() => {
        onDone();
        onClose();
      })
      .catch((reason: unknown) => setError(() => errorMessage(reason)))
      .finally(() => setBusy(false));
  };
  return (
    <Dialog open={open} onOpenChange={(next) => !busy && !next && onClose()} title={devicesText().rename}>
      <form
        onSubmit={(event) => {
          event.preventDefault();
          submit();
        }}
        className="space-y-4"
      >
        <Field label={devicesText().displayName} hint={devicesText().displayNameHint}>
          <input value={name} onChange={(event) => setName(event.target.value)} maxLength={64} autoFocus className={inputClass} />
        </Field>
        {error && <p role="alert" className="text-xs text-bad">{error}</p>}
        <div className="flex justify-end gap-2">
          <Button onClick={onClose} disabled={busy}>{devicesText().cancel}</Button>
          <Button type="submit" variant="primary" disabled={busy}>
            {busy ? devicesText().saving : devicesText().save}
          </Button>
        </div>
      </form>
    </Dialog>
  );
}

function FormFactorDialog({ open, device, onClose, onDone }: { open: boolean; device: DeviceStatus; onClose: () => void; onDone: () => void }) {
  const [formFactor, setFormFactor] = useState<FormFactor | "">("");
  const [error, setError] = useNotice(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (open) {
      setFormFactor(device.formFactor === "laptop" || device.formFactor === "desktop" ? device.formFactor : "");
      setError(null);
    }
  }, [open, device.formFactor]);
  const submit = async () => {
    if (!formFactor || busy) return;
    setBusy(true);
    setError(null);
    try {
      await app.setDeviceFormFactor(device.deviceId, formFactor);
      onDone();
      onClose();
    } catch (reason) {
      setError(() => errorMessage(reason));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next && !busy) onClose();
      }}
      title={devicesText().changeForm({ displayName: device.displayName })}
    >
      <form
        onSubmit={(event) => {
          event.preventDefault();
          void submit();
        }}
        className="space-y-4"
      >
        <div>
          <span className="text-[13px] font-medium text-ink">{devicesText().formFactor}</span>
          <div className="mt-1.5">
            <Segmented label={devicesText().formFactor} value={formFactor} onChange={setFormFactor} options={[{ key: "laptop", label: devicesText().laptop }, { key: "desktop", label: devicesText().desktop }]} />
          </div>
          <p className="mt-2 text-xs leading-5 text-ink-3">{devicesText().formHint}</p>
        </div>
        {error && <p role="alert" className="text-xs text-bad">{error}</p>}
        <div className="flex justify-end gap-2">
          <Button onClick={onClose} disabled={busy}>{devicesText().cancel}</Button>
          <Button type="submit" variant="primary" disabled={busy || !formFactor}>
            {busy ? devicesText().saving : devicesText().save}
          </Button>
        </div>
      </form>
    </Dialog>
  );
}

function RotateDialog({ open, onClose, onDone }: { open: boolean; onClose: () => void; onDone: () => void }) {
  const { set } = useStatus();
  const [error, setError] = useNotice(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (open) setError(null);
  }, [open]);
  const confirm = () => {
    if (busy) return;
    setBusy(true);
    setError(null);
    app
      .rotateCredentials()
      .then((status) => {
        set(status);
        onDone();
        onClose();
      })
      .catch((reason: unknown) => setError(() => errorMessage(reason)))
      .finally(() => setBusy(false));
  };
  return (
    <Dialog open={open} onOpenChange={(next) => !busy && !next && onClose()} title={devicesText().rotate}>
      <p className="text-[13px] leading-6 text-ink-2">{devicesText().rotateHint}</p>
      {error && <p role="alert" className="mt-3 text-xs text-bad">{error}</p>}
      <div className="mt-5 flex justify-end gap-2">
        <Button onClick={onClose} disabled={busy}>{devicesText().cancel}</Button>
        <Button variant="primary" onClick={confirm} disabled={busy}>
          {busy ? devicesText().rotating : devicesText().rotateConfirm}
        </Button>
      </div>
    </Dialog>
  );
}

function RevokeDialog({ open, device, onClose, onDone }: { open: boolean; device: DeviceStatus; onClose: () => void; onDone: () => void }) {
  const { set } = useStatus();
  const [error, setError] = useNotice(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (open) setError(null);
  }, [open]);
  const confirm = () => {
    if (busy) return;
    setBusy(true);
    setError(null);
    app
      .revokeDevice(device.deviceId)
      .then((status) => {
        set(status);
        onDone();
        onClose();
      })
      .catch((reason: unknown) => setError(() => errorMessage(reason)))
      .finally(() => setBusy(false));
  };
  return (
    <Dialog open={open} onOpenChange={(next) => !busy && !next && onClose()} title={devicesText().revoke({ displayName: device.displayName })}>
      <div className="space-y-2 text-[13px] leading-6 text-ink-2">
        <p>{devicesText().revokeHint}</p>
        {device.isCurrent ? (
          <p className="rounded-lg bg-bad/10 px-3 py-2 text-bad">{devicesText().revokeCurrent}</p>
        ) : (
          <p>{devicesText().revokeOther}</p>
        )}
      </div>
      {error && <p role="alert" className="mt-3 text-xs text-bad">{error}</p>}
      <div className="mt-5 flex justify-end gap-2">
        <Button onClick={onClose} disabled={busy}>{devicesText().cancel}</Button>
        <Button variant="danger" onClick={confirm} disabled={busy}>
          {busy ? devicesText().removing : devicesText().remove}
        </Button>
      </div>
    </Dialog>
  );
}

/** Adding another computer is an account sign-in, not a credentials hand-off.
 *  When this computer is still local-only, guide it to connect to Cloud first. */
function AddDevice({
  open,
  onOpenChange,
  connected,
  selfHosted,
  onConnect,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  connected: boolean;
  selfHosted: boolean;
  onConnect: () => void;
}) {
  if (!connected) {
    return (
      <Dialog open={open} onOpenChange={onOpenChange} title={devicesText().addDevice}>
        <p className="text-sm leading-6 text-ink-2">{devicesText().addLocalIntro}</p>
        <ol className="mt-3 list-decimal space-y-2 pl-5 text-sm leading-6 text-ink-2">
          <li>{devicesText().firstDevice}</li>
          <li>{devicesText().secondDevice}</li>
        </ol>
        <p className="mt-4 rounded-[var(--radius-control)] bg-surface-2 px-4 py-3 text-[13px] leading-6 text-ink-2">{devicesText().accountOptions}</p>
        <div className="mt-5 flex justify-end gap-2">
          <Button onClick={() => onOpenChange(false)}>{devicesText().cancel}</Button>
          <Button variant="primary" onClick={onConnect}>{devicesText().signInLocal}</Button>
        </div>
      </Dialog>
    );
  }
  if (selfHosted) {
    return (
      <Dialog open={open} onOpenChange={onOpenChange} title={devicesText().addDevice}>
        <ol className="list-decimal space-y-2 pl-5 text-sm leading-6 text-ink-2">
          <li>{devicesText().installOther}</li>
          <li>{devicesText().hostedPair}</li>
        </ol>
        <p className="mt-4 rounded-[var(--radius-control)] bg-surface-2 px-4 py-3 text-[13px] leading-6 text-ink-2">{devicesText().hostedCommand({ codeSlot: <code className="font-mono">tokenlens-server pair-code create</code> })}</p>
        <div className="mt-5 flex justify-end">
          <Button variant="primary" onClick={() => onOpenChange(false)}>{devicesText().done}</Button>
        </div>
      </Dialog>
    );
  }
  return (
    <Dialog open={open} onOpenChange={onOpenChange} title={devicesText().addDevice}>
      <ol className="list-decimal space-y-2 pl-5 text-sm leading-6 text-ink-2">
        <li>{devicesText().installOther}</li>
        <li>{devicesText().chooseCloud}</li>
      </ol>
      <p className="mt-4 rounded-[var(--radius-control)] bg-surface-2 px-4 py-3 text-[13px] leading-6 text-ink-2">{devicesText().cloudOptions}</p>
      <div className="mt-5 flex justify-end">
        <Button variant="primary" onClick={() => onOpenChange(false)}>{devicesText().done}</Button>
      </div>
    </Dialog>
  );
}

function Coverage({ data, timeZone }: { data: DevicesData; timeZone: string }) {
  const locale = useLocale();
  const { used, unused } = useMemo(() => coverageColumns(data), [data, locale]);
  const columns = [...used, ...unused];
  if (!data.devices.length || !columns.length) return null;
  // The first unused column gets a divider so the two groups read apart.
  const divider = (client: string) => used.length > 0 && client === unused[0] && "border-l border-line";
  const sticky = "coverage-sticky sticky left-0 z-10 bg-surface";
  return (
    <Card title={devicesText().coverage} subtitle={devicesText().coverageHint}>
      <div className="overflow-x-auto">
        <table className="w-full text-[13px]">
          <thead className="border-b border-line">
            <tr>
              <th rowSpan={2} className={cn(sticky, "py-2 pr-3 text-left align-bottom text-xs font-medium text-ink-3")}>{devicesText().device}</th>
              {used.length > 0 && (
                <th colSpan={used.length} className="px-2 pt-1 text-left text-[11px] font-normal whitespace-nowrap text-ink-3">{devicesText().usedTools({ usedCount: used.length })}</th>
              )}
              {unused.length > 0 && (
                <th colSpan={unused.length} className={cn("px-2 pt-1 text-left text-[11px] font-normal whitespace-nowrap text-ink-3", used.length > 0 && "border-l border-line")}>{devicesText().unusedTools({ unusedCount: unused.length })}</th>
              )}
            </tr>
            <tr>
              {columns.map((client) => (
                <th key={client} className={cn("px-2 py-2 text-left text-xs font-medium whitespace-nowrap text-ink-3", divider(client))}>
                  <ClientName id={client} className={used.includes(client) ? "text-ink-2" : "text-ink-3"} />
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {data.devices.map((device) => (
              <tr key={device.deviceId} className="border-b border-line/60 last:border-0">
                <td className={cn(sticky, "max-w-[180px] truncate py-2 pr-3 text-ink")}>{device.displayName}</td>
                {columns.map((client) => {
                  const coverage = device.clients.find((item) => item.client === client);
                  return (
                    <td key={client} className={cn("px-2 py-2 whitespace-nowrap", divider(client))}>
                      <CoverageCell coverage={coverage} timeZone={timeZone} />
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </Card>
  );
}

function CoverageCell({ coverage, timeZone }: { coverage: DeviceStatus["clients"][number] | undefined; timeZone: string }) {
  if (!coverage || !coverage.detected) return <span className="text-ink-3">—</span>;
  if (coverage.errorCode) {
    return (
      <Tip content={devicesText().scanError({ errorCode: coverage.errorCode, updatedAt: dateTime(coverage.updatedAt, timeZone) })}>
        <span className="font-mono text-xs text-bad">{shortId(coverage.errorCode, 14)}</span>
      </Tip>
    );
  }
  return (
    <Tip
      content={devicesText().latestUsage({ lastUsed: dateTime(coverage.lastEventAt, timeZone), scanSuffix: coverage.lastScanEvents !== undefined ? devicesText().scannedRows({ count: coverage.lastScanEvents }) : "" })}
    >
      <span className="inline-flex items-center gap-1 text-xs text-ink-2">
        <Check className="h-3.5 w-3.5 text-good" aria-hidden />
        {coverage.lastEventAt ? relativeTime(coverage.lastEventAt) : devicesText().detected}
      </span>
    </Tip>
  );
}
