import { useNotice } from "../i18n/react";
import { leaderboardText } from "../i18n/zh-CN/leaderboard";
import { ArrowRight, ChevronLeft, ChevronRight, RefreshCw, ShieldCheck, Trophy } from "lucide-react";
import { useCallback, useEffect, useRef, useState, type FocusEvent, type KeyboardEvent } from "react";
import { IdentityIcon, LoadError, Num } from "@/components/common";
import { Badge, Button, Card, EmptyState, Segmented, Skeleton, Tip, cn } from "@/components/ui";
import { app, errorMessage } from "@/lib/api";
import { useConnectServer } from "./Pairing";
import { dayLabel, exact } from "@/lib/format";
import { useNav } from "@/lib/nav";
import { useExactNumbers } from "@/lib/settings";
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
  LEADERBOARD_TOOLS,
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
  const { refresh: refreshStatus } = useStatus();
  const t = leaderboardText();
  const mountedRef = useRef(true);
  const connect = useConnectServer(() => {
    if (mountedRef.current) reload();
  });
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
          const result = pendingChangeNotice(board, pendingTarget.current);
          setNotice(result);
          if (result !== "unconfirmed") pendingTarget.current = null;
        }
        setData(board);
      },
      reason => {
        if (!active) return;
        setError(reason);
        if (requiresLogin(reason)) void refreshStatus();
      },
    );
    return () => { active = false; };
  }, [server, email, period, revision, refreshStatus]);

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
    if (requiresLogin(reason)) void refreshStatus();
  }, [setActionError, refreshStatus]);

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
    const expectedAlias = data.alias ?? data.me?.alias ?? "";
    let target: PendingMembershipTarget;
    let request: Promise<{ joined: boolean }>;

    switch (payload.kind) {
      case "join-anonymous":
        if (data.joined) return;
        target = {
          joined: true,
          mode: "anonymous",
          ...(payload.shareTools !== undefined ? { shareTools: payload.shareTools } : {}),
        };
        // Another device may already have published while this dialog was open.
        request = data.supportsProfiles || data.supportsToolUsage
          ? app.setLeaderboardJoined(source, true, { profile: null, shareTools: payload.shareTools })
          : app.setLeaderboardJoined(source, true);
        break;
      case "join-public":
        if (data.joined) return;
        target = {
          joined: true,
          mode: "public",
          profile: payload.profile,
          ...(payload.shareTools !== undefined ? { shareTools: payload.shareTools } : {}),
        };
        request = app.setLeaderboardJoined(source, true, {
          profile: payload.profile,
          ...(payload.shareTools !== undefined ? { shareTools: payload.shareTools } : {}),
        });
        break;
      case "edit-privacy": {
        if (!data.joined) return;
        const nextShareTools =
          payload.shareTools !== undefined
            ? payload.shareTools
            : data.supportsToolUsage
              ? Boolean(data.shareTools)
              : undefined;
        if (payload.profile === undefined) {
          if (payload.shareTools === undefined) return;
          target = {
            joined: true,
            mode: "keep",
            profile: boardProfileOf(data),
            shareTools: payload.shareTools,
          };
          request = app.setLeaderboardJoined(source, true, {
            expectedAlias,
            shareTools: payload.shareTools,
          });
        } else {
          target = payload.profile === null
            ? {
                joined: true,
                mode: "anonymous",
                ...(nextShareTools !== undefined ? { shareTools: nextShareTools } : {}),
              }
            : {
                joined: true,
                mode: "public",
                profile: payload.profile,
                ...(nextShareTools !== undefined ? { shareTools: nextShareTools } : {}),
              };
          request = app.setLeaderboardJoined(source, true, {
            profile: payload.profile,
            expectedAlias,
            ...(payload.shareTools !== undefined ? { shareTools: payload.shareTools } : {}),
          });
        }
        break;
      }
      case "leave":
        if (!data.joined) return;
        target = { joined: false };
        request = app.setLeaderboardJoined(source, false);
        break;
    }

    // A later write supersedes any target left pending by an incomplete read.
    pendingTarget.current = null;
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
        if (requiresLogin(reason)) void refreshStatus();
      } else if (reason instanceof ApiError && reason.kind === "forbidden") {
        setActionError(() => leaderboardText().sharedSpace);
      } else if (reason instanceof ApiError && reason.status === 412) {
        setDialog(null);
        setNotice("membershipChanged");
        reload();
      } else if (reason instanceof ApiError && reason.status === 409) {
        return "expired";
      } else if (reason instanceof ApiError && reason.kind === "bad_request") {
        const isPublicProfileWrite =
          payload.kind === "join-public" ||
          (payload.kind === "edit-privacy" && Boolean(payload.profile));
        setActionError(() => isPublicProfileWrite ? leaderboardText().invalidProfile : errorMessage(reason));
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
  const supportsToolUsage = Boolean(data?.supportsToolUsage);
  const shareTools = Boolean(data?.shareTools);
  const myProfile = data ? boardProfileOf(data) : null;
  const visibleEntries = data ? data.entries.slice(0, MAX_ROWS) : [];
  const meInTable = visibleEntries.some((entry) => entry.isMe);
  const extraMeRow = !meInTable && data?.me ? data.me : null;
  const rangeMeta = data ? formatRangeMeta(data.from, data.to, data.timeZone) : "";
  const narrowBoard = Boolean(data && !supportsToolUsage) || Boolean(error);

  return (
    <div
      className={cn("space-y-[var(--stack-space)]", narrowBoard && "mx-auto max-w-3xl")}
      data-testid="leaderboard-page"
    >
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
      {!data ? (
        error ? (
          <FullLoadError error={error} loading={loading} onRetry={() => reload()} onSignIn={connect} />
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
            onEditPrivacy={() => {
              setActionError(null);
              setDialog("privacy");
            }}
            onLeave={() => {
              setActionError(null);
              setDialog("leave");
            }}
            onOpenGitHub={openGitHub}
          />

          <RankingsCard
            period={period}
            loading={loading}
            participantCount={data.participantCount}
            entries={visibleEntries}
            extraMeRow={extraMeRow}
            supportsProfiles={supportsProfiles}
            supportsToolUsage={supportsToolUsage}
            shareTools={shareTools}
            onOpenGitHub={openGitHub}
          />

          <p className="flex items-start justify-center gap-1.5 text-center text-[11px] leading-5 text-ink-3">
            <ShieldCheck className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden />
            <span>{supportsToolUsage ? t.privacyFootnoteWithTools : t.privacyFootnote}</span>
          </p>
        </>
      )}

      <LeaderboardActionDialog
        action={dialog}
        source={{ server, email }}
        supportsProfiles={supportsProfiles}
        supportsToolUsage={supportsToolUsage}
        currentAlias={data?.alias ?? data?.me?.alias ?? null}
        currentProfile={myProfile}
        currentShareTools={shareTools}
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
  onEditPrivacy,
  onLeave,
  onOpenGitHub,
}: {
  data: LeaderboardData;
  period: LeaderboardPeriod;
  meInTable: boolean;
  toggling: boolean;
  onJoin: () => void;
  onEditPrivacy: () => void;
  onLeave: () => void;
  onOpenGitHub: (login: string) => void;
}) {
  const t = leaderboardText();
  const supportsProfiles = Boolean(data.supportsProfiles);
  const supportsToolUsage = Boolean(data.supportsToolUsage);
  const shareTools = Boolean(data.shareTools);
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
            {(supportsProfiles || supportsToolUsage) && (
              <Button variant="outline" size="sm" disabled={toggling} onClick={onEditPrivacy}>
                {t.privacySettings}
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
          {supportsToolUsage
            ? supportsProfiles
              ? t.notJoinedToolsHint
              : t.notJoinedToolsOnlyHint
            : supportsProfiles
              ? t.notJoinedProfilesHint
              : t.notJoinedHint}
        </p>
      ) : (
        <dl
          className={cn(
            "grid grid-cols-1 gap-x-6 gap-y-3",
            supportsToolUsage ? "min-[560px]:grid-cols-2 min-[820px]:grid-cols-4" : "min-[560px]:grid-cols-3",
          )}
        >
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
          {supportsToolUsage && (
            <div className="min-w-0" data-testid="leaderboard-tool-sharing">
              <dt className="text-xs text-ink-3">{t.myToolSharing}</dt>
              <dd className="mt-1.5 min-w-0">
                <Badge tone={shareTools ? "good" : "neutral"}>
                  {shareTools ? t.toolSharingShared : t.toolSharingPrivate}
                </Badge>
              </dd>
            </div>
          )}
        </dl>
      )}
    </Card>
  );
}

