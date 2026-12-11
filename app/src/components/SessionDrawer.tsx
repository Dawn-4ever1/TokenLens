import { sessionDrawerText } from "../i18n/zh-CN/sessionDrawer";
import { useCallback, useState } from "react";
import { compact, credits, dateTime, duration, exact, percent, shortId, toMs, usd } from "@/lib/format";
import { useData, useDashboard } from "@/lib/data";
import { clientLabel, TOKEN_PARTS } from "@/lib/labels";
import type { Palette } from "@/lib/colors";
import type { SessionDetail, SessionTurn } from "@/lib/types";
import { Chart, baseOption, type ChartOption } from "./Chart";
import { Composition } from "./Composition";
import { ClientName, LoadError, ModelName, Num, Stat } from "./common";
import { Badge, Sheet, Skeleton, Tip, cn } from "./ui";

const TURN_LIMIT = 300;

export function SessionDrawer({ sessionKey, onClose }: { sessionKey: string | null; onClose: () => void }) {
  const { data, error, reload } = useDashboard<SessionDetail>(sessionKey ? `sessions/${sessionKey}` : null);
  const detail = data && data.session.sessionKey === sessionKey ? data : null;
  const s = detail?.session;
  return (
    <Sheet
      open={sessionKey !== null}
      onOpenChange={(open) => !open && onClose()}
      title={s?.title || (s ? <ClientName id={s.client} label={clientLabel(s.client)} /> : sessionDrawerText().title)}
      description={s ? <span className="num">{sessionDrawerText().sessionIdentity({ deviceName: s.deviceName, sessionId: shortId(s.sessionId, 12), projectSuffix: s.projectLabel ? ` · ${s.projectLabel}` : "" })}</span> : undefined}
    >
      {!detail && error ? (
        <LoadError error={error} onRetry={reload} />
      ) : !detail ? (
        <div className="space-y-4">
          <Skeleton className="h-16" />
          <Skeleton className="h-24" />
          <Skeleton className="h-64" />
        </div>
      ) : (
        <SessionBody detail={detail} />
      )}
    </Sheet>
  );
}

