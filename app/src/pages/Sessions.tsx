import { projectName } from "@/lib/labels";
import { formatText } from "../i18n/zh-CN/format";
import { sessionsText } from "../i18n/zh-CN/sessions";
import { Check, ChevronDown, Folder, Search, X } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { IdentityIcon, LoadError, ModelName, Num } from "@/components/common";
import { Badge, Button, Card, EmptyState, Popover, PopoverContent, PopoverTrigger, Segmented, Skeleton, Tip, cn, inputClass } from "@/components/ui";
import { dashboardGet, errorMessage } from "@/lib/api";
import { useData, useDashboard } from "@/lib/data";
import { dateTime, exact, relativeTime, shortId, tpsNumber, usd } from "@/lib/format";
import { clientColor, clientIcon, clientLabel, NO_PROJECT_KEY } from "@/lib/labels";
import { useNav } from "@/lib/nav";
import { activeFilterCount, rangeLabel, resolveRange } from "@/lib/range";
import { useStatus } from "@/lib/status";
import type { SessionPage, SessionSort, SessionSummary } from "@/lib/types";

const SORTS: { key: SessionSort; label: string }[] = [
  { key: "recent", get label() { return sessionsText().recent; } },
  { key: "tokens", label: "Tokens" },
  { key: "cost", get label() { return sessionsText().cost; } },
  { key: "turns", get label() { return sessionsText().turns; } },
];

const PAGE_SIZE = 50;

function useDebounced<T>(value: T, ms: number): T {
  const [debounced, setDebounced] = useState(value);
  useEffect(() => {
    const id = setTimeout(() => setDebounced(value), ms);
    return () => clearTimeout(id);
  }, [value, ms]);
  return debounced;
}