function RankingsCard({
  period,
  loading,
  participantCount,
  entries,
  extraMeRow,
  supportsProfiles,
  supportsToolUsage,
  shareTools,
  onOpenGitHub,
}: {
  period: LeaderboardPeriod;
  loading: boolean;
  participantCount: number;
  entries: LeaderboardRow[];
  extraMeRow: LeaderboardRow | null;
  supportsProfiles: boolean;
  supportsToolUsage: boolean;
  shareTools: boolean;
  onOpenGitHub: (login: string) => void;
}) {
  const t = leaderboardText();
  const [showExact] = useExactNumbers();
  const scrollRef = useRef<HTMLDivElement>(null);
  const tableRef = useRef<HTMLTableElement>(null);
  const pointerFocusingRef = useRef(false);
  const pointerResetRef = useRef<number | null>(null);
  const [scrollState, setScrollState] = useState({ left: false, right: false });
  const hasRows = entries.length > 0 || extraMeRow !== null;

  const updateScrollState = useCallback(() => {
    const el = scrollRef.current;
    if (!el || !supportsToolUsage) {
      setScrollState((prev) => (prev.left || prev.right ? { left: false, right: false } : prev));
      return;
    }
    const left = el.scrollLeft > 1;
    const right = el.scrollLeft < el.scrollWidth - el.clientWidth - 1;
    setScrollState((prev) => (prev.left === left && prev.right === right ? prev : { left, right }));
  }, [supportsToolUsage]);

  useEffect(() => {
    if (!supportsToolUsage || !hasRows) {
      setScrollState((prev) => (prev.left || prev.right ? { left: false, right: false } : prev));
      return;
    }
    const el = scrollRef.current;
    const table = tableRef.current;
    if (!el) return;
    updateScrollState();
    const frame = requestAnimationFrame(updateScrollState);
    const clearPointerFocus = () => {
      if (pointerResetRef.current !== null) window.clearTimeout(pointerResetRef.current);
      pointerResetRef.current = window.setTimeout(() => {
        pointerFocusingRef.current = false;
        pointerResetRef.current = null;
      }, 0);
    };
    const onKeyDown = (event: globalThis.KeyboardEvent) => {
      if (event.key === "Tab") pointerFocusingRef.current = false;
    };
    el.addEventListener("scroll", updateScrollState, { passive: true });
    window.addEventListener("resize", updateScrollState);
    window.addEventListener("pointerup", clearPointerFocus, { passive: true });
    window.addEventListener("pointercancel", clearPointerFocus, { passive: true });
    window.addEventListener("keydown", onKeyDown, true);
    const observer = typeof ResizeObserver !== "undefined" ? new ResizeObserver(updateScrollState) : null;
    observer?.observe(el);
    if (table) observer?.observe(table);
    return () => {
      cancelAnimationFrame(frame);
      if (pointerResetRef.current !== null) {
        window.clearTimeout(pointerResetRef.current);
        pointerResetRef.current = null;
      }
      el.removeEventListener("scroll", updateScrollState);
      window.removeEventListener("resize", updateScrollState);
      window.removeEventListener("pointerup", clearPointerFocus);
      window.removeEventListener("pointercancel", clearPointerFocus);
      window.removeEventListener("keydown", onKeyDown, true);
      observer?.disconnect();
    };
  }, [hasRows, showExact, supportsToolUsage, updateScrollState]);

  const handleScrollPointerDown = useCallback(() => {
    pointerFocusingRef.current = true;
    if (pointerResetRef.current !== null) {
      window.clearTimeout(pointerResetRef.current);
      pointerResetRef.current = null;
    }
  }, []);

  const handleScrollFocus = useCallback((event: FocusEvent<HTMLDivElement>) => {
    if (pointerFocusingRef.current) return;
    const el = scrollRef.current;
    const target = event.target;
    if (!el || !(target instanceof HTMLElement) || target === el) return;
    if (target.closest(".lb-sticky")) return;
    const cell = target.closest<HTMLElement>("td, th");
    if (!cell || !el.contains(cell)) return;

    const maxScroll = Math.max(0, el.scrollWidth - el.clientWidth);
    if (maxScroll <= 0) return;

    const scrollerRect = el.getBoundingClientRect();
    const totalHeader = el.querySelector<HTMLElement>('th[data-col="total"]');
    const stickyRight = totalHeader ? totalHeader.getBoundingClientRect().right : scrollerRect.left;
    const stickyEdge = Math.max(scrollerRect.left, stickyRight);
    const availableWidth = scrollerRect.right - stickyEdge;
    if (availableWidth <= 0) return;

    const pad = 6;
    const visibleLeft = stickyEdge + pad;
    const visibleRight = scrollerRect.right - pad;
    const targetRect = target.getBoundingClientRect();
    const cellRect = cell.getBoundingClientRect();
    const fitCell = cellRect.width <= availableWidth;

    const leftOverflow = Math.max(
      visibleLeft - targetRect.left,
      fitCell ? stickyEdge - cellRect.left : 0,
    );
    const rightOverflow = Math.max(
      targetRect.right - visibleRight,
      fitCell ? cellRect.right - scrollerRect.right : 0,
    );

    let nextScroll = el.scrollLeft;
    if (leftOverflow > 0.5) {
      nextScroll = Math.max(0, el.scrollLeft - leftOverflow);
    } else if (rightOverflow > 0.5) {
      nextScroll = Math.min(maxScroll, el.scrollLeft + rightOverflow);
    }
    if (Math.abs(nextScroll - el.scrollLeft) > 0.5) {
      el.scrollLeft = nextScroll;
      updateScrollState();
    }
  }, [updateScrollState]);

  const scrollToolsBy = useCallback((direction: -1 | 1) => {
    const el = scrollRef.current;
    if (!el) return;
    const maxScroll = Math.max(0, el.scrollWidth - el.clientWidth);
    if (maxScroll <= 0) return;
    const totalHeader = el.querySelector<HTMLElement>('th[data-col="total"]');
    const stickyWidth = totalHeader ? totalHeader.offsetLeft + totalHeader.offsetWidth : 0;
    const visibleToolWidth = Math.max(160, el.clientWidth - stickyWidth);
    const step = Math.max(160, Math.round(visibleToolWidth * 0.75));
    let next = el.scrollLeft + direction * step;
    if (direction > 0 && maxScroll - next < 48) next = maxScroll;
    if (direction < 0 && next < 48) next = 0;
    next = Math.max(0, Math.min(maxScroll, next));
    const reduced = typeof window !== "undefined" && window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
    el.scrollTo({ left: next, behavior: reduced ? "auto" : "smooth" });
  }, []);

  const handleScrollKeyDown = useCallback((event: KeyboardEvent<HTMLDivElement>) => {
    const el = scrollRef.current;
    if (!el) return;
    const maxScroll = Math.max(0, el.scrollWidth - el.clientWidth);
    if (maxScroll <= 0) return;
    const step = 120;
    if (event.key === "ArrowRight") {
      event.preventDefault();
      el.scrollLeft = Math.min(maxScroll, el.scrollLeft + step);
      updateScrollState();
    } else if (event.key === "ArrowLeft") {
      event.preventDefault();
      el.scrollLeft = Math.max(0, el.scrollLeft - step);
      updateScrollState();
    } else if (event.key === "Home") {
      event.preventDefault();
      el.scrollLeft = 0;
      updateScrollState();
    } else if (event.key === "End") {
      event.preventDefault();
      el.scrollLeft = maxScroll;
      updateScrollState();
    }
  }, [updateScrollState]);

  const canScroll = supportsToolUsage && hasRows && (scrollState.left || scrollState.right);

  return (
    <Card
      data-testid="leaderboard-rankings"
      aria-busy={loading || undefined}
      title={t.rankingsTitle[period]}
      subtitle={t.participantSummary({ count: participantCount })}
      action={
        canScroll ? (
          <div
            role="group"
            aria-label={t.toolScrollControls}
            data-testid="leaderboard-tool-scroll-controls"
            className="inline-flex items-center gap-1"
          >
            <span className="mr-1 hidden text-[11px] text-ink-3 min-[560px]:inline">
              {t.scrollToolsHint}
            </span>
            <Tip content={t.scrollToolsLeft}>
              <Button
                size="sm"
                variant="outline"
                aria-label={t.scrollToolsLeft}
                disabled={!scrollState.left}
                onClick={() => scrollToolsBy(-1)}
                className="w-[var(--control-md)] px-0"
              >
                <ChevronLeft className="h-3.5 w-3.5" aria-hidden />
              </Button>
            </Tip>
            <Tip content={t.scrollToolsRight}>
              <Button
                size="sm"
                variant="outline"
                aria-label={t.scrollToolsRight}
                disabled={!scrollState.right}
                onClick={() => scrollToolsBy(1)}
                className="w-[var(--control-md)] px-0"
              >
                <ChevronRight className="h-3.5 w-3.5" aria-hidden />
              </Button>
            </Tip>
          </div>
        ) : undefined
      }
      bodyClassName={hasRows ? "p-0 pt-2" : undefined}
    >
      {!hasRows ? (
        <EmptyState
          title={t.emptyPeriodTitle}
          hint={t.emptyPeriodHint}
        />
      ) : supportsToolUsage ? (
        <ToolRankingsTable
          entries={entries}
          extraMeRow={extraMeRow}
          supportsProfiles={supportsProfiles}
          shareTools={shareTools}
          showExact={showExact}
          scrollRef={scrollRef}
          tableRef={tableRef}
          canScrollLeft={scrollState.left}
          canScrollRight={scrollState.right}
          onScrollKeyDown={handleScrollKeyDown}
          onScrollFocus={handleScrollFocus}
          onScrollPointerDown={handleScrollPointerDown}
          onOpenGitHub={onOpenGitHub}
        />
      ) : (
        <LegacyRankingsTable
          entries={entries}
          extraMeRow={extraMeRow}
          showExact={showExact}
          supportsProfiles={supportsProfiles}
          onOpenGitHub={onOpenGitHub}
        />
      )}
    </Card>
  );
}