function SessionBody({ detail }: { detail: SessionDetail }) {
  const { timeZone } = useData();
  const s = detail.session;
  const [showAll, setShowAll] = useState(false);
  const span = Math.max(0, (toMs(s.lastUsedAt) ?? 0) - (toMs(s.startedAt) ?? 0));
  const turns = showAll ? detail.turns : detail.turns.slice(0, TURN_LIMIT);
  return (
    <div className="space-y-6">
      <div className="grid grid-cols-3 gap-4 min-[700px]:grid-cols-6">
        <Stat label={sessionDrawerText().totalTokens}>
          <Num value={s.totalTokens} />
        </Stat>
        <Stat label={sessionDrawerText().cost} hint={s.unpricedTokens > 0 ? sessionDrawerText().unpriced({ tokens: compact(s.unpricedTokens) }) : undefined}>
          {usd(s.costUsd)}
        </Stat>
        <Stat label={sessionDrawerText().turns}>{exact(s.turnCount)}</Stat>
        <Stat label={sessionDrawerText().subagents}>{exact(s.subagentCount)}</Stat>
        <Stat label={sessionDrawerText().duration}>{duration(span)}</Stat>
        <Stat label={sessionDrawerText().cacheHit}>{percent(s.cacheHitRate)}</Stat>
      </div>
      <div className="flex flex-wrap items-center gap-2 text-xs text-ink-3">
        <span className="num">
          {dateTime(s.startedAt, timeZone, true, true)} → {dateTime(s.lastUsedAt, timeZone, true, true)}
        </span>
        {s.credits !== null && <Badge tone="accent">Qoder credits {credits(s.credits)}</Badge>}
      </div>
      <section>
        <h3 className="mb-2 text-[13px] font-medium text-ink">{sessionDrawerText().breakdown}</h3>
        <Composition value={s} dense />
      </section>
      <section>
        <h3 className="mb-1 text-[13px] font-medium text-ink">{sessionDrawerText().models}</h3>
        <div className="flex flex-wrap gap-1.5">
          {s.models.map((model) => (
            <Tip key={model} content={model}>
              <span>
              <Badge><ModelName id={model} /></Badge>
              </span>
            </Tip>
          ))}
        </div>
      </section>
      {detail.turns.length > 1 && (
        <section>
          <h3 className="mb-1 text-[13px] font-medium text-ink">{sessionDrawerText().perTurn}</h3>
          <TurnChart turns={detail.turns} />
        </section>
      )}
      <section>
        <h3 className="mb-2 text-[13px] font-medium text-ink">{sessionDrawerText().turnDetails}{" "}<span className="num font-normal text-ink-3">{sessionDrawerText().visibleTurns({ count: detail.turns.length, truncated: detail.truncated })}</span>
        </h3>
        <TurnTable turns={turns} timeZone={timeZone} />
        {!showAll && detail.turns.length > TURN_LIMIT && (
          <button type="button" className="mt-2 text-xs text-primary hover:underline" onClick={() => setShowAll(true)}>{sessionDrawerText().showAll({ count: detail.turns.length })}</button>
        )}
      </section>
      {detail.subagents.length > 0 && (
        <section>
          <h3 className="mb-2 text-[13px] font-medium text-ink">{sessionDrawerText().subagentCount({ count: detail.subagents.length })}</h3>
          <div className="overflow-hidden rounded-lg border border-line">
            <table className="w-full text-left text-xs">
              <thead className="bg-surface-2 text-ink-3">
                <tr>
                  <th className="px-3 py-2 font-medium">{sessionDrawerText().subagents}</th>
                  <th className="px-3 py-2 font-medium">{sessionDrawerText().models}</th>
                  <th className="px-3 py-2 text-right font-medium">tokens</th>
                  <th className="px-3 py-2 text-right font-medium">{sessionDrawerText().turns}</th>
                  <th className="px-3 py-2 text-right font-medium">{sessionDrawerText().start}</th>
                </tr>
              </thead>
              <tbody className="num">
                {detail.subagents.map((sub) => (
                  <tr key={sub.sessionId} className="border-t border-line">
                    <td className="px-3 py-1.5 text-ink-2">{shortId(sub.sessionId, 10)}</td>
                    <td className="px-3 py-1.5 text-ink-2">
                      <div className="flex min-w-0 flex-wrap gap-1.5">
                        {sub.models.map((model) => <ModelName key={model} id={model} />)}
                      </div>
                    </td>
                    <td className="px-3 py-1.5 text-right">
                      <Num value={sub.totalTokens} />
                    </td>
                    <td className="px-3 py-1.5 text-right">{sub.turnCount}</td>
                    <td className="px-3 py-1.5 text-right text-ink-3">{dateTime(sub.startedAt, timeZone)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}
      <p className="text-xs leading-5 text-ink-3">{sessionDrawerText().privacyHint}</p>
    </div>
  );
}

function TurnChart({ turns }: { turns: SessionTurn[] }) {
  const option = useCallback(
    (palette: Palette): ChartOption => ({
      ...baseOption(palette),
      grid: { left: 4, right: 4, top: 8, bottom: 4, containLabel: true },
      xAxis: { type: "category", data: turns.map((turn) => turn.index), axisLine: { lineStyle: { color: palette.border } }, axisTick: { show: false }, axisLabel: { color: palette.ink3, fontSize: 10 } },
      yAxis: { type: "value", splitLine: { lineStyle: { color: palette.grid } }, axisLabel: { color: palette.ink3, fontSize: 10, formatter: (v: number) => compact(v) } },
      tooltip: {
        ...(baseOption(palette).tooltip as object),
        trigger: "axis",
        axisPointer: { type: "shadow" },
        valueFormatter: (v: number) => exact(v),
      },
      series: TOKEN_PARTS.map((part) => ({
        name: part.label,
        type: "bar",
        stack: "tokens",
        barMaxWidth: 18,
        color: palette.resolve(part.color),
        data: turns.map((turn) => turn[part.key]),
      })),
    }),
    [turns],
  );
  return <Chart option={option} height={160} label={sessionDrawerText().chartDescription} />;
}

function TurnTable({ turns, timeZone }: { turns: SessionTurn[]; timeZone: string }) {
  const showReasoning = turns.some((turn) => turn.reasoningTokens > 0);
  return (
    <div className="overflow-x-auto rounded-lg border border-line">
      <table className={cn("w-full text-left text-xs", showReasoning ? "min-w-[680px]" : "min-w-[620px]")}>
        <thead className="bg-surface-2 text-ink-3">
          <tr>
            <th className="px-3 py-2 font-medium">#</th>
            <th className="px-3 py-2 font-medium">{sessionDrawerText().time}</th>
            <th className="px-3 py-2 font-medium">{sessionDrawerText().models}</th>
            <th className="px-3 py-2 text-right font-medium">{sessionDrawerText().input}</th>
            <th className="px-3 py-2 text-right font-medium">{sessionDrawerText().output}</th>
            {showReasoning && <th className="px-3 py-2 text-right font-medium">{sessionDrawerText().reasoning}</th>}
            <th className="px-3 py-2 text-right font-medium">{sessionDrawerText().cacheRead}</th>
            <th className="px-3 py-2 text-right font-medium">{sessionDrawerText().cacheWrite}</th>
            <th className="px-3 py-2 text-right font-medium">{sessionDrawerText().elapsed}</th>
          </tr>
        </thead>
        <tbody className="num">
          {turns.map((turn) => (
            <tr key={turn.index} className="border-t border-line">
              <td className="px-3 py-1.5 text-ink-3">{turn.index}</td>
              <td className="whitespace-nowrap px-3 py-1.5 text-ink-2">
                {dateTime(turn.startedAt, timeZone)}
                {turn.isSubagent && (
                  <Badge tone="primary" className="ml-1.5">{sessionDrawerText().subagents}</Badge>
                )}
              </td>
              <td className="max-w-40 truncate px-3 py-1.5 text-ink-2">
                <div className="flex min-w-0 flex-wrap gap-1.5">
                  {turn.models.map((model) => <ModelName key={model} id={model} />)}
                </div>
              </td>
              <td className="px-3 py-1.5 text-right">
                <Num value={turn.inputTokens} />
              </td>
              <td className="px-3 py-1.5 text-right">
                <Num value={turn.outputTokens} />
              </td>
              {showReasoning && (
                <td className="px-3 py-1.5 text-right">
                  <Num value={turn.reasoningTokens} />
                </td>
              )}
              <td className="px-3 py-1.5 text-right">
                <Num value={turn.cacheReadTokens} />
              </td>
              <td className="px-3 py-1.5 text-right">
                <Num value={turn.cacheWriteTokens} />
              </td>
              <td className="px-3 py-1.5 text-right text-ink-3">{duration(turn.durationMs)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
