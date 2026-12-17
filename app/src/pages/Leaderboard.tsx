import { useNotice } from "../i18n/react";
import { leaderboardText } from "../i18n/zh-CN/leaderboard";
import { ArrowRight, RefreshCw, ShieldCheck, Trophy } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { LoadError, Num, ShareBar } from "@/components/common";
import { Badge, Button, Card, EmptyState, Segmented, Skeleton, Tip, cn } from "@/components/ui";
import { app, errorMessage } from "@/lib/api";
import { ConnectServer } from "./Pairing";
import { dayLabel, exact } from "@/lib/format";
import { useNav } from "@/lib/nav";
import { useStatus } from "@/lib/status";
import { ApiError, type Leaderboard as LeaderboardData, type LeaderboardPeriod, type LeaderboardSource } from "@/lib/types";
import {
  LeaderboardActionDialog,
  ProfileAvatar,
  PublicProfileIdentity,
  type LeaderboardDialogAction,
  type MembershipSubmitPayload,
} from "./LeaderboardIdentity";
import {
  boardProfileOf,
  pendingChangeNotice,
  type PendingMembershipTarget,
} from "./leaderboardProfile";

type LeaderboardRow = LeaderboardData["entries"][number];

const MAX_ROWS = 50;

const PERIODS: { key: LeaderboardPeriod; label: string }[] = [
  { key: "today", get label() { return leaderboardText().today; } },
  { key: "week", get label() { return leaderboardText().week; } },
  { key: "month", get label() { return leaderboardText().month; } },
];

function requiresLogin(error: unknown): boolean {
  return error instanceof ApiError && ["not_signed_in", "unauthorized", "account_mismatch"].includes(error.kind);
}

function isUnsupportedServerError(error: unknown): boolean {
  if (!(error instanceof ApiError)) return false;
  return error.kind === "not_found" || error.status === 404 || error.status === 405 || error.status === 501;
}

function formatRangeMeta(from: string, to: string, timeZone: string): string {
  const range = from === to ? dayLabel(to, true) : `${dayLabel(from, true)} – ${dayLabel(to)}`;
  return leaderboardText().rangeWithZone({ range, timeZone });
}

export function Leaderboard() {
  const { status } = useStatus();
  const { go } = useNav();
  const t = leaderboardText();

  if (!status) return null;
  if (status.mode !== "server" || !status.accountEmail || !status.server) {
    return (
      <div className="mx-auto max-w-3xl" data-testid="leaderboard-page">
        <Card data-testid="leaderboard-cloud-gate">
          <div className="flex flex-col items-center gap-3 px-4 py-10 text-center">
            <span className="flex h-11 w-11 items-center justify-center rounded-full bg-primary-soft text-primary">
              <Trophy className="h-5 w-5" aria-hidden />
            </span>
            <h2 className="display text-base text-ink">{t.cloudGateTitle}</h2>
            <p className="max-w-md text-[13px] leading-6 text-ink-2">
              {status.mode === "server" ? t.cloudGatePairHint : t.cloudGateLocalHint}
            </p>
            <div className="pt-1">
              <Button variant="primary" onClick={() => go("cloud")}>
                {t.goToCloud}
                <ArrowRight className="h-3.5 w-3.5" aria-hidden />
              </Button>
            </div>
          </div>
        </Card>
      </div>
    );
  }

  // A different source must never inherit another account's data or pending dialog.
  return <AccountBoard key={JSON.stringify([status.server, status.accountEmail, status.deviceId])}
    server={status.server} email={status.accountEmail} />;
}

