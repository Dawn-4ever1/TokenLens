import { sessionDrawerText } from "../i18n/zh-CN/sessionDrawer";
import { useCallback, useMemo, useState } from "react";
import { compact, credits, dateTime, duration, exact, latency, percent, shortId, toMs, tokensPerSecond, usd } from "@/lib/format";
import { useData, useDashboard } from "@/lib/data";
import { clientLabel, TOKEN_PARTS } from "@/lib/labels";
import { cacheShiftTurns, subagentShares } from "@/lib/sessionInsights";
import { summarizeSessionSpeed, turnAvgTtftMs, turnOutputTps, turnToolMs, type SessionSpeedSummary } from "@/lib/speed";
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
  const speed = useMemo(() => summarizeSessionSpeed(detail), [detail]);
  const cacheShifts = useMemo(() => cacheShiftTurns(detail.turns, detail.truncated), [detail.turns, detail.truncated]);
  const shares = subagentShares(detail);
  const text = sessionDrawerText();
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
        {(s.subagentCount > 0 || detail.subagents.length > 0) && (
          <div className="mt-3 flex flex-wrap items-baseline gap-x-4 gap-y-1 text-xs" data-testid="subagent-shares">
            <span className="text-ink-3">{text.subagentShare}</span>
            <span className="inline-flex items-baseline gap-1.5">
              <span className="text-ink-3">Tokens</span>
              <span className="num font-medium text-ink" data-testid="subagent-token-share">{percent(shares.tokens)}</span>
            </span>
            <span className="inline-flex items-baseline gap-1.5">
              <span className="text-ink-3">{text.cost}</span>
              <Tip content={shares.cost === null && !detail.truncated ? text.unavailableCostShare : null}>
                <span tabIndex={shares.cost === null && !detail.truncated ? 0 : undefined} className="num font-medium text-ink" data-testid="subagent-cost-share">{percent(shares.cost)}</span>
              </Tip>
            </span>
          </div>
        )}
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
      <SpeedSummary speed={speed} client={s.client} />
      {detail.turns.length > 1 && (
        <section>
          <h3 className="mb-1 text-[13px] font-medium text-ink">{sessionDrawerText().perTurn}</h3>
          <TurnChart turns={detail.turns} />
        </section>
      )}
      <section>
        <h3 className="mb-2 text-[13px] font-medium text-ink">{sessionDrawerText().turnDetails}{" "}<span className="num font-normal text-ink-3">{sessionDrawerText().visibleTurns({ count: detail.turns.length, truncated: detail.truncated })}</span>
        </h3>
        <TurnTable turns={turns} timeZone={timeZone} truncated={detail.truncated} cacheShifts={cacheShifts} />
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

function SpeedSummary({ speed, client }: { speed: SessionSpeedSummary; client: string }) {
  const text = sessionDrawerText();
  const reason = speed.unavailableReason
    ? speed.unavailableReason === "unsupported_source"
      ? text.speedUnavailable.unsupported_source({ source: clientLabel(client) })
      : text.speedUnavailable[speed.unavailableReason]
    : null;
  const tpsText = tokensPerSecond(speed.outputTps);
  const ttftText = latency(speed.avgTtftMs);
  const modelText =
    speed.modelDurationMs !== null
      ? duration(speed.modelDurationMs)
      : speed.partialModelDurationMs !== null
        ? text.partialDuration(duration(speed.partialModelDurationMs))
        : "—";
  const toolText = speed.toolDurationMs !== null ? duration(speed.toolDurationMs) : "—";
  const turnsText = speed.truncated ? "—" : `${speed.validMainTurns}/${speed.totalMainTurns}`;

  return (
    <section
      aria-label={text.speedSummary}
      data-testid="session-speed-summary"
      className="border-y border-line py-3"
    >
      <div className="flex flex-wrap items-start gap-x-6 gap-y-2.5">
        <SpeedMetric testId="speed-output-tps" label={text.speedOutputTps} value={tpsText} emphasis />
        <SpeedMetric testId="speed-avg-ttft" label={text.speedAvgTtft} hint={text.speedAvgTtftHint} value={ttftText} />
        <SpeedMetric testId="speed-model-duration" label={text.speedModelDuration} hint={text.speedModelDurationHint} value={modelText} />
        <SpeedMetric testId="speed-tool-duration" label={text.speedToolDuration} hint={text.speedToolDurationHint} value={toolText} />
        <SpeedMetric testId="speed-countable-turns" label={text.speedCountableTurns} value={turnsText} />
      </div>
      {reason && (
        <p data-testid="speed-unavailable-reason" className="mt-2 text-[11px] leading-4 text-ink-2">
          {reason}
        </p>
      )}
      <p data-testid="speed-note" className={cn("text-[11px] leading-4 text-ink-3", reason ? "mt-0.5" : "mt-2")}>
        {text.speedNote}
      </p>
    </section>
  );
}

function SpeedMetric({
  testId,
  label,
  hint,
  value,
  emphasis = false,
}: {
  testId: string;
  label: string;
  hint?: string;
  value: string;
  emphasis?: boolean;
}) {
  const empty = value === "—";
  return (
    <div className="min-w-0" data-testid={testId}>
      <div className="text-[11px] leading-4 text-ink-3">
        {hint ? (
          <Tip content={hint}>
            <span
              tabIndex={0}
              className="inline-block cursor-help rounded-sm underline decoration-dotted decoration-current/45 underline-offset-[3px] transition-colors hover:text-ink-2 focus-visible:text-ink"
            >
              {label}
            </span>
          </Tip>
        ) : (
          label
        )}
      </div>
      <div
        className={cn(
          "num mt-0.5 whitespace-nowrap text-[13px] leading-5",
          empty ? "font-medium text-ink-3" : emphasis ? "font-semibold text-ink" : "font-medium text-ink",
        )}
      >
        {value}
      </div>
    </div>
  );
}

