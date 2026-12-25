import { quotaText } from "../i18n/zh-CN/quota";
import { RefreshCw } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { ClientName } from "@/components/common";
import { Badge, Button, Card, EmptyState, Skeleton, Tip, cn } from "@/components/ui";
import { app } from "@/lib/api";
import { useData } from "@/lib/data";
import { useSettings } from "@/lib/settings";
import { dateTime, percent, relativeTime } from "@/lib/format";
import { clientLabel } from "@/lib/labels";
import { forecastDuration, hasReset, quotaProgress, quotaTone, resetCountdown, usedText, windowLabel, type QuotaTone } from "@/lib/quota";
import type { QuotaWindow, Quotas, SubscriptionQuota } from "@/lib/types";

/** The agents update their records as they are used; a minute is often enough. */
const POLL_MS = 60_000;

/**
 * Reads the quotas on opening the page, on every dashboard refresh, each
 * minute while the window is visible, on focus and on request (D082).
 * Reading is local only: no request leaves this computer.
 */
export function useQuotas(): { quotas: Quotas | null; failed: boolean; reload: () => void } {
  const { tick } = useData();
  const { settings } = useSettings();
  const needsQuotaTimer = settings.refreshSeconds === 0 || settings.refreshSeconds * 1000 > POLL_MS;
  const [quotas, setQuotas] = useState<Quotas | null>(null);
  const [failed, setFailed] = useState(false);
  const [poll, setPoll] = useState(0);
  const reload = useCallback(() => setPoll((n) => n + 1), []);
  useEffect(() => {
    // Window opens and faster dashboard intervals already refresh this page via tick.
    if (!needsQuotaTimer) return;
    const id = setInterval(() => {
      if (document.visibilityState === "visible") reload();
    }, POLL_MS);
    return () => clearInterval(id);
  }, [reload, needsQuotaTimer]);
  useEffect(() => {
    let alive = true;
    app
      .subscriptionQuotas()
      .then((next) => {
        if (!alive) return;
        setQuotas(next);
        setFailed(false);
      })
      .catch(() => {
        // Keep the last reading; say so only when there is none.
        if (alive) setFailed(true);
      });
    return () => {
      alive = false;
    };
  }, [tick, poll]);
  return { quotas, failed, reload };
}

/** Re-renders countdowns and "updated" times without reading again. */
function useNow(intervalMs: number): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), intervalMs);
    return () => clearInterval(id);
  }, [intervalMs]);
  return now;
}

const BAR: Record<QuotaTone, string> = { normal: "var(--primary)", warn: "var(--warn)", bad: "var(--bad)" };
const TEXT: Record<QuotaTone, string> = {
  normal: "text-ink",
  warn: "text-[color-mix(in_oklch,var(--warn)_60%,var(--ink))]",
  bad: "text-bad",
};

export function Quota() {
  const { quotas, failed, reload } = useQuotas();
  // A newly fetched reading can arrive between countdown ticks.
  const now = Math.max(useNow(30_000), Date.now());
  return (
    <div className="space-y-[var(--stack-space)]" data-testid="quota-page">
      <div className="flex flex-wrap items-start justify-between gap-x-6 gap-y-2">
        <p className="max-w-2xl text-xs leading-5 text-ink-3">{quotaText().intro}</p>
        <Button variant="ghost" size="sm" onClick={reload}>
          <RefreshCw className="h-3.5 w-3.5" aria-hidden />{quotaText().reread}</Button>
      </div>
      {quotas === null ? (
        failed ? (
          <Card>
            <EmptyState title={quotaText().unavailable} hint={quotaText().retryHint} />
          </Card>
        ) : (
          <div className="grid grid-cols-1 gap-[var(--grid-gap)] min-[1100px]:grid-cols-2">
            <Skeleton className="h-[220px] rounded-[var(--radius-card)]" />
            <Skeleton className="h-[220px] rounded-[var(--radius-card)]" />
          </div>
        )
      ) : quotas.subscriptions.length === 0 ? (
        <Card>
          <EmptyState
            title={quotaText().empty}
            hint={quotaText().emptyHint}
          />
        </Card>
      ) : (
        <div className="grid grid-cols-1 gap-[var(--grid-gap)] min-[1100px]:grid-cols-2">
          {quotas.subscriptions.map((subscription) => (
            <SubscriptionCard key={subscription.client} subscription={subscription} now={now} />
          ))}
        </div>
      )}
    </div>
  );
}