function AccountBoard({ server, email }: LeaderboardSource) {
  const t = leaderboardText();
  const mountedRef = useRef(true);
  const [signingIn, setSigningIn] = useState(false);
  const pendingTarget = useRef<PendingMembershipTarget | null>(null);
  const [notice, setNotice] = useState<"unconfirmed" | "notApplied" | "membershipChanged" | "checkAvatar" | null>(null);
  const [linkError, setLinkError] = useNotice(null);
  const [period, setPeriod] = useState<LeaderboardPeriod>("week");
  const [revision, setRevision] = useState(0);
  const [data, setData] = useState<LeaderboardData | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [dialog, setDialog] = useState<LeaderboardDialogAction | null>(null);
  const [toggling, setToggling] = useState(false);
  const [actionError, setActionError] = useNotice(null);
  const loading = !data && !error;

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  // A response from an earlier period or refresh cannot replace the current result.
  useEffect(() => {
    let active = true;
    void app.leaderboard({ server, email }, period).then(
      board => {
        if (!active) return;
        if (pendingTarget.current !== null) {
          setNotice(pendingChangeNotice(board, pendingTarget.current));
          pendingTarget.current = null;
        }
        setData(board);
      },
      reason => { if (active) setError(reason); },
    );
    return () => { active = false; };
  }, [server, email, period, revision]);

  function reload(nextPeriod = period) {
    setData(null);
    setError(null);
    setLinkError(null);
    setPeriod(nextPeriod);
    setRevision(value => value + 1);
  }

  const handlePreviewAuthError = useCallback((reason: unknown) => {
    if (!mountedRef.current) return;
    setData(null);
    setDialog(null);
    setActionError(null);
    setError(reason);
  }, [setActionError]);

  const openGitHub = useCallback((login: string) => {
    const trimmed = login.trim();
    if (!trimmed) return;
    setLinkError(null);
    void app.openGitHubProfile(trimmed).catch((reason) => {
      if (mountedRef.current) setLinkError(() => errorMessage(reason));
    });
  }, [setLinkError]);

  async function submitMembership(payload: MembershipSubmitPayload): Promise<"expired" | void> {
    if (toggling || !data) return;
    const source: LeaderboardSource = { server, email };
    let target: PendingMembershipTarget;
    let request: Promise<{ joined: boolean }>;

    switch (payload.kind) {
      case "join-anonymous":
        if (data.joined) return;
        target = { joined: true, mode: "anonymous" };
        // Another device may already have published while this dialog was open.
        request = app.setLeaderboardJoined(source, true, data.supportsProfiles ? null : undefined);
        break;
      case "join-public":
        if (data.joined) return;
        target = { joined: true, mode: "public", profile: payload.profile };
        request = app.setLeaderboardJoined(source, true, payload.profile);
        break;
      case "edit-anonymous":
        if (!data.joined) return;
        target = { joined: true, mode: "anonymous" };
        request = app.setLeaderboardJoined(source, true, null, data.alias ?? "");
        break;
      case "edit-public":
        if (!data.joined) return;
        target = { joined: true, mode: "public", profile: payload.profile };
        request = app.setLeaderboardJoined(source, true, payload.profile, data.alias ?? "");
        break;
      case "leave":
        if (!data.joined) return;
        target = { joined: false };
        request = app.setLeaderboardJoined(source, false);
        break;
    }

    setToggling(true);
    setNotice(null);
    setLinkError(null);
    setActionError(null);
    try {
      await request;
      if (!mountedRef.current) return;
      setDialog(null);
      reload();
    } catch (reason) {
      if (!mountedRef.current) return;
      if (requiresLogin(reason) || isUnsupportedServerError(reason)) {
        setData(null);
        setDialog(null);
        setError(reason);
      } else if (reason instanceof ApiError && reason.kind === "forbidden") {
        setActionError(() => leaderboardText().sharedSpace);
      } else if (reason instanceof ApiError && reason.status === 412) {
        setDialog(null);
        setNotice("membershipChanged");
        reload();
      } else if (reason instanceof ApiError && reason.status === 409) {
        return "expired";
      } else if (reason instanceof ApiError && reason.kind === "bad_request") {
        setActionError(() => leaderboardText().invalidProfile);
      } else if (reason instanceof ApiError && reason.kind === "rate_limited") {
        setActionError(() => errorMessage(reason));
      } else {
        // The server may have committed even though its reply was lost.
        pendingTarget.current = target;
        setNotice("unconfirmed");
        setDialog(null);
        reload();
      }
    } finally {
      if (mountedRef.current) setToggling(false);
    }
  }

  const supportsProfiles = Boolean(data?.supportsProfiles);
  const myProfile = data ? boardProfileOf(data) : null;
  const visibleEntries = data ? data.entries.slice(0, MAX_ROWS) : [];
  const meInTable = visibleEntries.some((entry) => entry.isMe);
  const rangeMeta = data ? formatRangeMeta(data.from, data.to, data.timeZone) : "";

  return (
    <div className="mx-auto max-w-3xl space-y-[var(--stack-space)]" data-testid="leaderboard-page">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <fieldset disabled={toggling} className="min-w-0">
          <Segmented
            label={t.periodLabel}
            value={period}
            options={PERIODS}
            onChange={(next) => {
              if (!toggling && next !== period) reload(next);
            }}
          />
        </fieldset>
        <div className="flex flex-wrap items-center gap-3">
          {rangeMeta && (
            <span data-testid="leaderboard-range" className="num text-xs text-ink-3">
              {rangeMeta}
            </span>
          )}
          <Button variant="outline" size="md" disabled={loading || toggling} onClick={() => reload()}>
            <RefreshCw className={cn("h-3.5 w-3.5", loading && "animate-spin")} aria-hidden />
            {t.refresh}
          </Button>
        </div>
      </div>

      {notice && <p role="alert" className="text-sm text-ink-2">{t[notice]}</p>}
      {linkError && <p role="alert" className="text-sm text-bad">{linkError}</p>}
      <ConnectServer open={signingIn} onOpenChange={(open) => {
        setSigningIn(open);
        if (!open) reload();
      }} />
      {!data ? (
        error ? (
          <FullLoadError error={error} loading={loading} onRetry={() => reload()} onSignIn={() => setSigningIn(true)} />
        ) : (
          <LeaderboardSkeleton />
        )
      ) : (
        <>
          <PersonalStatusCard
            data={data}
            period={period}
            meInTable={meInTable}
            toggling={toggling}
            onJoin={() => {
              setActionError(null);
              setDialog("join");
            }}
            onEditIdentity={() => {
              setActionError(null);
              setDialog("identity");
            }}
            onLeave={() => {
              setActionError(null);
              setDialog("leave");
            }}
            onOpenGitHub={openGitHub}
          />

          <Card
            data-testid="leaderboard-rankings"
            aria-busy={loading || undefined}
            title={t.rankingsTitle[period]}
            subtitle={t.participantSummary({ count: data.participantCount })}
            bodyClassName={visibleEntries.length > 0 ? "p-0 pt-2" : undefined}
          >
            {visibleEntries.length === 0 ? (
              <EmptyState
                title={t.emptyPeriodTitle}
                hint={t.emptyPeriodHint}
              />
            ) : (
              <RankingsTable
                entries={visibleEntries}
                supportsProfiles={supportsProfiles}
                onOpenGitHub={openGitHub}
              />
            )}
          </Card>

          <p className="flex items-start justify-center gap-1.5 text-center text-[11px] leading-5 text-ink-3">
            <ShieldCheck className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden />
            <span>{t.privacyFootnote}</span>
          </p>
        </>
      )}

      <LeaderboardActionDialog
        action={dialog}
        source={{ server, email }}
        supportsProfiles={supportsProfiles}
        currentAlias={data?.alias ?? data?.me?.alias ?? null}
        currentProfile={myProfile}
        busy={toggling}
        error={actionError}
        onClose={() => {
          if (!toggling) {
            setDialog(null);
            setActionError(null);
          }
        }}
        onClearError={() => setActionError(null)}
        onRequireAuth={handlePreviewAuthError}
        onConfirm={submitMembership}
      />
    </div>
  );
}