function ParticipantCell({
  entry,
  topThree,
  hasPublicEntries,
  onOpenGitHub,
}: {
  entry: LeaderboardRow;
  topThree: boolean;
  hasPublicEntries: boolean;
  onOpenGitHub: (login: string) => void;
}) {
  const t = leaderboardText();
  if (entry.profile) {
    return (
      <PublicProfileIdentity
        profile={entry.profile}
        isMe={entry.isMe}
        emphasized={topThree}
        showYouBadge
        onOpenGitHub={onOpenGitHub}
      />
    );
  }
  return (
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
  );
}

function rankingColumns(entries: LeaderboardRow[], extraMeRow: LeaderboardRow | null, showExact: boolean) {
  // Both table variants share the footer's column widths without using a top-50 slot.
  const rows = extraMeRow ? [...entries, extraMeRow] : entries;
  const hasPublicEntries = rows.some((entry) => Boolean(entry.profile));
  // Allow for grouped digits in the widest numeric font and the cell padding.
  const exactWidth = (min: number, value: (entry: LeaderboardRow) => number) =>
    Math.max(min, exact(Math.max(0, ...rows.map(value))).length * 9 + 32);
  const totalWidth = showExact ? exactWidth(136, entry => entry.totalTokens) : 116;
  return { hasPublicEntries, totalWidth, exactWidth };
}

