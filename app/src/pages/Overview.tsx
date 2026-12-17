import { overviewText } from "../i18n/zh-CN/overview";
import { ChevronRight } from "lucide-react";
import { useCallback, useLayoutEffect, useMemo, useRef, useState, type ReactNode, type RefObject } from "react";
import { Chart, baseOption, type ChartOption } from "@/components/Chart";
import { Composition } from "@/components/Composition";
import { ClientName, IdentityIcon, LoadError, ModelName, Num, ShareBar } from "@/components/common";
import { Badge, Button, Card, EmptyState, Segmented, Skeleton, StatusDot, Tip, cn } from "@/components/ui";
import type { Palette } from "@/lib/colors";
import { useData, useDashboard } from "@/lib/data";
import { bucketLabel, compact, dayLabel, escapeHtml, exact, percent, relativeTime, share, shortDayLabel, tpsNumber, usd, weekdayLabel } from "@/lib/format";
import { clientColor, clientIcon, clientLabel, formFactorLabel, OTHER_KEY, platformLabel } from "@/lib/labels";
import { useNav } from "@/lib/nav";
import { useSettings } from "@/lib/settings";
import { addDays, daysBetween, resolveRange, todayIn, weekStart, type DateSpan, type RangePreset } from "@/lib/range";
import { useStatus } from "@/lib/status";
import type { Bucket, DeviceStatus, Devices, Point, SessionPage, Summary, Timeseries } from "@/lib/types";

export function autoBucket(
  span: DateSpan,
  firstEventDate: string | undefined,
  today: string,
  preset?: RangePreset,
): Bucket {
  if (preset === "today") return "hour";
  if (preset === "week" || preset === "month") return "day";
  if (!span.from && !firstEventDate) return "day";
  const from = span.from ?? firstEventDate ?? today;
  const to = span.to ?? today;
  const days = Math.max(1, daysBetween(from, to) + 1);
  if (days <= 1) return "hour";
  if (days <= 120) return "day";
  if (days <= 800) return "week";
  return "month";
}

/** Seven calendar dates from Monday through Sunday for the week containing `today`. */
export function weekCalendarDates(today: string): string[] {
  const monday = weekStart(today);
  return Array.from({ length: 7 }, (_, i) => addDays(monday, i));
}

/** True only when `data` holds daily points for the current Monday..today week. */
export function isCurrentWeekDaily(data: Timeseries | null, preset: RangePreset, today: string): boolean {
  if (!data || preset !== "week" || data.bucket !== "day") return false;
  const monday = weekStart(today);
  const sunday = addDays(monday, 6);
  return data.range.from === monday && data.range.to >= monday && data.range.to <= sunday;
}

/** Two-line weekday + compact date x-axis labels for the Monday..Sunday weekly view. */
export function weeklyXAxisLabel(palette: Palette, today: string) {
  const mutedInk = palette.resolve("color-mix(in oklch, var(--ink-3) 50%, transparent)");
  return {
    color: palette.ink3,
    interval: 0,
    margin: 10,
    formatter: (value: string) => {
      const wd = weekdayLabel(value);
      const md = shortDayLabel(value);
      if (value === today) return `{todayWk|${wd}}\n{todayDt|${md}}`;
      if (value > today) return `{futWk|${wd}}\n{futDt|${md}}`;
      return `{wk|${wd}}\n{dt|${md}}`;
    },
    rich: {
      wk: { color: palette.ink2, fontSize: 11, fontWeight: 500, lineHeight: 15 },
      dt: { color: palette.ink3, fontSize: 10, lineHeight: 14 },
      todayWk: { color: palette.ink, fontSize: 11, fontWeight: 600, lineHeight: 15 },
      todayDt: { color: palette.ink2, fontSize: 10, fontWeight: 500, lineHeight: 14 },
      futWk: { color: mutedInk, fontSize: 11, fontWeight: 500, lineHeight: 15 },
      futDt: { color: mutedInk, fontSize: 10, lineHeight: 14 },
    },
  };
}