function PersonalStatusCard({
  data,
  period,
  meInTable,
  toggling,
  onJoin,
  onEditIdentity,
  onLeave,
  onOpenGitHub,
}: {
  data: LeaderboardData;
  period: LeaderboardPeriod;
  meInTable: boolean;
  toggling: boolean;
  onJoin: () => void;
  onEditIdentity: () => void;
  onLeave: () => void;
  onOpenGitHub: (login: string) => void;
}) {
  const t = leaderboardText();
  const supportsProfiles = Boolean(data.supportsProfiles);
  const alias = data.alias ?? data.me?.alias ?? null;
  const profile = boardProfileOf(data);
  const me = data.me;

  return (
    <Card
      data-testid="leaderboard-status"
      title={
        <span className="inline-flex items-center gap-2">
          <span>{t.myStatus}</span>
          <Badge tone={data.joined ? "good" : "neutral"}>
            {data.joined ? t.joinedBadge : t.notJoinedBadge}
          </Badge>
        </span>
      }
      action={
        data.joined ? (
          <div className="flex flex-wrap items-center justify-end gap-1.5">
            {supportsProfiles && (
              <Button variant="outline" size="sm" disabled={toggling} onClick={onEditIdentity}>
                {t.identitySettings}
              </Button>
            )}
            <Button variant="outline" size="sm" disabled={toggling} onClick={onLeave}>
              {t.leaveButton}
            </Button>
          </div>
        ) : (
          <Button variant="primary" size="sm" disabled={toggling} onClick={onJoin}>
            {t.joinButton}
          </Button>
        )
      }
    >
      {!data.joined ? (
        <p className="text-[13px] leading-6 text-ink-2">
          {supportsProfiles ? t.notJoinedProfilesHint : t.notJoinedHint}
        </p>
      ) : (
        <dl className="grid grid-cols-1 gap-x-6 gap-y-3 min-[560px]:grid-cols-3">
          <div className="min-w-0">
            <dt className="text-xs text-ink-3">{profile ? t.myPublicProfile : t.myAlias}</dt>
            <dd className="mt-1 min-w-0">
              {profile ? (
                <PublicProfileIdentity
                  profile={profile}
                  isMe
                  emphasized
                  selectableId
                  onOpenGitHub={onOpenGitHub}
                />
              ) : alias ? (
                <Tip content={alias}>
                  <span className="selectable block truncate text-sm font-medium text-ink">{alias}</span>
                </Tip>
              ) : (
                <span className="text-sm text-ink-3">—</span>
              )}
            </dd>
          </div>
          <div className="min-w-0">
            <dt className="text-xs text-ink-3">{t.myRank}</dt>
            <dd className="mt-1 min-w-0">
              {me ? (
                <>
                  <div className="num text-base font-semibold text-ink">{t.rankValue({ rank: exact(me.rank) })}</div>
                  {!meInTable && <div className="mt-0.5 text-[11px] text-ink-3">{t.outsideTop}</div>}
                </>
              ) : (
                <>
                  <div className="text-sm font-medium text-ink-2">{t.unranked}</div>
                  <div className="mt-0.5 text-[11px] text-ink-3">{t.unrankedHint}</div>
                </>
              )}
            </dd>
          </div>
          <div className="min-w-0">
            <dt className="text-xs text-ink-3">{t.myTokens[period]}</dt>
            <dd className="mt-1 min-w-0">
              {me ? (
                <div className="inline-flex flex-wrap items-baseline gap-1">
                  <Num value={me.totalTokens} suffix="tokens" className="text-base font-semibold text-ink" />
                  <span className="text-xs text-ink-3">tokens</span>
                </div>
              ) : (
                <span className="num text-sm font-medium text-ink-3">—</span>
              )}
            </dd>
          </div>
        </dl>
      )}
    </Card>
  );
}