export function Sessions() {
  const { filters, setFilters, sourceKey, tick, timeZone, query } = useData();
  const { status } = useStatus();
  const { openSession } = useNav();
  const local = status?.mode === "local";
  const [text, setText] = useState("");
  const [sort, setSort] = useState<SessionSort>("recent");
  const search = useDebounced(text.trim(), 300);
  const base = { ...query(), q: search || undefined, sort, limit: String(PAGE_SIZE) };
  const baseKey = JSON.stringify({ sourceKey, tick, base });
  const first = useDashboard<SessionPage>("sessions", base);
  const loadSeq = useRef(0);
  const [more, setMore] = useState<{ key: string; sessions: SessionSummary[]; cursor?: string; loadedMore: boolean; error: unknown; loading: boolean }>({
    key: baseKey,
    sessions: [],
    loadedMore: false,
    error: null,
    loading: false,
  });
  const extra = more.key === baseKey ? more : { key: baseKey, sessions: [], cursor: undefined, loadedMore: false, error: null, loading: false };
  const nextCursor = extra.loadedMore ? extra.cursor : first.data?.nextCursor;

  const rows = useMemo(() => {
    const seen = new Set<string>();
    const out: SessionSummary[] = [];
    for (const session of [...(first.data?.sessions ?? []), ...extra.sessions]) {
      if (seen.has(session.sessionKey)) continue;
      seen.add(session.sessionKey);
      out.push(session);
    }
    return out;
  }, [first.data, extra.sessions]);

  const loadMore = () => {
    if (!nextCursor || first.loading || extra.loading) return;
    const seq = ++loadSeq.current;
    const key = baseKey;
    setMore({ ...extra, key, loading: true, error: null });
    dashboardGet<SessionPage>("sessions", { ...base, cursor: nextCursor })
      .then((page) =>
        setMore((previous) =>
          previous.key === key && loadSeq.current === seq
            ? {
              key,
              sessions: [...previous.sessions, ...page.sessions],
              cursor: page.nextCursor,
              loadedMore: true,
              error: null,
              loading: false,
            }
            : previous,
        ),
      )
      .catch((error: unknown) =>
        setMore((previous) =>
          previous.key === key && loadSeq.current === seq ? { ...previous, error, loading: false } : previous,
        ),
      );
  };

  const span = resolveRange(filters, timeZone);
  const filtered = activeFilterCount(filters, local) > 0;

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-3">
        <div className="relative w-full max-w-80">
          <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-ink-3" aria-hidden />
          <input
            type="search"
            value={text}
            onChange={(event) => setText(event.target.value)}
            placeholder={sessionsText().searchHint}
            aria-label={sessionsText().search}
            maxLength={100}
            className={cn(inputClass, "pl-9 pr-8")}
          />
          {text && (
            <button type="button" aria-label={sessionsText().clearSearch} onClick={() => setText("")} className="absolute right-2 top-1/2 -translate-y-1/2 rounded p-1 text-ink-3 hover:text-ink">
              <X className="h-3.5 w-3.5" />
            </button>
          )}
        </div>
        <ProjectPicker />
        <Segmented label={sessionsText().sort} value={sort} options={SORTS} onChange={setSort} />
        <span className="ml-auto text-xs text-ink-3">
          {first.data ? sessionsText().total({ rangeLabel: rangeLabel(filters, span), count: first.data.total }) : ""}
        </span>
      </div>

      <Card bodyClassName="p-0 pt-0">
        {!first.data ? (
          first.error ? (
            <LoadError error={first.error} onRetry={first.reload} />
          ) : (
            <div className="space-y-2 p-5">
              {Array.from({ length: 8 }, (_, i) => (
                <Skeleton key={i} className="h-9 w-full" />
              ))}
            </div>
          )
        ) : rows.length === 0 ? (
          <EmptyState
            title={search ? sessionsText().noMatches : sessionsText().empty}
            hint={
              search
                ? sessionsText().searchDescription
                : filtered
                  ? sessionsText().clearOrChange
                  : sessionsText().tryRange
            }
            action={
              filtered && !search ? (
                <Button size="sm" onClick={() => setFilters((previous) => ({ ...previous, devices: [], deviceScope: local ? "current" : "all", clients: [], models: [], projects: [] }))}>{sessionsText().clearFilters}</Button>
              ) : undefined
            }
          />
        ) : (
          <SessionTable rows={rows} timeZone={timeZone} onOpen={openSession} />
        )}
        {first.error && first.data ? <div className="px-5"><LoadError error={first.error} onRetry={first.reload} compact /></div> : null}
      </Card>

      {nextCursor && rows.length > 0 && (
        <div className="flex flex-col items-center gap-2">
          {extra.error ? <p className="text-xs text-bad">{errorMessage(extra.error)}</p> : null}
          <Button onClick={loadMore} disabled={extra.loading || first.loading}>
            {extra.loading ? sessionsText().loading : sessionsText().loadMore({ shown: rows.length, total: first.data?.total ?? 0 })}
          </Button>
        </div>
      )}
      <p className="text-center text-[11px] leading-5 text-ink-3">{sessionsText().privacy}</p>
    </div>
  );
}

