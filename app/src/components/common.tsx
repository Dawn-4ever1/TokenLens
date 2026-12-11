import { serverCaveat } from "../i18n/zh-CN/server";
import { useNotice } from "../i18n/react";
import { commonText } from "../i18n/zh-CN/common";
import {
  ArrowDownRight,
  ArrowUpRight,
  Bot,
  Circle,
  Cpu,
  Info,
  Minus,
  type LucideIcon,
} from "lucide-react";
import { forwardRef, useState, type CSSProperties, type HTMLAttributes, type ReactNode } from "react";
import { app, errorMessage } from "@/lib/api";
import { compact, exact, percent } from "@/lib/format";
import { useExactNumbers } from "@/lib/settings";
import { clientColor, clientIcon, clientLabel, isBrandIcon, modelBrand, modelLabel, type BrandName, type IdentityIconName } from "@/lib/labels";
import { useStatus } from "@/lib/status";
import { ApiError, type Caveat, type DeviceStatus } from "@/lib/types";
import { BrandMark } from "./brandMarks";
import { Badge, Button, ErrorState, Tip, cn } from "./ui";

/**
 * A token count: K/M/B by default, every digit after a click. The choice is
 * shared by all counts and remembered. Inside a row that is itself clickable,
 * pass `plain` so the count follows the choice without taking the click.
 */
export function Num({ value, className, suffix, plain }: { value: number; className?: string; suffix?: string; plain?: boolean }) {
  const [showExact, toggle] = useExactNumbers();
  const short = compact(value);
  const full = exact(Math.round(value));
  const unit = suffix ? ` ${suffix}` : "";
  if (short === full) return <span className={cn("num", className)}>{short}</span>;
  const text = showExact ? full : short;
  const other = showExact ? commonText().approximate({ short, unit }) : commonText().exactValue({ full, unit });
  // Lets a `.num-fit` container shrink a long exact count instead of overflowing.
  const fit = showExact ? ({ "--num-chars": text.length } as CSSProperties) : undefined;
  if (plain) {
    return (
      <Tip content={other}>
        <span data-exact={showExact || undefined} style={fit} className={cn("num", className)}>
          {text}
        </span>
      </Tip>
    );
  }
  return (
    <Tip
      content={
        <>
          {other}
          <div className="text-ink-3">{showExact ? commonText().switchCompact : commonText().switchExact}</div>
        </>
      }
    >
      <button
        type="button"
        aria-pressed={showExact}
        data-exact={showExact || undefined}
        style={fit}
        onClick={(event) => {
          event.stopPropagation();
          toggle();
        }}
        className={cn("num rounded-sm decoration-current/40 decoration-dotted underline-offset-[3px] hover:underline", className)}
      >
        {text}
      </button>
    </Tip>
  );
}

/** Period-over-period change; usage going up is not "bad", so it stays neutral. */
export function Delta({ current, previous, points, label = commonText().previousPeriod }: { current: number | null; previous: number | null | undefined; points?: boolean; label?: string }) {
  if (current === null || previous === null || previous === undefined) return null;
  let text: string;
  let direction: number;
  if (points) {
    const diff = (current - previous) * 100;
    direction = Math.abs(diff) < 0.05 ? 0 : Math.sign(diff);
    text = commonText().percentagePoints({ sign: diff >= 0 ? "+" : "", points: diff.toFixed(1) });
  } else {
    if (previous === 0) return null;
    const rate = (current - previous) / previous;
    direction = Math.abs(rate) < 0.0005 ? 0 : Math.sign(rate);
    text = `${rate >= 0 ? "+" : ""}${percent(rate)}`;
  }
  const Icon = direction > 0 ? ArrowUpRight : direction < 0 ? ArrowDownRight : Minus;
  if (direction === 0) text = commonText().flat;
  return (
    <Tip content={label}>
      <span className="num inline-flex items-center gap-0.5 text-xs text-ink-2">
        <Icon className="h-3.5 w-3.5" aria-hidden />
        {text}
      </span>
    </Tip>
  );
}

const GENERIC_ICONS: Record<Exclude<IdentityIconName, BrandName>, LucideIcon> = {
  bot: Bot,
  cpu: Cpu,
  circle: Circle,
};

export function IdentityIcon({ icon, color, label, className }: { icon: IdentityIconName; color: string; label?: string; className?: string }) {
  if (isBrandIcon(icon)) {
    // Official marks keep their own colours; monochrome ones use the text colour.
    return (
      <span aria-hidden className={cn("inline-flex shrink-0 items-center justify-center text-ink", className)} title={label}>
        <BrandMark name={icon} className="h-full w-full" />
      </span>
    );
  }
  const Icon = GENERIC_ICONS[icon];
  return (
    <span aria-hidden className={cn("inline-flex shrink-0 items-center justify-center", className)} style={{ color }} title={label}>
      <Icon className="h-full w-full" strokeWidth={2.25} />
    </span>
  );
}