function formatTurnModelDuration(turn: SessionTurn, text: ReturnType<typeof sessionDrawerText>): string {
  const positive = typeof turn.durationMs === "number" && Number.isFinite(turn.durationMs) && turn.durationMs > 0;
  if (turn.durationComplete === false) {
    return positive ? text.partialDuration(duration(turn.durationMs)) : "—";
  }
  return positive ? duration(turn.durationMs) : "—";
}

function TurnTable({ turns, timeZone, truncated, cacheShifts }: {
  turns: SessionTurn[];
  timeZone: string;
  truncated: boolean;
  cacheShifts: ReadonlySet<number>;
}) {
  const showReasoning = turns.some((turn) => turn.reasoningTokens > 0);
  const text = sessionDrawerText();
  const th = "px-2 py-2 font-medium first:pl-3 last:pr-3";
  const td = "px-2 py-1.5 first:pl-3 last:pr-3";
  return (
    <div className="overflow-x-auto rounded-lg border border-line">
      <table className={cn("w-full text-left text-xs", showReasoning ? "min-w-[660px]" : "min-w-[600px]")}>
        <thead className="bg-surface-2 text-ink-3">
          <tr>
            <th className={th}>#</th>
            <th className={th}>{text.time}</th>
            <th className={th}>{text.models}</th>
            <th className={cn(th, "text-right")}>{text.input}</th>
            <th className={cn(th, "text-right")}>{text.output}</th>
            {showReasoning && <th className={cn(th, "text-right")}>{text.reasoning}</th>}
            <th className={cn(th, "text-right")}>{text.cacheRead}</th>
            <th className={cn(th, "text-right")}>{text.cacheWrite}</th>
            <th className={cn(th, "whitespace-nowrap text-right")}>
              {text.elapsedTps}
            </th>
          </tr>
        </thead>
        <tbody className="num">
          {turns.map((turn) => {
            const tps = turnOutputTps(turn, truncated);
            const ttft = turnAvgTtftMs(turn, truncated);
            const toolMs = turnToolMs(turn, truncated);
            const hasTool = toolMs !== null && toolMs > 0;
            const modelDur = formatTurnModelDuration(turn, text);
            const tipParts: string[] = [];
            if (tps !== null && turn.decodeTokens !== undefined && turn.decodeMs !== undefined) {
              tipParts.push(text.turnTipDecode({ tps: tokensPerSecond(tps), tokens: exact(turn.decodeTokens), duration: latency(turn.decodeMs) }));
            }
            if (ttft !== null && turn.ttftSteps !== undefined) {
              tipParts.push(text.turnTipTtft({ ttft: latency(ttft), steps: turn.ttftSteps }));
            }
            if (modelDur !== "—") {
              tipParts.push(text.turnTipModel(modelDur));
            }
            if (hasTool) {
              tipParts.push(text.turnTipTool(duration(toolMs)));
            }
            const timingTip = tipParts.length > 0 ? tipParts.join(" · ") : null;
            return (
              <tr key={turn.index} className="border-t border-line">
                <td className={cn(td, "text-ink-3")}>{turn.index}</td>
                <td className={cn(td, "whitespace-nowrap text-ink-2")}>
                  {dateTime(turn.startedAt, timeZone)}
                  {turn.isSubagent && (
                    <Badge tone="primary" className="ml-1.5">{text.subagents}</Badge>
                  )}
                </td>
                <td className={cn(td, "max-w-40 truncate text-ink-2")}>
                  <div className="flex min-w-0 flex-wrap gap-1.5">
                    {turn.models.map((model) => <ModelName key={model} id={model} />)}
                  </div>
                  {cacheShifts.has(turn.index) && (
                    <Tip content={text.cacheShiftHint}>
                      <span tabIndex={0} className="mt-0.5 block cursor-help whitespace-normal text-[11px] leading-4 text-ink-3" data-testid="turn-cache-shift">
                        {text.cacheShift}
                      </span>
                    </Tip>
                  )}
                </td>
                <td className={cn(td, "text-right")}>
                  <Num value={turn.inputTokens} />
                </td>
                <td className={cn(td, "text-right")}>
                  <Num value={turn.outputTokens} />
                </td>
                {showReasoning && (
                  <td className={cn(td, "text-right")}>
                    <Num value={turn.reasoningTokens} />
                  </td>
                )}
                <td className={cn(td, "text-right")}>
                  <Num value={turn.cacheReadTokens} />
                </td>
                <td className={cn(td, "text-right")}>
                  <Num value={turn.cacheWriteTokens} />
                </td>
                <td className={cn(td, "whitespace-nowrap text-right")} data-testid="turn-elapsed-tps">
                  <Tip content={timingTip}>
                    <div tabIndex={timingTip ? 0 : undefined} className={cn("inline-block text-right", timingTip && "cursor-help")}>
                      <div className={cn("leading-4", modelDur === "—" ? "text-ink-3" : "text-ink-2")} data-testid="turn-duration">
                        {hasTool ? text.turnModelTime(modelDur) : modelDur}
                      </div>
                      {hasTool && (
                        <div className="text-[11px] leading-4 text-ink-3" data-testid="turn-tool-duration">
                          {text.turnToolTime(duration(toolMs))}
                        </div>
                      )}
                      <div className={cn("text-[11px] leading-4", tps === null ? "text-ink-3" : "font-medium text-ink-2")} data-testid="turn-tps">
                        {tokensPerSecond(tps)}
                      </div>
                    </div>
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