function SessionTable({ rows, timeZone, onOpen }: { rows: SessionSummary[]; timeZone: string; onOpen: (key: string) => void }) {
  const text = sessionsText();
  const midPad = "px-2 min-[1200px]:px-1.5 min-[1320px]:px-2.5 min-[1400px]:px-3";
  const leadPad = "pl-[var(--card-px)] pr-2 min-[1200px]:pr-1.5 min-[1320px]:pr-2.5 min-[1400px]:pr-3";
  const trailPad = "pl-2 min-[1200px]:pl-1.5 min-[1320px]:pl-2.5 min-[1400px]:pl-3 pr-[var(--card-px)]";
  const thBase = "py-[var(--table-cell-y)] text-left text-xs font-medium text-ink-3 whitespace-nowrap";
  const tdBase = "py-[var(--table-cell-y)] whitespace-nowrap";
  const th = cn(midPad, thBase);
  const td = cn(midPad, tdBase);
  return (
    <div className="overflow-x-auto">
      <table className="w-full text-[13px]">
        <thead className="border-b border-line">
          <tr>
            <th scope="col" className={cn(leadPad, thBase, "min-w-[170px] min-[1100px]:min-w-[190px] min-[1360px]:min-w-[220px]")}>{text.session}</th>
            <th scope="col" className={cn(th, "hidden min-[1200px]:table-cell")}>{text.device}</th>
            <th scope="col" className={th}>{text.model}</th>
            <th scope="col" className={cn(th, "text-right")}>{text.totalTokens}</th>
            <th scope="col" className={cn(th, "hidden text-right min-[1200px]:table-cell")}>{text.cacheRead}</th>
            <th scope="col" className={cn(th, "text-right")}>{text.output}</th>
            <th scope="col" className={cn(th, "text-right")}>
              <Tip content={text.tpsHint}>
                <span
                  tabIndex={0}
                  className="inline-block cursor-help rounded-sm underline decoration-dotted decoration-current/45 underline-offset-[3px] transition-colors hover:text-ink-2 focus-visible:text-ink"
                >
                  {text.tps}
                </span>
              </Tip>
            </th>
            <th scope="col" className={cn(th, "text-right")}>{text.cost}</th>
            <th scope="col" className={cn(th, "text-right")}>{text.turns}</th>
            <th scope="col" className={cn(trailPad, thBase, "text-right")}>{text.lastUsed}</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((session) => {
            const tps = tpsNumber(session.outputTps);
            return (
              <tr
                key={session.sessionKey}
                tabIndex={0}
                onClick={() => onOpen(session.sessionKey)}
                onKeyDown={(event) => {
                  if (event.key === "Enter" || event.key === " ") {
                    event.preventDefault();
                    onOpen(session.sessionKey);
                  }
                }}
                className="cursor-default border-b border-line/60 last:border-0 hover:bg-surface-2/60 focus-visible:bg-surface-2/60"
              >
                <td data-session-primary className={cn(leadPad, tdBase, "max-w-[210px] min-[1100px]:max-w-[250px] min-[1200px]:max-w-[205px] min-[1360px]:max-w-[300px]")}>
                  <Tip content={session.title || clientLabel(session.client)}>
                    <div className="flex min-w-0 items-center gap-2 font-medium text-ink">
                      <IdentityIcon icon={clientIcon(session.client)} color={clientColor(session.client)} label={clientLabel(session.client)} className="h-4 w-4" />
                      <span className="min-w-0 truncate">{session.title || clientLabel(session.client)}</span>
                    </div>
                  </Tip>
                  <div className="mt-1 flex min-w-0 items-center gap-x-1.5 text-[11px] leading-4 text-ink-3">
                    <Tip content={text.sessionIdentity({ tool: clientLabel(session.client), deviceName: session.deviceName, models: session.models.join(formatText().listSeparator) || text.unknownModel, sessionId: session.sessionId })}>
                      <span className="min-w-0 truncate">
                        {session.projectLabel && session.projectLabel !== NO_PROJECT_KEY ? <span>{session.projectLabel} · </span> : null}
                        {session.models.length ? <ModelName id={session.models[0]!} className="inline-flex" /> : clientLabel(session.client)}
                        {session.models.length > 1 ? <span> +{session.models.length - 1}</span> : null}
                        <span className="min-[1200px]:hidden"> · {session.deviceName}</span>
                        <span> · </span>
                        <span className="font-mono">{shortId(session.sessionId, 10)}</span>
                      </span>
                    </Tip>
                    {session.subagentCount > 0 ? <Badge className="shrink-0 py-0">{text.subagentCount({ subagentCount: session.subagentCount })}</Badge> : null}
                  </div>
                </td>
                <td className={cn(td, "hidden max-w-[104px] truncate text-ink-2 min-[1200px]:table-cell min-[1360px]:max-w-[144px]")}>{session.deviceName}</td>
                <td className={cn(td, "max-w-[138px] text-ink-2 min-[1100px]:max-w-[152px] min-[1200px]:max-w-[136px] min-[1360px]:max-w-[180px]")}>
                  <Tip content={session.models.join(formatText().listSeparator) || "—"}>
                    <span className="inline-flex max-w-full min-w-0 items-center gap-1">
                      {session.models.length ? <ModelName id={session.models[0]!} className="min-w-0" /> : "—"}
                      {session.models.length > 1 ? <span className="shrink-0 text-ink-3">+{session.models.length - 1}</span> : null}
                    </span>
                  </Tip>
                </td>
                <td className={cn(td, "text-right font-medium text-ink")}>
                  <Num value={session.totalTokens} plain />
                </td>
                <td className={cn(td, "hidden text-right text-ink-2 min-[1200px]:table-cell")}>
                  <Num value={session.cacheReadTokens} plain />
                </td>
                <td className={cn(td, "text-right text-ink-2")}>
                  <Num value={session.outputTokens} plain />
                </td>
                <td
                  data-testid="session-output-tps"
                  className={cn(td, "num text-right", tps === "—" ? "text-ink-3" : "text-ink-2")}
                >
                  {tps}
                </td>
                <td className={cn(td, "num text-right text-ink-2")}>{usd(session.costUsd)}</td>
                <td className={cn(td, "num text-right text-ink-2")}>{exact(session.turnCount)}</td>
                <td className={cn(trailPad, tdBase, "text-right text-ink-2")}>
                  <Tip content={text.timestamps({ firstUsed: dateTime(session.startedAt, timeZone), lastUsed: dateTime(session.lastUsedAt, timeZone) })}>
                    <span>{relativeTime(session.lastUsedAt)}</span>
                  </Tip>
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

function ProjectPicker() {
  const { filters, setFilters, options } = useData();
  const selected = filters.projects;
  const single = selected.length === 1 ? options?.projects.find(option => option.key === selected[0]) : undefined;
  const label = selected.length === 0
    ? sessionsText().allProjects
    : selected.length === 1
      ? (single ? projectName(single.key, single.label) : sessionsText().selectedProject)
      : sessionsText().selectedProjects({ selectedCount: selected.length });
  const toggle = (key: string) => setFilters((previous) => ({
    ...previous,
    projects: previous.projects.includes(key)
      ? previous.projects.filter((item) => item !== key)
      : [...previous.projects, key],
  }));
  return (
    <Popover>
      <PopoverTrigger asChild>
        <Button aria-label={sessionsText().filterProject} className="max-w-52">
          <Folder className="h-3.5 w-3.5" aria-hidden />
          <span className="truncate">{label}</span>
          <ChevronDown className="ml-auto h-3.5 w-3.5 shrink-0" aria-hidden />
        </Button>
      </PopoverTrigger>
      <PopoverContent align="start" className="w-64 p-2">
        <div className="flex items-center justify-between px-2 pb-1 text-xs text-ink-3">
          <span>{sessionsText().project}</span>
          {selected.length > 0 ? (
            <button type="button" className="text-primary hover:underline" onClick={() => setFilters((previous) => ({ ...previous, projects: [] }))}>{sessionsText().clear}</button>
          ) : null}
        </div>
        {!options ? <p className="px-2 py-4 text-center text-xs text-ink-3">{sessionsText().loadingProjects}</p> : options.projects.length === 0 ? (
          <p className="px-2 py-4 text-center text-xs text-ink-3">{sessionsText().noProjects}</p>
        ) : (
          <ul className="max-h-64 space-y-px overflow-y-auto">
            {options.projects.map((option) => {
              const checked = selected.includes(option.key);
              return (
                <li key={option.key}>
                  <button
                    type="button"
                    role="checkbox"
                    aria-checked={checked}
                    onClick={() => toggle(option.key)}
                    className="flex h-8 w-full items-center gap-2 rounded-md px-2 text-left text-[13px] hover:bg-surface-2"
                  >
                    <span className={cn("flex h-3.5 w-3.5 shrink-0 items-center justify-center rounded border", checked ? "border-primary bg-primary text-primary-ink" : "border-line")}>
                      {checked ? <Check className="h-3 w-3" strokeWidth={3} aria-hidden /> : null}
                    </span>
                    <span className="min-w-0 flex-1 truncate">{option.key === NO_PROJECT_KEY ? sessionsText().untagged : projectName(option.key, option.label)}</span>
                  </button>
                </li>
              );
            })}
          </ul>
        )}
      </PopoverContent>
    </Popover>
  );
}