export const ClientName = forwardRef<HTMLSpanElement, { id: string; label?: string } & HTMLAttributes<HTMLSpanElement>>(
  function ClientName({ id, label, className, ...props }, ref) {
    const name = clientLabel(id, label);
    return (
      <span ref={ref} {...props} className={cn("inline-flex min-w-0 items-center gap-2", className)}>
        <IdentityIcon icon={clientIcon(id)} color={clientColor(id)} label={name} className="h-4 w-4" />
        <span className="truncate">{name}</span>
      </span>
    );
  },
);

export const ModelName = forwardRef<HTMLSpanElement, { id: string } & HTMLAttributes<HTMLSpanElement>>(
  function ModelName({ id, className, ...props }, ref) {
    const brand = modelBrand(id);
    return (
      <span ref={ref} {...props} className={cn("inline-flex min-w-0 items-center gap-1.5", className)}>
        <IdentityIcon icon={brand.icon} color={brand.color} label={brand.label} className="h-3.5 w-3.5" />
        <span className="truncate">{modelLabel(id)}</span>
      </span>
    );
  },
);

export function ShareBar({ value, max, color, className }: { value: number; max: number; color: string; className?: string }) {
  const width = max > 0 ? Math.max(value > 0 ? 1.5 : 0, (value / max) * 100) : 0;
  return (
    <div className={cn("h-1.5 w-full overflow-hidden rounded-[var(--radius-small)] bg-surface-2", className)}>
      <div className="h-full rounded-[var(--radius-small)]" style={{ width: `${width}%`, background: color }} />
    </div>
  );
}

const CAVEAT_TONE = { info: "neutral", warning: "warn", error: "bad" } as const;

export function CaveatList({ caveats, className, devices, unpriced }: { caveats: Caveat[]; className?: string; devices?: DeviceStatus[]; unpriced?: number }) {
  // Token precision and cost-estimate chips are hidden (D065); the data and
  // the separate cost wording in charts/settings remain available.
  const visible = caveats.filter(
    (caveat) =>
      caveat.code !== "estimated_qoder" &&
      caveat.code !== "unknown_precision" &&
      caveat.code !== "estimated_cost",
  );
  if (!visible.length) return null;
  return (
    <div className={cn("flex flex-wrap items-center gap-1.5", className)}>
      {visible.map((caveat, index) => (
        <Tip key={`${caveat.code}-${caveat.deviceId ?? ""}-${caveat.client ?? ""}-${index}`} content={serverCaveat(caveat, devices?.find(d => d.deviceId === caveat.deviceId), unpriced)}>
          <span>
            <Badge tone={CAVEAT_TONE[caveat.severity]} className="max-w-80">
              <Info className="h-3 w-3 shrink-0" aria-hidden />
              <span className="truncate">{caveatTitle(caveat)}</span>
            </Badge>
          </span>
        </Tip>
      ))}
    </div>
  );
}

function caveatTitle(caveat: Caveat): string {
  switch (caveat.code) {
    case "partial_cost":
      return commonText().incompletePrices;
    case "unpriced_tokens":
      return commonText().unpriced;
    case "device_long_offline":
      return commonText().offlineOutdated;
    case "collector_outdated":
      return commonText().collectorOutdated;
    case "app_outdated":
      return commonText().appOutdated;
    case "backfill_incomplete":
      return commonText().backfilling;
    case "client_error":
      return commonText().readError;
    case "imported_history":
      return commonText().imported;
    default:
      return caveat.code;
  }
}

/** Error with a re-pair shortcut when this computer's credentials stopped working. */
export function LoadError({ error, onRetry, compact: small }: { error: unknown; onRetry?: () => void; compact?: boolean }) {
  const { set } = useStatus();
  const [busy, setBusy] = useState(false);
  const [unpairError, setUnpairError] = useNotice(null);
  const kind = error instanceof ApiError ? error.kind : null;
  if (kind === "unauthorized" || kind === "not_paired") {
    const repair = () => {
      if (busy) return;
      setBusy(true);
      setUnpairError(null);
      void app
        .unpair()
        .then(set)
        .catch((reason: unknown) => setUnpairError(() => errorMessage(reason)))
        .finally(() => setBusy(false));
    };
    return (
      <div role="alert" className="flex flex-col items-center gap-3 px-6 py-12 text-center">
        <p className="text-sm leading-6 text-ink-2">{errorMessage(error)}</p>
        {unpairError && <p className="text-xs text-bad">{unpairError}</p>}
        <Button variant="primary" disabled={busy} onClick={repair}>
          {busy ? commonText().busy : commonText().pairAgain}
        </Button>
      </div>
    );
  }
  return <ErrorState message={errorMessage(error)} onRetry={onRetry} compact={small} />;
}

export function Stat({ label, children, hint }: { label: ReactNode; children: ReactNode; hint?: ReactNode }) {
  return (
    <div className="min-w-0">
      <div className="text-xs text-ink-3">{label}</div>
      <div className="num mt-0.5 text-sm font-medium text-ink">{children}</div>
      {hint && <div className="mt-0.5 text-[11px] text-ink-3">{hint}</div>}
    </div>
  );
}