export function Overview() {
  const { filters, timeZone, query, options } = useData();
  const { settings } = useSettings();
  const today = todayIn(timeZone);
  const span = resolveRange(filters, timeZone);
  const q = query();
  const summary = useDashboard<Summary>("summary", q);
  const bucket = autoBucket(span, options?.firstEventDate, today, filters.preset);
  const trend = useDashboard<Timeseries>("timeseries", { ...q, bucket, groupBy: "none" });
  const recent = useDashboard<SessionPage>("sessions", { ...q, sort: "recent", limit: "5" });
  const devices = useDashboard<Devices>("devices", q);
  const kpiRow = useRef<HTMLDivElement>(null);
  const tokensValue = useRef<HTMLDivElement>(null);
  const kpiLayout = useKpiLayout(kpiRow, tokensValue, summary.data?.totalTokens ?? 0, settings.exactNumbers, settings.direction);

  if (!summary.data) {
    if (summary.error) return <LoadError error={summary.error} onRetry={summary.reload} />;
    return <OverviewSkeleton />;
  }
  const s = summary.data;
  const empty = s.messageCount === 0;
  const errorBanner = summary.error ? <LoadError error={summary.error} onRetry={summary.reload} compact /> : null;

  if (settings.direction === "graphite") {
    return (
      <>
        {errorBanner}
        <TerminalOverview summary={s} empty={empty} trend={trend.data} trendError={trend.error} trendReload={trend.reload} bucket={bucket} preset={filters.preset} today={today} recent={recent.data} recentError={recent.error} recentReload={recent.reload} devices={devices.data} devicesError={devices.error} devicesReload={devices.reload} />
      </>
    );
  }
  if (settings.direction === "paper") {
    return (
      <>
        {errorBanner}
        <PaperOverview summary={s} empty={empty} trend={trend.data} trendError={trend.error} trendReload={trend.reload} bucket={bucket} preset={filters.preset} today={today} recent={recent.data} recentError={recent.error} recentReload={recent.reload} devices={devices.data} devicesError={devices.error} devicesReload={devices.reload} />
      </>
    );
  }

  return (
    <div className="space-y-[var(--stack-space)]">
      {errorBanner}
      <div
        ref={kpiRow}
        data-testid="overview-kpis"
        data-layout={kpiLayout}
        className="overview-kpis"
      >
        <Kpi label="TOKENS" value={<Num value={s.totalTokens} />} valueRef={tokensValue} primary />
        <Kpi label={overviewText().cost} value={<span className="num">{usd(s.costUsd)}</span>} />
        <Kpi label={overviewText().cacheHit} value={<span className="num">{percent(s.cacheHitRate)}</span>} />
        <Kpi label={overviewText().sessions} value={<span className="num">{exact(s.sessionCount)}</span>} />
      </div>

      {empty ? (
        <Card>
          <EmptyState title={overviewText().empty} hint={overviewText().emptyHint} />
        </Card>
      ) : (
        <>
          <div className="grid grid-cols-1 gap-[var(--grid-gap)] min-[1100px]:grid-cols-2">
            <ToolCard summary={s} />
            <ModelCard summary={s} />
          </div>
          <TrendCard data={trend.data} error={trend.error} reload={trend.reload} bucket={bucket} preset={filters.preset} today={today} />
        </>
      )}
      <Card title={overviewText().breakdown}>
        <Composition value={s} />
      </Card>
      <div className="grid grid-cols-1 gap-[var(--grid-gap)] min-[1100px]:grid-cols-2">
        <RecentCard page={recent.data} error={recent.error} reload={recent.reload} />
        <DeviceStrip data={devices.data} error={devices.error} reload={devices.reload} />
      </div>
    </div>
  );
}

type OverviewVariantProps = {
  summary: Summary;
  empty: boolean;
  trend: Timeseries | null;
  trendError: unknown;
  trendReload: () => void;
  bucket: Bucket;
  preset: RangePreset;
  today: string;
  recent: SessionPage | null;
  recentError: unknown;
  recentReload: () => void;
  devices: Devices | null;
  devicesError: unknown;
  devicesReload: () => void;
};

function TerminalMetric({ label, value }: { label: string; value: ReactNode }) {
  return (
    <section className="min-w-0 border-b border-r border-line px-3 py-3 sm:px-4">
      <h2 className="truncate text-xs font-medium uppercase tracking-[0.08em] text-ink-3">{label}</h2>
      <div className="display num-fit num mt-2 truncate text-xl font-semibold text-ink">{value}</div>
    </section>
  );
}