function updatedText(updatedAt: string, now: number): string {
  const ago = relativeTime(updatedAt, now);
  return ago === quotaText().justNow ? quotaText().updatedNow : quotaText().updatedAgo({ ago });
}

function SubscriptionCard({ subscription, now }: { subscription: SubscriptionQuota; now: number }) {
  const name = clientLabel(subscription.client);
  return (
    <Card
      data-testid={`quota-${subscription.client}`}
      title={
        <span className="flex min-w-0 items-center gap-2">
          <ClientName id={subscription.client} />
          {subscription.plan && <Badge>{subscription.plan}</Badge>}
        </span>
      }
      action={
        subscription.updatedAt ? (
          <Tip content={quotaText().lastRead({ name, time: dateTime(subscription.updatedAt) })}>
            <span className="text-xs leading-6 text-ink-3">{updatedText(subscription.updatedAt, now)}</span>
          </Tip>
        ) : subscription.status === "ok" ? (
          <Tip content={quotaText().updatedUnknownHint({ name })}>
            <span className="text-xs leading-6 text-ink-3">{quotaText().updatedUnknown}</span>
          </Tip>
        ) : undefined
      }
    >
      {subscription.status === "unreadable" ? (
        <p className="py-2 text-sm leading-6 text-ink-3">{quotaText().unsupported({ name })}</p>
      ) : (
        <ul className="space-y-5 pt-1">
          {subscription.windows.map((limit, index) => (
            <QuotaRow key={`${limit.minutes}-${limit.scope}-${index}`} name={name} limit={limit} updatedAt={subscription.updatedAt} now={now} />
          ))}
        </ul>
      )}
    </Card>
  );
}

function QuotaRow({ name, limit, updatedAt, now }: { name: string; limit: QuotaWindow; updatedAt: string | null; now: number }) {
  const text = quotaText();
  const label = windowLabel(limit);
  const renewed = hasReset(limit, now);
  const used = renewed ? 0 : Math.min(100, Math.max(0, limit.usedPercent));
  const tone = renewed ? "normal" : quotaTone(used);
  const countdown = renewed ? null : resetCountdown(limit.resetsAt, now);
  const progress = quotaProgress(limit, updatedAt, now);
  const forecast = progress?.forecast;
  return (
    <li className="min-w-0">
      <div className="flex min-w-0 items-baseline justify-between gap-3">
        <span className="truncate text-[13px] text-ink-2">{label}</span>
        <span className={cn("num shrink-0 text-base font-semibold", TEXT[tone])}>{renewed ? quotaText().reset : usedText(used)}</span>
      </div>
      <div
        role="meter"
        aria-label={`${name} ${label}`}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={Math.round(used)}
        data-tone={tone}
        className="relative mt-2 h-2 w-full rounded-[var(--radius-small)] bg-surface-2"
      >
        <div className="h-full rounded-[var(--radius-small)]" style={{ width: `${used}%`, background: BAR[tone] }} />
        {progress && (
          <span
            aria-hidden="true"
            data-testid="quota-time-marker"
            className="absolute -inset-y-0.5 w-0.5 -translate-x-1/2 rounded-full bg-ink ring-1 ring-surface"
            style={{ left: `${progress.elapsed * 100}%` }}
          />
        )}
      </div>
      <div className="mt-1.5 flex min-w-0 flex-wrap justify-between gap-x-3 text-[11px] text-ink-3">
        <span>{renewed ? quotaText().resetHint : countdown ?? ""}</span>
        {!renewed && limit.resetsAt && <span className="num">{quotaText().resetAt({ time: dateTime(limit.resetsAt) })}</span>}
      </div>
      {progress && (
        <div className="mt-1 flex flex-wrap items-baseline gap-x-2 gap-y-0.5 text-[11px] text-ink-3">
          <span className="num">{text.elapsed(percent(progress.elapsed, 0))}</span>
          {forecast && (
            <span className="text-ink-2" data-testid="quota-forecast">
              {"pace" in forecast && <><strong className="font-medium">{text.pace[forecast.pace]}</strong>{" · "}</>}
              {forecast.kind === "remaining" ? text.remaining(forecastDuration(forecast.remainingMs)) : text[forecast.kind]}
            </span>
          )}
        </div>
      )}
    </li>
  );
}