function RankingsTable({
  entries,
  supportsProfiles,
  onOpenGitHub,
}: {
  entries: LeaderboardRow[];
  supportsProfiles: boolean;
  onOpenGitHub: (login: string) => void;
}) {
  const t = leaderboardText();
  const maximum = entries[0]?.totalTokens ?? 0;
  const hasPublicEntries = entries.some((entry) => Boolean(entry.profile));
  const leadPad = "pl-[max(var(--card-px),10px)] pr-3";
  const midPad = "px-3";
  const trailPad = "pl-3 pr-[max(var(--card-px),10px)]";
  const thBase = "py-[var(--table-cell-y)] text-xs font-medium text-ink-3 whitespace-nowrap";
  const tdBase = "py-[var(--table-cell-y)] whitespace-nowrap";

  return (
    <div className="overflow-x-auto">
      <table aria-label={t.tableLabel} className="w-full table-fixed text-[13px]">
        <thead className="border-b border-line">
          <tr>
            <th scope="col" className={cn(leadPad, thBase, "w-20 text-right min-[640px]:w-24")}>
              <span className="pr-1.5">{t.colRank}</span>
            </th>
            <th scope="col" className={cn(midPad, thBase, "text-left")}>
              {supportsProfiles || hasPublicEntries ? t.colParticipant : t.colAlias}
            </th>
            <th
              scope="col"
              className={cn(
                trailPad,
                thBase,
                hasPublicEntries ? "w-[42%] min-[720px]:w-[44%] text-right" : "w-1/2 text-right",
              )}
            >
              {t.colTokens}
            </th>
          </tr>
        </thead>
        <tbody>
          {entries.map((entry, index) => {
            const topThree = entry.rank >= 1 && entry.rank <= 3;
            const rowKey = entry.profile ? `${entry.profile.publicId}:${entry.alias}` : entry.alias || String(index);
            return (
              <tr
                key={rowKey}
                data-rank={entry.rank}
                data-me={entry.isMe ? "true" : undefined}
                className={cn(
                  "border-b border-line/60 last:border-0 transition-colors",
                  entry.isMe
                    ? "bg-primary-soft/50 hover:bg-primary-soft/65"
                    : "hover:bg-surface-2/60",
                )}
              >
                <td
                  className={cn(
                    leadPad,
                    tdBase,
                    "text-right",
                    entry.isMe && "shadow-[inset_3px_0_0_var(--primary)]",
                  )}
                >
                  <RankCell rank={entry.rank} isMe={entry.isMe} />
                </td>
                <td className={cn(midPad, tdBase)}>
                  {entry.profile ? (
                    <PublicProfileIdentity
                      profile={entry.profile}
                      isMe={entry.isMe}
                      emphasized={topThree}
                      showYouBadge
                      onOpenGitHub={onOpenGitHub}
                    />
                  ) : (
                    <div className="flex min-w-0 items-center gap-2.5">
                      {hasPublicEntries && <ProfileAvatar anonymous />}
                      <div className="flex min-w-0 flex-1 items-center gap-2">
                        <Tip content={entry.alias}>
                          <span
                            className={cn(
                              "min-w-0 truncate",
                              entry.isMe
                                ? "font-semibold text-ink"
                                : topThree
                                  ? "font-medium text-ink"
                                  : "text-ink-2",
                            )}
                          >
                            {entry.alias}
                          </span>
                        </Tip>
                        {entry.isMe && (
                          <Badge tone="primary" className="shrink-0">
                            {t.youBadge}
                          </Badge>
                        )}
                      </div>
                    </div>
                  )}
                </td>
                <td
                  className={cn(
                    trailPad,
                    tdBase,
                    "text-right",
                    entry.isMe || topThree ? "font-semibold text-ink" : "font-medium text-ink-2",
                  )}
                >
                  <div className="flex items-center justify-end gap-4">
                    <div aria-hidden className="min-w-0 flex-1">
                      <ShareBar value={entry.totalTokens} max={maximum} className="h-1"
                        color={entry.isMe ? "var(--primary)" : "color-mix(in oklab, var(--ink-3) 55%, transparent)"} />
                    </div>
                    <span className="min-w-20"><Num value={entry.totalTokens} suffix="tokens" /></span>
                  </div>
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

function RankCell({ rank, isMe }: { rank: number; isMe: boolean }) {
  const rankStyle =
    rank === 1
      ? "bg-primary-soft font-semibold text-primary ring-1 ring-inset ring-primary/25"
      : rank === 2
        ? "bg-surface-2 font-semibold text-ink ring-1 ring-inset ring-line"
        : rank === 3
          ? "bg-surface font-medium text-ink-2 ring-1 ring-inset ring-line/80"
          : isMe
            ? "font-semibold text-ink"
            : "text-ink-3";

  return (
    <span className={cn("num inline-flex h-5 min-w-7 items-center justify-end gap-1 rounded-[var(--radius-small)] px-1.5 text-xs", rankStyle)}>
      {rank === 1 && <Trophy className="h-3 w-3 shrink-0" aria-hidden />}
      <span>{exact(rank)}</span>
    </span>
  );
}

function FullLoadError({
  error,
  loading,
  onRetry,
  onSignIn,
}: {
  error: unknown;
  loading: boolean;
  onRetry: () => void;
  onSignIn: () => void;
}) {
  const t = leaderboardText();
  if (isUnsupportedServerError(error)) {
    return (
      <Card data-testid="leaderboard-unsupported">
        <EmptyState
          title={t.unsupportedTitle}
          hint={t.unsupportedHint}
          action={
            <Button size="sm" disabled={loading} onClick={onRetry}>
              <RefreshCw className={cn("h-3.5 w-3.5", loading && "animate-spin")} aria-hidden />
              {t.refresh}
            </Button>
          }
        />
      </Card>
    );
  }
  if (requiresLogin(error)) {
    return (
      <Card data-testid="leaderboard-not-signed-in">
        <EmptyState
          title={t.notSignedInTitle}
          hint={t.notSignedInHint}
          action={
            <div className="flex flex-wrap items-center justify-center gap-2">
              <Button variant="primary" size="sm" onClick={onSignIn}>
                {t.signIn}
                <ArrowRight className="h-3.5 w-3.5" aria-hidden />
              </Button>
              <Button size="sm" disabled={loading} onClick={onRetry}>
                <RefreshCw className={cn("h-3.5 w-3.5", loading && "animate-spin")} aria-hidden />
                {t.refresh}
              </Button>
            </div>
          }
        />
      </Card>
    );
  }
  return (
    <Card>
      <LoadError error={error} onRetry={onRetry} />
    </Card>
  );
}

function LeaderboardSkeleton() {
  return (
    <div className="space-y-[var(--stack-space)]">
      <Skeleton className="h-28 w-full rounded-[var(--radius-card)]" />
      <Card bodyClassName="space-y-2 p-5">
        {Array.from({ length: 8 }, (_, index) => (
          <Skeleton key={index} className="h-9 w-full" />
        ))}
      </Card>
    </div>
  );
}