function ToolRankingsTable({
  entries,
  extraMeRow,
  supportsProfiles,
  shareTools,
  showExact,
  scrollRef,
  tableRef,
  canScrollLeft,
  canScrollRight,
  onScrollKeyDown,
  onScrollFocus,
  onScrollPointerDown,
  onOpenGitHub,
}: {
  entries: LeaderboardRow[];
  extraMeRow: LeaderboardRow | null;
  supportsProfiles: boolean;
  shareTools: boolean;
  showExact: boolean;
  scrollRef: React.RefObject<HTMLDivElement | null>;
  tableRef: React.RefObject<HTMLTableElement | null>;
  canScrollLeft: boolean;
  canScrollRight: boolean;
  onScrollKeyDown: (event: KeyboardEvent<HTMLDivElement>) => void;
  onScrollFocus: (event: FocusEvent<HTMLDivElement>) => void;
  onScrollPointerDown: () => void;
  onOpenGitHub: (login: string) => void;
}) {
  const t = leaderboardText();
  const { hasPublicEntries, totalWidth, exactWidth } = rankingColumns(entries, extraMeRow, showExact);
  const leadPad = "pl-[max(var(--card-px),10px)] pr-2.5";
  const midPad = "px-3";
  const toolPad = "px-3";
  const toolTrailPad = "pl-3 pr-[max(var(--card-px),12px)]";
  const thBase = "py-[var(--table-cell-y)] border-b border-line text-xs font-medium text-ink-3 whitespace-nowrap";
  const tdBase = "py-[var(--table-cell-y)] whitespace-nowrap transition-colors";
  // Size each column independently so a large score doesn't widen all nine.
  const toolWidths = LEADERBOARD_TOOLS.map(tool => showExact
    ? exactWidth(tool.exactWidth, entry => entry.toolTokens?.[tool.key] ?? 0)
    : tool.width);
  const numericWidth = toolWidths.reduce((sum, width) => sum + width, totalWidth);
  const tableWidth = `calc(var(--lb-rank-w) + var(--lb-user-w) + ${numericWidth}px)`;

  return (
    <div className="relative overflow-hidden rounded-b-[var(--radius-card)]">
      <div
        ref={scrollRef}
        tabIndex={0}
        role="region"
        aria-label={t.tableScrollRegion}
        data-testid="leaderboard-table-scroll"
        onKeyDown={onScrollKeyDown}
        onPointerDownCapture={onScrollPointerDown}
        onFocus={onScrollFocus}
        className="lb-scroll overflow-x-auto focus-visible:outline-2 focus-visible:outline-primary focus-visible:-outline-offset-2"
      >
        <table
          ref={tableRef}
          aria-label={t.tableLabel}
          style={{ width: tableWidth }}
          className="lb-table table-fixed border-separate border-spacing-0 text-[13px]"
        >
          <colgroup>
            <col style={{ width: "var(--lb-rank-w)" }} />
            <col style={{ width: "var(--lb-user-w)" }} />
            <col style={{ width: totalWidth }} />
            {LEADERBOARD_TOOLS.map((tool, index) => (
              <col key={tool.key} style={{ width: toolWidths[index] }} />
            ))}
          </colgroup>
          <thead>
            <tr>
              <th
                scope="col"
                data-col="rank"
                className={cn(leadPad, thBase, "lb-sticky sticky left-0 z-30 text-right")}
              >
                <span className="pr-1.5">{t.colRank}</span>
              </th>
              <th
                scope="col"
                data-col="participant"
                className={cn(midPad, thBase, "lb-sticky sticky left-[var(--lb-rank-w)] z-30 text-left")}
              >
                {supportsProfiles || hasPublicEntries ? t.colParticipant : t.colAlias}
              </th>
              <th
                scope="col"
                data-col="total"
                data-scrolled={canScrollLeft ? "true" : undefined}
                className={cn(
                  midPad,
                  thBase,
                  "lb-sticky lb-sticky-edge sticky left-[calc(var(--lb-rank-w)+var(--lb-user-w))] z-30 border-r border-line/70 text-right",
                )}
              >
                {t.colTokens}
              </th>
              {LEADERBOARD_TOOLS.map((tool, toolIndex) => (
                <th
                  key={tool.key}
                  scope="col"
                  data-col={tool.key}
                  className={cn(
                    toolIndex === LEADERBOARD_TOOLS.length - 1 ? toolTrailPad : toolPad,
                    thBase,
                    "text-right",
                  )}
                >
                  <span className="inline-flex items-center justify-end gap-1.5">
                    <IdentityIcon icon={tool.icon} color={tool.color} label={tool.label} className="h-3.5 w-3.5" />
                    <span>{tool.label}</span>
                  </span>
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {entries.map((entry, index) => {
              const isLast = index === entries.length - 1;
              const rowKey = entry.profile ? `${entry.profile.publicId}:${entry.alias}` : entry.alias || String(index);
              return (
                <ToolRankingRow
                  key={rowKey}
                  entry={entry}
                  hasPublicEntries={hasPublicEntries}
                  shareTools={shareTools}
                  canScrollLeft={canScrollLeft}
                  borderClass={isLast ? undefined : "border-b border-line/60"}
                  leadPad={leadPad}
                  midPad={midPad}
                  toolPad={toolPad}
                  toolTrailPad={toolTrailPad}
                  tdBase={tdBase}
                  onOpenGitHub={onOpenGitHub}
                />
              );
            })}
          </tbody>
          {extraMeRow && (
            <tfoot data-testid="leaderboard-me-outside-top">
              <ToolRankingRow
                entry={extraMeRow}
                hasPublicEntries={hasPublicEntries}
                shareTools={shareTools}
                canScrollLeft={canScrollLeft}
                borderClass={entries.length > 0 ? "border-t-2 border-line" : undefined}
                outsideTop
                leadPad={leadPad}
                midPad={midPad}
                toolPad={toolPad}
                toolTrailPad={toolTrailPad}
                tdBase={tdBase}
                onOpenGitHub={onOpenGitHub}
              />
            </tfoot>
          )}
        </table>
      </div>
      {canScrollRight && (
        <div
          aria-hidden
          className="lb-scroll-fade-right pointer-events-none absolute inset-y-0 right-0 z-10 w-8"
        />
      )}
    </div>
  );
}

function ToolRankingRow({
  entry,
  hasPublicEntries,
  shareTools,
  canScrollLeft,
  borderClass,
  outsideTop,
  leadPad,
  midPad,
  toolPad,
  toolTrailPad,
  tdBase,
  onOpenGitHub,
}: {
  entry: LeaderboardRow;
  hasPublicEntries: boolean;
  shareTools: boolean;
  canScrollLeft: boolean;
  borderClass?: string;
  outsideTop?: boolean;
  leadPad: string;
  midPad: string;
  toolPad: string;
  toolTrailPad: string;
  tdBase: string;
  onOpenGitHub: (login: string) => void;
}) {
  const t = leaderboardText();
  const topThree = entry.rank >= 1 && entry.rank <= 3;
  const privateSelf = entry.isMe && !shareTools;

  return (
    <tr
      data-rank={entry.rank}
      data-me={entry.isMe ? "true" : undefined}
      data-outside-top={outsideTop ? "true" : undefined}
      className={cn(
        "transition-colors",
        entry.isMe
          ? "bg-primary-soft/50 hover:bg-primary-soft/65"
          : "hover:bg-surface-2/60",
      )}
    >
      <td
        data-col="rank"
        className={cn(
          leadPad,
          tdBase,
          borderClass,
          "lb-sticky sticky left-0 z-20 text-right",
          entry.isMe && "shadow-[inset_3px_0_0_var(--primary)]",
        )}
      >
        <RankCell rank={entry.rank} isMe={entry.isMe} />
      </td>
      <td
        data-col="participant"
        className={cn(
          midPad,
          tdBase,
          borderClass,
          "lb-sticky sticky left-[var(--lb-rank-w)] z-20 overflow-hidden",
        )}
      >
        <ParticipantCell
          entry={entry}
          topThree={topThree}
          hasPublicEntries={hasPublicEntries}
          onOpenGitHub={onOpenGitHub}
        />
      </td>
      <td
        data-col="total"
        data-scrolled={canScrollLeft ? "true" : undefined}
        className={cn(
          midPad,
          tdBase,
          borderClass,
          "lb-sticky lb-sticky-edge sticky left-[calc(var(--lb-rank-w)+var(--lb-user-w))] z-20 border-r border-line/70 text-right",
          entry.isMe || topThree ? "font-semibold text-ink" : "font-medium text-ink-2",
        )}
      >
        <Num value={entry.totalTokens} suffix="tokens" />
      </td>
      {LEADERBOARD_TOOLS.map((tool, toolIndex) => {
        const raw = entry.toolTokens ? entry.toolTokens[tool.key] : undefined;
        const hasValue = typeof raw === "number" && Number.isFinite(raw);
        return (
          <td
            key={tool.key}
            data-col={tool.key}
            data-tool-state={!hasValue ? "hidden" : raw === 0 ? "zero" : "value"}
            className={cn(
              toolIndex === LEADERBOARD_TOOLS.length - 1 ? toolTrailPad : toolPad,
              tdBase,
              borderClass,
              "text-right",
            )}
          >
            {!hasValue ? (
              <Tip content={t.toolUsageNotShared}>
                <span className="num text-ink-3/65" aria-label={t.toolUsageNotShared}>—</span>
              </Tip>
            ) : raw === 0 ? (
              privateSelf ? (
                <Tip content={t.toolUsagePrivateSelf}>
                  <span className="num text-ink-3">0</span>
                </Tip>
              ) : (
                <span className="num text-ink-3">0</span>
              )
            ) : (
              <Num
                value={raw}
                suffix="tokens"
                className={entry.isMe ? "font-medium text-ink" : "text-ink-2"}
              />
            )}
          </td>
        );
      })}
    </tr>
  );
}

function LegacyRankingsTable({
  entries,
  extraMeRow,
  showExact,
  supportsProfiles,
  onOpenGitHub,
}: {
  entries: LeaderboardRow[];
  extraMeRow: LeaderboardRow | null;
  showExact: boolean;
  supportsProfiles: boolean;
  onOpenGitHub: (login: string) => void;
}) {
  const t = leaderboardText();
  const { hasPublicEntries, totalWidth } = rankingColumns(entries, extraMeRow, showExact);
  const leadPad = "pl-[max(var(--card-px),10px)] pr-3";
  const midPad = "px-3";
  const trailPad = "pl-3 pr-[max(var(--card-px),10px)]";
  const thBase = "py-[var(--table-cell-y)] text-xs font-medium text-ink-3 whitespace-nowrap";
  const tdBase = "py-[var(--table-cell-y)] whitespace-nowrap";

  const renderRow = (entry: LeaderboardRow, index: number) => {
    const topThree = entry.rank >= 1 && entry.rank <= 3;
    const rowKey = entry.profile ? `${entry.profile.publicId}:${entry.alias}` : entry.alias || String(index);
    return (
      <tr
        key={rowKey}
        data-rank={entry.rank}
        data-outside-top={entry === extraMeRow ? "true" : undefined}
        data-me={entry.isMe ? "true" : undefined}
        className={cn(
          "border-b border-line/60 last:border-0 transition-colors",
          entry.isMe
            ? "bg-primary-soft/50 hover:bg-primary-soft/65"
            : "hover:bg-surface-2/60",
        )}
      >
        <td
          data-col="rank"
          className={cn(
            leadPad,
            tdBase,
            "text-right",
            entry.isMe && "shadow-[inset_3px_0_0_var(--primary)]",
          )}
        >
          <RankCell rank={entry.rank} isMe={entry.isMe} />
        </td>
        <td data-col="participant" className={cn(midPad, tdBase)}>
          <ParticipantCell
            entry={entry}
            topThree={topThree}
            hasPublicEntries={hasPublicEntries}
            onOpenGitHub={onOpenGitHub}
          />
        </td>
        <td
          data-col="total"
          className={cn(
            trailPad,
            tdBase,
            "text-right",
            entry.isMe || topThree ? "font-semibold text-ink" : "font-medium text-ink-2",
          )}
        >
          <Num value={entry.totalTokens} suffix="tokens" />
        </td>
      </tr>
    );
  };

  return (
    <div className="overflow-x-auto">
      <table aria-label={t.tableLabel} className="w-full table-fixed text-[13px]">
        <thead className="border-b border-line">
          <tr>
            <th scope="col" data-col="rank" className={cn(leadPad, thBase, "w-20 text-right min-[640px]:w-24")}>
              <span className="pr-1.5">{t.colRank}</span>
            </th>
            <th scope="col" data-col="participant" className={cn(midPad, thBase, "text-left")}>
              {supportsProfiles || hasPublicEntries ? t.colParticipant : t.colAlias}
            </th>
            <th scope="col" data-col="total" style={{ width: totalWidth }} className={cn(trailPad, thBase, "text-right")}>
              {t.colTokens}
            </th>
          </tr>
        </thead>
        <tbody>{entries.map(renderRow)}</tbody>
        {extraMeRow && (
          <tfoot data-testid="leaderboard-me-outside-top" className="border-t-2 border-line">
            {renderRow(extraMeRow, entries.length)}
          </tfoot>
        )}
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