function TerminalTools({ summary }: { summary: Summary }) {
  const { go } = useNav();
  const rows = summary.byClient.slice(0, 8);
  return rows.length ? (
    <div className="overflow-x-auto">
      <table className="terminal-table w-full whitespace-nowrap text-left text-xs">
        <thead className="text-[10px] uppercase tracking-[0.08em] text-ink-3">
          <tr>
            <th className="w-[36%] px-3 py-2 font-medium">{overviewText().tool}</th>
            <th className="px-3 py-2 font-medium">Tokens</th>
            <th className="w-[20%] px-3 py-2 text-right font-medium">{overviewText().cost}</th>
            <th className="w-[16%] px-3 py-2 text-right font-medium">{overviewText().share}</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => (
            <tr key={row.key} className="transition-colors">
              <td className="max-w-0 px-3 py-2.5">
                <button
                  type="button"
                  disabled={row.key === OTHER_KEY}
                  className="max-w-full text-left disabled:opacity-70"
                  onClick={() => go("sessions", { clients: [row.key] })}
                >
                  <Tip content={clientLabel(row.key, row.label)}>
                    <ClientName id={row.key} label={row.label} className="max-w-full text-ink" />
                  </Tip>
                </button>
              </td>
              <td className="px-3 py-2.5"><Num value={row.totalTokens} plain className="font-semibold text-ink" /></td>
              <td className="num px-3 py-2.5 text-right text-ink-2">{usd(row.costUsd)}</td>
              <td className="num px-3 py-2.5 text-right text-ink-2">{percent(share(row.totalTokens, summary.totalTokens), 0)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  ) : <EmptyState title={overviewText().emptyTool} />;
}

function TerminalOverview({ summary, empty, trend, trendError, trendReload, bucket, preset, today, recent, recentError, recentReload, devices, devicesError, devicesReload }: OverviewVariantProps) {
  return (
    <div className="terminal-layout space-y-[var(--stack-space)]">
      <div data-testid="overview-kpis" className="grid grid-cols-2 gap-0 border-l border-t border-line min-[900px]:grid-cols-5">
        <TerminalMetric label="TOKENS" value={<Num value={summary.totalTokens} />} />
        <TerminalMetric label={overviewText().cost} value={usd(summary.costUsd)} />
        <TerminalMetric label={overviewText().cacheHit} value={percent(summary.cacheHitRate)} />
        <TerminalMetric label={overviewText().sessions} value={exact(summary.sessionCount)} />
        <TerminalMetric label={overviewText().turns} value={exact(summary.turnCount)} />
      </div>
      {empty ? <Card><EmptyState title={overviewText().empty} hint={overviewText().tryRange} /></Card> : (
        <>
          <TrendCard data={trend} error={trendError} reload={trendReload} bucket={bucket} preset={preset} today={today} />
          <Card title={overviewText().breakdown}><Composition value={summary} /></Card>
          <div className="grid grid-cols-1 gap-[var(--grid-gap)] min-[1100px]:grid-cols-2">
            <Card title={overviewText().tool} subtitle={overviewText().toolUsage}><TerminalTools summary={summary} /></Card>
            <ModelCard summary={summary} />
          </div>
          <div className="grid grid-cols-1 gap-[var(--grid-gap)] min-[1100px]:grid-cols-2">
            <RecentCard page={recent} error={recentError} reload={recentReload} />
            <DeviceStrip data={devices} error={devicesError} reload={devicesReload} />
          </div>
          <div className="terminal-status flex flex-wrap gap-x-4 gap-y-1 pt-2 text-[11px]">
            <span>{overviewText().activeDays({ value: summary.activeDays })}</span>
            <span>{overviewText().messages({ value: summary.messageCount })}</span>
            <span>{overviewText().updated({ value: relativeTime(summary.generatedAt) })}</span>
          </div>
        </>
      )}
    </div>
  );
}

function PaperMetric({ label, value }: { label: string; value: ReactNode }) {
  return (
    <section className="paper-metric min-w-0">
      <div className="text-xs text-ink-3">{label}</div>
      <div className="display num-fit mt-1 truncate text-2xl text-ink">{value}</div>
    </section>
  );
}

function paperConclusion(summary: Summary): string {
  if (summary.messageCount === 0) return overviewText().noRecords;
  const total = compact(summary.totalTokens);
  return summary.cacheHitRate == null ? overviewText().summaryWithoutCache({ total })
    : overviewText().summaryWithCache({ total, share: percent(summary.cacheHitRate) });
}

function PaperOverview({ summary, empty, trend, trendError, trendReload, bucket, preset, today, recent, recentError, recentReload, devices, devicesError, devicesReload }: OverviewVariantProps) {
  return (
    <div className="paper-layout space-y-[var(--stack-space)]">
      <div className="paper-masthead">
        <div className="text-xs tracking-[0.16em] text-ink-3">{overviewText().reportTitle}</div>
        <div className="paper-conclusion mt-3">{paperConclusion(summary)}</div>
      </div>
      <div data-testid="overview-kpis" className="grid grid-cols-2 gap-x-6 gap-y-4 min-[900px]:grid-cols-4">
        <PaperMetric label="TOKENS" value={<Num value={summary.totalTokens} />} />
        <PaperMetric label={overviewText().cost} value={usd(summary.costUsd)} />
        <PaperMetric label={overviewText().cacheHit} value={percent(summary.cacheHitRate)} />
        <PaperMetric label={overviewText().sessions} value={exact(summary.sessionCount)} />
      </div>
      {empty ? <Card><EmptyState title={overviewText().empty} hint={overviewText().tryRange} /></Card> : (
        <>
          <div className="paper-rule pt-4"><TrendCard data={trend} error={trendError} reload={trendReload} bucket={bucket} preset={preset} today={today} /></div>
          <Card title={overviewText().breakdown}><Composition value={summary} /></Card>
          <div className="grid grid-cols-1 gap-[var(--grid-gap)] min-[1100px]:grid-cols-2">
            <ToolCard summary={summary} />
            <ModelCard summary={summary} />
          </div>
          <div className="grid grid-cols-1 gap-[var(--grid-gap)] min-[1100px]:grid-cols-2">
            <RecentCard page={recent} error={recentError} reload={recentReload} />
            <DeviceStrip data={devices} error={devicesError} reload={devicesReload} />
          </div>
        </>
      )}
    </div>
  );
}

type KpiLayout = "wide" | "medium";

/**
 * Keep the four KPIs equal while an exact Tokens total fits. Once it cannot
 * fit at the shared type size, switch to the medium layout early: Tokens gets
 * only the width its text needs. This measurement does not control the
 * tool/model cards; their window breakpoint is independent of sidebar width.
 */
function useKpiLayout(
  rowRef: RefObject<HTMLDivElement | null>,
  valueRef: RefObject<HTMLDivElement | null>,
  totalTokens: number,
  exactNumbers: boolean,
  direction: string,
): KpiLayout {
  const [layout, setLayout] = useState<KpiLayout>("wide");
  useLayoutEffect(() => {
    if (direction !== "editorial") return;
    const row = rowRef.current;
    const value = valueRef.current;
    if (!row || !value) return;
    const measure = () => {
      const rowWidth = row.getBoundingClientRect().width;
      if (rowWidth <= 0) return;
      const text = value.querySelector<HTMLElement>("button") ?? value;
      const range = document.createRange();
      range.selectNodeContents(text);
      const textWidth = range.getBoundingClientRect().width;
      const styles = getComputedStyle(row);
      const padding = Number.parseFloat(styles.getPropertyValue("--card-px")) || 20;
      const gap = Number.parseFloat(styles.getPropertyValue("--grid-gap")) || 16;
      const equalInner = (rowWidth - gap * 3) / 4 - padding * 2;
      // The sidebar narrows at 1100px and gives content width back. That
      // must not reverse a one-way window resize from stacked to side by side.
      const mode = textWidth <= equalInner ? "wide" : "medium";
      setLayout((previous) => (previous === mode ? previous : mode));
    };
    measure();
    const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(measure);
    observer?.observe(row);
    window.addEventListener("resize", measure);
    return () => {
      observer?.disconnect();
      window.removeEventListener("resize", measure);
    };
  }, [rowRef, valueRef, totalTokens, exactNumbers, direction]);
  return layout;
}

function Kpi({ label, value, primary = false, valueRef }: { label: string; value: ReactNode; primary?: boolean; valueRef?: RefObject<HTMLDivElement | null> }) {
  return (
    <section className={cn("card min-w-0 px-[var(--card-px)] py-[var(--kpi-py)]", primary && "overview-kpi-primary")}>
      <h2 className="truncate text-sm font-semibold text-ink">{label}</h2>
      <div ref={valueRef} className={cn("display mt-[var(--kpi-gap)] text-[32px] leading-10 text-ink min-[1440px]:text-[36px]", primary ? "whitespace-nowrap" : "num-fit")}>{value}</div>
    </section>
  );
}

export type TrendMode = "total" | "nonCache" | "cost";

function pointValue(point: Point, mode: TrendMode): number {
  switch (mode) {
    case "total":
      return point.totalTokens;
    case "nonCache":
      return point.inputTokens + point.outputTokens + point.reasoningTokens;
    case "cost":
      return point.costUsd;
  }
}

function trendAverage(data: Timeseries, values: number[]): number | null {
  const asOf = new Date(data.generatedAt);
  if (!Number.isFinite(asOf.getTime())) return null;
  const { timeZone } = data.range;
  let cutoff = todayIn(timeZone, asOf);
  // The API pads the current day through 23:00. Other buckets use their start date or YYYY-MM.
  if (data.bucket === "hour") {
    const hour = new Intl.DateTimeFormat("en-GB", { timeZone, hour: "2-digit", hourCycle: "h23" }).format(asOf);
    cutoff += `T${hour}:00`;
  }
  const elapsed = values.filter((value, i) => data.buckets[i]! <= cutoff && Number.isFinite(value));
  const sum = elapsed.reduce((total, value) => total + value, 0);
  return sum > 0 ? sum / elapsed.length : null;
}

export function buildTrendPoints(
  data: Timeseries | null,
  mode: TrendMode,
  preset: RangePreset,
  today: string,
): { buckets: string[]; values: (number | null)[]; weekly: boolean; average: number | null } {
  if (!data) return { buckets: [], values: [], weekly: false, average: null };
  const rawValues = data.buckets.map((_, index) =>
    data.series.reduce((sum, series) => sum + (series.points[index] ? pointValue(series.points[index], mode) : 0), 0),
  );
  const average = trendAverage(data, rawValues);
  if (!isCurrentWeekDaily(data, preset, today)) {
    return { buckets: data.buckets, values: rawValues, weekly: false, average };
  }
  const byDate = new Map(data.buckets.map((bucket, index) => [bucket, rawValues[index] ?? 0]));
  const buckets = weekCalendarDates(today);
  const values = buckets.map((date) => (byDate.has(date) ? byDate.get(date)! : null));
  return { buckets, values, weekly: true, average };
}

function TrendCard({
  data,
  error,
  reload,
  bucket,
  preset,
  today,
}: {
  data: Timeseries | null;
  error: unknown;
  reload: () => void;
  bucket: Bucket;
  preset: RangePreset;
  today: string;
}) {
  const [mode, setMode] = useState<TrendMode>("total");
  const { buckets, values, weekly, average } = useMemo(
    () => buildTrendPoints(data, mode, preset, today),
    [data, mode, preset, today],
  );
  const kind = data?.bucket ?? bucket;
  const format = mode === "cost" ? usd : compact;
  const option = useCallback(
    (palette: Palette): ChartOption => {
      const formatExact = mode === "cost" ? (v: number) => usd(v) : (v: number) => exact(v);
      const comfortable = palette.direction === "editorial";
      const paper = palette.direction === "paper";
      const base = baseOption(palette);
      const multiDayHour =
        kind === "hour" &&
        buckets.length > 1 &&
        buckets[0]!.slice(0, 10) !== buckets[buckets.length - 1]!.slice(0, 10);
      return {
        ...base,
        grid: { left: 4, right: 12, top: weekly ? 26 : 12, bottom: 4, containLabel: true },
        xAxis: {
          type: "category",
          boundaryGap: true,
          data: buckets,
          axisLine: { lineStyle: { color: palette.border } },
          axisTick: { show: false },
          axisLabel: weekly
            ? weeklyXAxisLabel(palette, today)
            : {
                color: palette.ink3,
                hideOverlap: true,
                formatter: (value: string) => {
                  if (kind === "hour") {
                    return multiDayHour
                      ? overviewText().hourWithDate({ date: dayLabel(value.slice(0, 10)), hour: value.slice(11, 13) })
                      : overviewText().hour({ hour: value.slice(11, 13) });
                  }
                  return bucketLabel(value, kind, true);
                },
              },
        },
        yAxis: {
          type: "value",
          splitLine: { lineStyle: { color: palette.grid, type: paper ? "dashed" : "solid" } },
          axisLabel: { color: palette.ink3, formatter: format },
        },
        tooltip: {
          ...(base.tooltip as object),
          trigger: "axis",
          axisPointer: { type: "shadow" },
          formatter: (params: { dataIndex: number }[]) => {
            const first = params[0];
            if (!first || !data) return "";
            const key = buckets[first.dataIndex] ?? "";
            const val = values[first.dataIndex] ?? null;
            if (weekly) {
              const heading = `${escapeHtml(dayLabel(key))} ${escapeHtml(weekdayLabel(key))}${key === today ? overviewText().today : ""}`;
              if (val === null) {
                return overviewText().future({ heading, ink3: palette.ink3 });
              }
              return `${heading}<br/><b>${formatExact(val)}</b>`;
            }
            const name = escapeHtml(bucketLabel(key, kind));
            return `${name}<br/><b>${formatExact(val ?? 0)}</b>`;
          },
        },
        series: [
          {
            type: "bar",
            data: values,
            markLine: average === null ? undefined : {
              silent: true,
              animation: false,
              precision: -1, // Keep sub-cent costs above the zero axis.
              z: 2, z2: 2, // Above bars, below weekly value labels.
              symbol: "none",
              label: { show: false },
              lineStyle: { color: palette.ink, type: "dashed", width: 1.5, opacity: 0.8 },
              data: [{ yAxis: average }],
            },
            barMaxWidth: comfortable ? (weekly ? 40 : 30) : paper ? (weekly ? 24 : 18) : palette.barMaxWidth,
            barCategoryGap: paper ? "38%" : "24%",
            itemStyle: {
              color: comfortable ? {
                type: "linear", x: 0, y: 0, x2: 0, y2: 1,
                colorStops: [
                  { offset: 0, color: palette.primary },
                  { offset: 1, color: palette.resolve("color-mix(in oklch, var(--primary) 72%, var(--surface))") },
                ],
              } : palette.primary,
              borderRadius: comfortable ? [6, 6, 0, 0] : paper ? 0 : 1,
            },
            label: weekly
              ? {
                  show: true,
                  position: "top",
                  distance: 6,
                  backgroundColor: comfortable ? palette.surface : palette.resolve("var(--bg)"),
                  padding: [1, 3],
                  color: palette.ink2,
                  fontSize: 11,
                  fontFamily: palette.fontFamily,
                  formatter: (p: { value: unknown }) => (typeof p.value === "number" && p.value > 0 ? format(p.value) : ""),
                }
              : undefined,
          },
        ],
      };
    },
    [data, buckets, values, weekly, average, today, mode, kind, format],
  );
  const unit = { hour: overviewText().hourly, day: overviewText().daily, week: overviewText().weekly, month: overviewText().monthly }[kind];
  return (
    <Card
      bodyClassName="flex flex-col"
      title={overviewText().trends}
      subtitle={
        <span className="flex flex-wrap items-center gap-x-3 gap-y-1">
          <span>{overviewText().trendSubtitle({
            interval: unit,
            metric: mode === "cost" ? overviewText().estimatedCost : mode === "nonCache" ? overviewText().nonCacheTokens : overviewText().totalTokens,
          })}</span>
          {average !== null && (
            <span className="inline-flex items-center gap-1.5 whitespace-nowrap font-medium tabular-nums text-ink-2">
              <span aria-hidden className="w-5 border-t-[1.5px] border-dashed border-ink/80" />
              {overviewText().average[kind]} {format(average)}
            </span>
          )}
        </span>
      }
      action={
        <Segmented
          size="sm"
          label={overviewText().trendMetric}
          value={mode}
          onChange={setMode}
          options={[
            { key: "total", label: overviewText().total },
            { key: "nonCache", label: overviewText().nonCache },
            { key: "cost", label: overviewText().cost },
          ]}
        />
      }
    >
      {!data && error ? (
        <LoadError error={error} onRetry={reload} compact />
      ) : !data ? (
        <Skeleton className="h-[260px]" />
      ) : (
        <div className="relative min-h-[260px] flex-1">
          <Chart option={option} height="100%" className="absolute inset-0" label={overviewText().chartDescription} />
        </div>
      )}
    </Card>
  );
}

function ToolCard({ summary }: { summary: Summary }) {
  const { go } = useNav();
  const rows = summary.byClient.slice(0, 8);
  const max = Math.max(0, ...rows.map((row) => row.totalTokens));
  return (
    <Card title={overviewText().tool} subtitle={overviewText().drillTool}>
      {rows.length === 0 ? (
        <EmptyState title={overviewText().emptyTool} />
      ) : (
        <ul className="-mx-2 grid grid-cols-1 gap-x-6 gap-y-0.5 min-[700px]:grid-cols-2">
          {rows.map((row) => {
            const clickable = row.key !== OTHER_KEY;
            return (
              <li key={row.key}>
                <button
                  type="button"
                  disabled={!clickable}
                  onClick={() => go("sessions", { clients: [row.key] })}
                  className="group w-full rounded-[var(--radius-control)] px-2 py-1.5 text-left hover:bg-surface-2 disabled:hover:bg-transparent"
                >
                  <div className="flex items-center justify-between gap-2 text-[13px]">
                    <ClientName id={row.key} label={row.label} className="text-ink" />
                    <span className="flex shrink-0 items-center gap-2">
                      <Num value={row.totalTokens} plain className="font-medium text-ink" />
                    </span>
                  </div>
                  <div className="mt-1.5 flex items-center gap-2">
                    <ShareBar value={row.totalTokens} max={max} color={clientColor(row.key)} />
                    <span className="num w-12 shrink-0 text-right text-[11px] text-ink-3">{percent(share(row.totalTokens, summary.totalTokens), 0)}</span>
                    <span className="num w-14 shrink-0 text-right text-[11px] text-ink-3">{usd(row.costUsd)}</span>
                  </div>
                </button>
              </li>
            );
          })}
        </ul>
      )}
    </Card>
  );
}

function ModelCard({ summary }: { summary: Summary }) {
  const rows = summary.byModel.slice(0, 8);
  const max = Math.max(0, ...rows.map((row) => row.totalTokens));
  const text = overviewText();
  return (
    <Card title={text.model} subtitle={text.topModels({ count: rows.length })} bodyClassName="px-0 pb-2" data-testid="overview-models">
      {rows.length === 0 ? (
        <EmptyState title={text.noModels} />
      ) : (
        <div className="@container">
          <table className="w-full text-left text-[13px]">
            <thead className="border-b border-line/80 text-xs text-ink-3">
              <tr>
                <th scope="col" className="w-full pb-2 pl-[var(--card-px)] pr-1.5 font-medium whitespace-nowrap @[500px]:pr-2.5">
                  {text.model}
                </th>
                <th scope="col" className="w-[1%] px-1.5 pb-2 font-medium whitespace-nowrap @[500px]:px-2.5">
                  Tokens
                </th>
                <th scope="col" className="w-[1%] px-1.5 pb-2 text-right font-medium whitespace-nowrap @[500px]:px-2.5">
                  <Tip content={text.outputTpsHint}>
                    <span
                      tabIndex={0}
                      className="inline-block cursor-help rounded-sm underline decoration-dotted decoration-current/45 underline-offset-[3px] transition-colors hover:text-ink-2 focus-visible:text-ink"
                    >
                      {text.tps}
                    </span>
                  </Tip>
                </th>
                <th scope="col" className="w-[1%] px-1.5 pb-2 text-right font-medium whitespace-nowrap @[500px]:px-2.5">
                  {text.cost}
                </th>
                <th scope="col" className="w-[1%] pb-2 pl-1.5 pr-[var(--card-px)] text-right font-medium whitespace-nowrap @[500px]:pl-2.5">
                  {text.cacheHits}
                </th>
              </tr>
            </thead>
            <tbody>
              {rows.map((row) => {
                const tps = tpsNumber(row.outputTps);
                return (
                  <tr key={row.key} className="border-t border-line/70 first:border-t-0">
                    <td className="w-full max-w-0 py-[var(--table-cell-y)] pl-[var(--card-px)] pr-1.5 align-middle @[500px]:pr-2.5">
                      <div className="flex w-0 min-w-full items-center">
                        <Tip content={row.key}>
                          <ModelName id={row.key} className="max-w-full text-ink" />
                        </Tip>
                      </div>
                    </td>
                    <td className="w-[1%] whitespace-nowrap px-1.5 py-[var(--table-cell-y)] align-middle @[500px]:px-2.5">
                      <div className="flex items-center gap-2">
                        <Num value={row.totalTokens} className="min-w-12 shrink-0 text-left font-medium text-ink" />
                        <ShareBar
                          value={row.totalTokens}
                          max={max}
                          color="var(--primary)"
                          className="hidden w-11 shrink-0 @[450px]:block @[540px]:w-16 @[680px]:w-24"
                        />
                      </div>
                    </td>
                    <td
                      className={cn(
                        "num w-[1%] whitespace-nowrap px-1.5 py-[var(--table-cell-y)] text-right align-middle @[500px]:px-2.5",
                        tps === "—" ? "text-ink-3" : "text-ink-2",
                      )}
                      data-testid="model-output-tps"
                    >
                      {tps}
                    </td>
                    <td className="num w-[1%] whitespace-nowrap px-1.5 py-[var(--table-cell-y)] text-right align-middle text-ink-2 @[500px]:px-2.5">
                      {usd(row.costUsd)}
                    </td>
                    <td className="num w-[1%] whitespace-nowrap py-[var(--table-cell-y)] pl-1.5 pr-[var(--card-px)] text-right align-middle text-ink-2 @[500px]:pl-2.5">
                      {percent(row.cacheHitRate)}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </Card>
  );
}

function RecentCard({ page, error, reload }: { page: SessionPage | null; error: unknown; reload: () => void }) {
  const { go, openSession } = useNav();
  return (
    <Card
      title={overviewText().recentSessions}
      action={
        <Button variant="ghost" size="sm" onClick={() => go("sessions")}>{overviewText().all}<ChevronRight className="h-3.5 w-3.5" aria-hidden />
        </Button>
      }
      bodyClassName="px-2 pb-2"
    >
      {!page && error ? (
        <LoadError error={error} onRetry={reload} compact />
      ) : !page ? (
        <div className="space-y-2 px-3 pb-3">
          {[0, 1, 2, 3, 4].map((i) => (
            <Skeleton key={i} className="h-10" />
          ))}
        </div>
      ) : page.sessions.length === 0 ? (
        <EmptyState title={overviewText().noSessions} hint={overviewText().noSessionsHint} />
      ) : (
        <ul>
          {page.sessions.map((session) => (
            <li key={session.sessionKey}>
              <button type="button" onClick={() => openSession(session.sessionKey)} className="w-full rounded-[var(--radius-control)] px-3 py-2 text-left hover:bg-surface-2">
                <div className="flex min-w-0 items-center justify-between gap-3 text-[13px]">
                  <Tip content={session.title || clientLabel(session.client)}>
                    <span className="flex min-w-0 items-center gap-2 font-medium text-ink">
                      <IdentityIcon icon={clientIcon(session.client)} color={clientColor(session.client)} label={clientLabel(session.client)} className="h-4 w-4" />
                      <span className="truncate">{session.title || clientLabel(session.client)}</span>
                    </span>
                  </Tip>
                  <Num value={session.totalTokens} plain className="shrink-0 font-medium text-ink" />
                </div>
                <div className="mt-0.5 flex items-center justify-between gap-3 text-xs text-ink-3">
                  <span className="flex min-w-0 items-center gap-1 truncate">
                    {session.models[0] ? <ModelName id={session.models[0]} /> : "—"}
                    {session.models.length > 1 ? ` +${session.models.length - 1}` : ""}
                    {session.projectLabel ? ` · ${session.projectLabel}` : ""}
                    {session.subagentCount > 0 ? overviewText().subagents({ subagentCount: session.subagentCount }) : ""}
                  </span>
                  <span className="shrink-0">{relativeTime(session.lastUsedAt)}</span>
                </div>
              </button>
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}

export function deviceTone(device: DeviceStatus): { tone: "good" | "neutral" | "warn" | "bad"; label: string } {
  if (device.clients.some((client) => client.errorCode)) return { tone: "bad", label: overviewText().agentError };
  if (device.connection === "online") return { tone: "good", label: overviewText().online };
  if (device.connection === "long_offline") return { tone: "warn", label: overviewText().longOffline };
  return { tone: "neutral", label: overviewText().offline };
}

function DeviceStrip({ data, error, reload }: { data: Devices | null; error: unknown; reload: () => void }) {
  const { go } = useNav();
  const { status } = useStatus();
  const local = status?.mode === "local";
  return (
    <Card
      title={overviewText().devices}
      subtitle={overviewText().offlineHint}
      action={
        <Button variant="ghost" size="sm" onClick={() => go("devices")}>{overviewText().manage}<ChevronRight className="h-3.5 w-3.5" aria-hidden />
        </Button>
      }
    >
      {!data && error ? (
        <LoadError error={error} onRetry={reload} compact />
      ) : !data ? (
        <div className="grid grid-cols-1 gap-3 min-[650px]:grid-cols-2">
          {[0, 1, 2, 3].map((i) => (
            <Skeleton key={i} className="h-24" />
          ))}
        </div>
      ) : (
        <div className="grid grid-cols-1 gap-3 min-[650px]:grid-cols-2">
          {data.devices.map((device) => {
            const usage = data.usage.find((item) => item.deviceId === device.deviceId);
            const tone = deviceTone(device);
            return (
              <button
                key={device.deviceId}
                type="button"
                onClick={() => go("devices")}
                className="min-w-0 rounded-[var(--radius-card)] border border-line px-4 py-3 text-left hover:bg-surface-2"
              >
                <div className="flex items-center gap-2">
                  <StatusDot tone={tone.tone} />
                  <span className="truncate text-[13px] font-medium text-ink">{device.displayName}</span>
                  {device.isCurrent && <Badge tone="primary">{overviewText().current}</Badge>}
                </div>
                <div className="mt-1 truncate text-xs text-ink-3">
                  {platformLabel(device.platform)} {formFactorLabel(device.formFactor)} · {tone.label}
                  {device.connection !== "online" ? ` · ${relativeTime(device.lastSeenAt)}` : ""}
                </div>
                <div className="mt-2 flex items-end justify-between gap-2">
                  <Num value={usage?.totalTokens ?? 0} plain className="text-base font-semibold text-ink" />
                  <span className={cn("text-[11px]", device.backfillComplete ? "text-ink-3" : "text-[color-mix(in_oklch,var(--warn)_60%,var(--ink))]")}>
                    {device.backfillComplete
                      ? overviewText().historyReady
                      : overviewText().backfillStatus({
                        status: local && device.isCurrent ? overviewText().localBackfill : overviewText().remoteBackfill,
                        count: device.outboxBacklog ? compact(device.outboxBacklog) : null,
                      })}
                  </span>
                </div>
              </button>
            );
          })}
        </div>
      )}
    </Card>
  );
}

function OverviewSkeleton() {
  return (
    <div className="space-y-5" aria-busy>
      <div className="grid grid-cols-2 gap-[var(--grid-gap)] min-[1000px]:grid-cols-4">
        {[0, 1, 2, 3].map((i) => (
          <Skeleton key={i} className="h-[110px] rounded-[var(--radius-card)]" />
        ))}
      </div>
      <div className="grid grid-cols-1 gap-[var(--grid-gap)] min-[1100px]:grid-cols-2">
        <Skeleton className="h-[340px] rounded-[var(--radius-card)]" />
        <Skeleton className="h-[340px] rounded-[var(--radius-card)]" />
      </div>
    </div>
  );
}
