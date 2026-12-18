import { useNotice } from "../i18n/react";
import { leaderboardText } from "../i18n/zh-CN/leaderboard";
import { ArrowUpRight, Check, Info, RefreshCw, Trash2, Upload, UserRound } from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";
import { Badge, Button, Dialog, Field, Segmented, Skeleton, Switch, Tip, cn, inputClass } from "@/components/ui";
import { app, errorMessage } from "@/lib/api";
import { ApiError, type LeaderboardProfile, type LeaderboardSource } from "@/lib/types";
import {
  AvatarProcessError,
  MAX_DISPLAY_NAME_LENGTH,
  avatarMonogram,
  countUnicodeChars,
  isSafeInlineJpeg,
  processAvatarFile,
  profilesEqual,
  validateCustomDisplayName,
} from "./leaderboardProfile";

export type LeaderboardDialogAction = "join" | "identity" | "sharing" | "leave";

export type MembershipSubmitPayload =
  | { kind: "join-anonymous"; shareTools?: boolean }
  | { kind: "join-public"; profile: LeaderboardProfile; shareTools?: boolean }
  | { kind: "edit-anonymous" }
  | { kind: "edit-public"; profile: LeaderboardProfile }
  | { kind: "edit-share-tools"; shareTools: boolean }
  | { kind: "leave" };

type IdentityMode = "anonymous" | "public";

const IDENTITY_MODES: { key: IdentityMode; label: string }[] = [
  { key: "anonymous", get label() { return leaderboardText().modeAnonymous; } },
  { key: "public", get label() { return leaderboardText().modePublic; } },
];

function requiresLogin(error: unknown): boolean {
  return error instanceof ApiError && ["not_signed_in", "unauthorized", "account_mismatch"].includes(error.kind);
}

function isUnsupportedServerError(error: unknown): boolean {
  if (!(error instanceof ApiError)) return false;
  return error.kind === "not_found" || error.status === 404 || error.status === 405 || error.status === 501;
}

export function GitHubMark({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 24 24" aria-hidden className={className} fill="currentColor">
      <path d="M12 .5a12 12 0 0 0-3.79 23.39c.6.11.82-.26.82-.58v-2.23c-3.34.73-4.04-1.61-4.04-1.61-.55-1.39-1.34-1.76-1.34-1.76-1.09-.74.08-.73.08-.73 1.2.09 1.84 1.24 1.84 1.24 1.07 1.84 2.81 1.31 3.5 1 .11-.78.42-1.31.76-1.61-2.66-.3-5.47-1.33-5.47-5.93 0-1.31.47-2.38 1.24-3.22-.12-.3-.54-1.52.12-3.18 0 0 1.01-.32 3.3 1.23a11.5 11.5 0 0 1 6.01 0c2.29-1.55 3.3-1.23 3.3-1.23.66 1.66.24 2.88.12 3.18.77.84 1.24 1.91 1.24 3.22 0 4.61-2.81 5.63-5.49 5.92.43.37.81 1.1.81 2.22v3.29c0 .32.21.7.82.58A12 12 0 0 0 12 .5Z" />
    </svg>
  );
}

export function GoogleMark({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 24 24" aria-hidden className={className}>
      <path fill="#4285F4" d="M23.52 12.27c0-.85-.08-1.67-.22-2.45H12v4.64h6.46a5.52 5.52 0 0 1-2.4 3.62v3h3.88c2.27-2.09 3.58-5.17 3.58-8.81Z" />
      <path fill="#34A853" d="M12 24c3.24 0 5.96-1.07 7.94-2.91l-3.88-3c-1.08.72-2.45 1.15-4.06 1.15-3.13 0-5.78-2.11-6.73-4.96H1.29v3.1A12 12 0 0 0 12 24Z" />
      <path fill="#FBBC05" d="M5.27 14.28A7.2 7.2 0 0 1 4.89 12c0-.79.14-1.56.38-2.28v-3.1H1.29a12 12 0 0 0 0 10.76l3.98-3.1Z" />
      <path fill="#EA4335" d="M12 4.76c1.76 0 3.34.61 4.58 1.8l3.44-3.44C17.95 1.19 15.24 0 12 0A12 12 0 0 0 1.29 6.62l3.98 3.1C6.22 6.87 8.87 4.76 12 4.76Z" />
    </svg>
  );
}

export function ProfileAvatar({
  avatar,
  displayName = "",
  size = "sm",
  highlight = false,
  anonymous = false,
}: {
  avatar?: string | null;
  displayName?: string;
  size?: "sm" | "md";
  highlight?: boolean;
  anonymous?: boolean;
}) {
  const [imageFailed, setImageFailed] = useState(false);

  useEffect(() => {
    setImageFailed(false);
  }, [avatar]);

  const boxClass = size === "md" ? "h-9 w-9 text-xs" : "h-7 w-7 text-[11px]";
  const iconClass = size === "md" ? "h-4 w-4" : "h-3.5 w-3.5";
  const px = size === "md" ? 36 : 28;

  if (anonymous) {
    return (
      <span
        aria-hidden
        className={cn(
          "inline-flex shrink-0 items-center justify-center rounded-full bg-surface-2/80 text-ink-3 ring-1 ring-inset ring-line/60",
          boxClass,
        )}
      >
        <UserRound className={iconClass} />
      </span>
    );
  }

  if (isSafeInlineJpeg(avatar) && !imageFailed) {
    return (
      <img
        src={avatar}
        alt=""
        width={px}
        height={px}
        className={cn(boxClass, "shrink-0 rounded-full object-cover ring-1 ring-line/70")}
        onError={() => setImageFailed(true)}
      />
    );
  }

  const monogram = avatarMonogram(displayName);
  return (
    <span
      aria-hidden
      className={cn(
        "inline-flex shrink-0 items-center justify-center rounded-full font-semibold ring-1 ring-inset",
        boxClass,
        highlight
          ? "bg-primary-soft text-primary ring-primary/25"
          : "bg-surface-2 text-ink-2 ring-line/70",
      )}
    >
      {monogram || <UserRound className={iconClass} />}
    </span>
  );
}

export function PublicProfileIdentity({
  profile,
  isMe = false,
  emphasized = false,
  size = "sm",
  showYouBadge = false,
  selectableId = false,
  emptyNamePlaceholder,
  onOpenGitHub,
}: {
  profile: LeaderboardProfile;
  isMe?: boolean;
  emphasized?: boolean;
  size?: "sm" | "md";
  showYouBadge?: boolean;
  selectableId?: boolean;
  emptyNamePlaceholder?: string;
  onOpenGitHub?: (login: string) => void;
}) {
  const t = leaderboardText();
  const hasName = profile.displayName.length > 0;
  const clickableGitHub = profile.provider === "github" && Boolean(onOpenGitHub) && hasName;

  return (
    <div className="flex min-w-0 items-center gap-2.5" data-profile-provider={profile.provider}>
      <ProfileAvatar
        avatar={profile.avatar}
        displayName={profile.displayName}
        size={size}
        highlight={isMe}
      />
      <div className="min-w-0 flex-1">
        <div className="flex min-w-0 items-center gap-1.5">
          {clickableGitHub ? (
            <Tip content={t.openGitHubProfile({ login: profile.displayName })}>
              <button
                type="button"
                onClick={() => onOpenGitHub?.(profile.displayName)}
                aria-label={t.openGitHubProfile({ login: profile.displayName })}
                className={cn(
                  "group inline-flex min-w-0 max-w-full cursor-pointer items-center gap-1 rounded-[var(--radius-small)] text-left transition-colors hover:text-primary focus-visible:text-primary",
                  isMe ? "font-semibold text-ink" : emphasized ? "font-medium text-ink" : "text-ink-2",
                )}
              >
                <GitHubMark className="h-3.5 w-3.5 shrink-0 text-ink-3 transition-colors group-hover:text-primary" />
                <span className="min-w-0 truncate group-hover:underline">{profile.displayName}</span>
                <ArrowUpRight className="h-3 w-3 shrink-0 text-ink-3 opacity-70 transition-opacity group-hover:text-primary group-hover:opacity-100" aria-hidden />
              </button>
            </Tip>
          ) : (
            <span className="inline-flex min-w-0 max-w-full items-center gap-1.5">
              {profile.provider === "github" && <GitHubMark className="h-3.5 w-3.5 shrink-0 text-ink-3" />}
              {profile.provider === "google" && <GoogleMark className="h-3.5 w-3.5 shrink-0" />}
              {hasName ? (
                <Tip content={profile.displayName}>
                  <span
                    className={cn(
                      "min-w-0 truncate",
                      isMe ? "font-semibold text-ink" : emphasized ? "font-medium text-ink" : "text-ink-2",
                    )}
                  >
                    {profile.displayName}
                  </span>
                </Tip>
              ) : (
                <span className="min-w-0 truncate italic text-ink-3">{emptyNamePlaceholder ?? "—"}</span>
              )}
              {profile.provider === "github" && !onOpenGitHub && hasName && (
                <ArrowUpRight className="h-3 w-3 shrink-0 text-ink-3 opacity-60" aria-hidden />
              )}
            </span>
          )}
          {showYouBadge && isMe && (
            <Badge tone="primary" className="shrink-0">
              {t.youBadge}
            </Badge>
          )}
        </div>
        <div className="mt-0.5 flex min-w-0 items-center">
          <Tip content={t.tokenLensIdTip({ id: profile.publicId })}>
            <span
              className={cn(
                "num block min-w-0 truncate font-mono text-[11px] leading-4 text-ink-3",
                selectableId && "selectable",
              )}
            >
              {profile.publicId}
            </span>
          </Tip>
        </div>
      </div>
    </div>
  );
}

export function LeaderboardActionDialog({
  action,
  source,
  supportsProfiles,
  supportsToolUsage,
  currentAlias,
  currentProfile,
  currentShareTools,
  busy,
  error,
  onClose,
  onClearError,
  onRequireAuth,
  onConfirm,
}: {
  action: LeaderboardDialogAction | null;
  source: LeaderboardSource;
  supportsProfiles: boolean;
  supportsToolUsage: boolean;
  currentAlias: string | null;
  currentProfile: LeaderboardProfile | null;
  currentShareTools: boolean;
  busy: boolean;
  error: string | null;
  onClose: () => void;
  onClearError: () => void;
  onRequireAuth: (reason: unknown) => void;
  onConfirm: (payload: MembershipSubmitPayload) => Promise<"expired" | void>;
}) {
  const t = leaderboardText();
  const title =
    action === "leave"
      ? t.leaveDialogTitle
      : action === "sharing"
        ? t.toolUsageSettings
        : action === "identity"
          ? t.identityDialogTitle
          : t.joinDialogTitle;

  return (
    <Dialog
      open={action !== null}
      onOpenChange={(next) => {
        if (!next && !busy) onClose();
      }}
      title={title}
    >
      {action !== null && (
        <LeaderboardActionDialogBody
          key={action}
          action={action}
          source={source}
          supportsProfiles={supportsProfiles}
          supportsToolUsage={supportsToolUsage}
          currentAlias={currentAlias}
          currentProfile={currentProfile}
          currentShareTools={currentShareTools}
          busy={busy}
          error={error}
          onClose={onClose}
          onClearError={onClearError}
          onRequireAuth={onRequireAuth}
          onConfirm={onConfirm}
        />
      )}
    </Dialog>
  );
}

function LeaderboardActionDialogBody({
  action,
  source,
  supportsProfiles,
  supportsToolUsage,
  currentAlias,
  currentProfile,
  currentShareTools,
  busy,
  error,
  onClose,
  onClearError,
  onRequireAuth,
  onConfirm,
}: {
  action: LeaderboardDialogAction;
  source: LeaderboardSource;
  supportsProfiles: boolean;
  supportsToolUsage: boolean;
  currentAlias: string | null;
  currentProfile: LeaderboardProfile | null;
  currentShareTools: boolean;
  busy: boolean;
  error: string | null;
  onClose: () => void;
  onClearError: () => void;
  onRequireAuth: (reason: unknown) => void;
  onConfirm: (payload: MembershipSubmitPayload) => Promise<"expired" | void>;
}) {
  const t = leaderboardText();
  const nameHintId = useId();
  const nameErrorId = useId();
  const fileInputRef = useRef<HTMLInputElement>(null);
  const previewSeqRef = useRef(0);
  const avatarSeqRef = useRef(0);
  const onRequireAuthRef = useRef(onRequireAuth);
  onRequireAuthRef.current = onRequireAuth;

  const canConfigurePublic = supportsProfiles && (action === "join" || action === "identity");
  const [mode, setMode] = useState<IdentityMode>(() =>
    action === "identity" && supportsProfiles && currentProfile ? "public" : "anonymous",
  );
  const [shareTools, setShareTools] = useState<boolean>(() =>
    action === "sharing" ? currentShareTools : false,
  );
  const [preview, setPreview] = useState<LeaderboardProfile | null>(null);
  const [previewLoading, setPreviewLoading] = useState(false);
  const [previewError, setPreviewError] = useNotice(null);
  const [expired, setExpired] = useState(false);
  const draftId = useRef<string | null>(null);
  const [previewAttempt, setPreviewAttempt] = useState(0);

  const [customName, setCustomName] = useState("");
  const [customNameTouched, setCustomNameTouched] = useState(false);
  const [customAvatar, setCustomAvatar] = useState<string | null>(null);
  const [avatarBusy, setAvatarBusy] = useState(false);
  const [avatarError, setAvatarError] = useNotice(null);

  useEffect(() => {
    return () => {
      previewSeqRef.current += 1;
      avatarSeqRef.current += 1;
    };
  }, []);

  useEffect(() => {
    if (!canConfigurePublic || mode !== "public" || preview !== null) return;
    const seq = ++previewSeqRef.current;
    setPreviewLoading(true);
    setPreviewError(null);
    void app.leaderboardPreview(source).then(
      (loaded) => {
        if (seq !== previewSeqRef.current) return;
        setPreview(loaded);
        setPreviewLoading(false);
        if (loaded.provider === "custom" && loaded.publicId !== draftId.current) {
          setCustomName(loaded.displayName);
          setCustomAvatar(isSafeInlineJpeg(loaded.avatar) ? loaded.avatar : null);
          setCustomNameTouched(false);
          setAvatarError(null);
        }
        draftId.current = loaded.provider === "custom" ? loaded.publicId : null;
      },
      (reason) => {
        if (seq !== previewSeqRef.current) return;
        setPreviewLoading(false);
        if (requiresLogin(reason)) {
          onRequireAuthRef.current(reason);
          return;
        }
        if (isUnsupportedServerError(reason)) {
          setPreviewError(() => leaderboardText().previewUnsupported);
          return;
        }
        if (reason instanceof ApiError && reason.kind === "forbidden") {
          setPreviewError(() => leaderboardText().sharedSpace);
          return;
        }
        if (reason instanceof ApiError && [409, 422].includes(reason.status ?? 0)) {
          setPreviewError(() => reason.status === 409 ? leaderboardText().previewExpired : leaderboardText().profileUnavailable);
          return;
        }
        setPreviewError(() => errorMessage(reason));
      },
    );
    return () => {
      previewSeqRef.current += 1;
    };
  }, [action, canConfigurePublic, currentProfile, mode, preview, previewAttempt, setAvatarError, setPreviewError, source]);

  if (action === "leave") {
    return (
      <div className="space-y-4">
        <p className="text-[13px] leading-6 text-ink-2">
          {currentProfile ? t.leaveDialogBodyPublic : t.leaveDialogBody}
        </p>
        {error && <p role="alert" className="text-xs leading-5 text-bad">{error}</p>}
        <div className="flex justify-end gap-2 pt-1">
          <Button disabled={busy} onClick={onClose}>{t.cancel}</Button>
          <Button variant="danger" disabled={busy} onClick={() => onConfirm({ kind: "leave" })}>
            {busy ? t.leaving : t.confirmLeave}
          </Button>
        </div>
      </div>
    );
  }

  if (action === "sharing") {
    const shareToolsChanged = shareTools !== currentShareTools;
    return (
      <form
        onSubmit={(event) => {
          event.preventDefault();
          if (!busy && shareToolsChanged) {
            void onConfirm({ kind: "edit-share-tools", shareTools });
          }
        }}
        className="space-y-3"
      >
        <div className="space-y-2.5">
          <div
            data-testid="leaderboard-share-tools-control"
            className="rounded-[var(--radius-control)] border border-line/70 bg-surface p-3"
          >
            <div className="flex items-start justify-between gap-3">
              <div className="min-w-0 space-y-1">
                <div className="text-[13px] font-medium text-ink">{t.shareToolsLabel}</div>
                <p className="text-xs leading-5 text-ink-2">
                  {shareTools ? t.shareToolsOnHint : t.shareToolsEditOffHint}
                </p>
              </div>
              <div className="pt-0.5">
                <Switch
                  checked={shareTools}
                  onChange={(next) => {
                    setShareTools(next);
                    onClearError();
                  }}
                  label={t.shareToolsLabel}
                  disabled={busy}
                />
              </div>
            </div>
          </div>
          <p className="text-xs leading-5 text-ink-3">
            {currentProfile ? t.shareToolsKeepPublicNote : t.shareToolsAnonymousNote}
          </p>
          {!shareToolsChanged && (
            <p className="text-xs leading-5 text-ink-3">{t.sharingUpToDate}</p>
          )}
        </div>
        {error && <p role="alert" className="text-xs leading-5 text-bad">{error}</p>}
        <div className="flex justify-end gap-2 pt-1">
          <Button disabled={busy} onClick={onClose}>{t.cancel}</Button>
          <Button type="submit" variant="primary" disabled={busy || !shareToolsChanged}>
            {busy ? t.saving : t.save}
          </Button>
        </div>
      </form>
    );
  }

  const isJoin = action === "join";
  const isCustomPreview = preview?.provider === "custom";
  const nameValidation = validateCustomDisplayName(customName);
  const trimmedNameLength = countUnicodeChars(customName.trim());
  const showNameError = isCustomPreview && !nameValidation.ok && (customNameTouched || customName.length > 0);
  const nameErrorMessage = showNameError ? t.nameErrors[nameValidation.reason] : null;

  const livePreviewProfile: LeaderboardProfile | null = preview
    ? preview.provider === "custom"
      ? {
          publicId: preview.publicId,
          provider: "custom",
          displayName: customName.trim(),
          avatar: customAvatar,
        }
      : preview
    : null;

  const candidateProfile: LeaderboardProfile | null = (() => {
    if (mode !== "public" || !preview || previewLoading || avatarBusy) return null;
    if (preview.provider === "custom") {
      if (!nameValidation.ok) return null;
      return {
        publicId: preview.publicId,
        provider: "custom",
        displayName: nameValidation.value,
        avatar: customAvatar,
      };
    }
    if (!preview.displayName.trim()) return null;
    return preview;
  })();

  const submitShareTools = isJoin && supportsToolUsage ? shareTools : undefined;

  const identityUnchanged =
    action === "identity" &&
    (mode === "anonymous"
      ? currentProfile === null
      : candidateProfile !== null && profilesEqual(candidateProfile, currentProfile));

  const canSubmit = (() => {
    if (busy || avatarBusy || (expired && mode === "public")) return false;
    if (isJoin) {
      if (!supportsProfiles || mode === "anonymous") return true;
      return candidateProfile !== null;
    }
    if (mode === "anonymous") return currentProfile !== null;
    return candidateProfile !== null && !profilesEqual(candidateProfile, currentProfile);
  })();

  function handleModeChange(next: IdentityMode) {
    if (busy || next === mode) return;
    if (next === "anonymous") {
      previewSeqRef.current += 1;
      setPreviewLoading(false);
    }
    setMode(next);
    onClearError();
  }

  function handleSelectAvatar(file: File) {
    if (busy) return;
    const seq = ++avatarSeqRef.current;
    setAvatarBusy(true);
    setAvatarError(null);
    onClearError();
    void processAvatarFile(file).then(
      (dataUrl) => {
        if (seq !== avatarSeqRef.current) return;
        setCustomAvatar(dataUrl);
        setAvatarBusy(false);
      },
      (reason) => {
        if (seq !== avatarSeqRef.current) return;
        setAvatarBusy(false);
        const code = reason instanceof AvatarProcessError ? reason.reason : "decodeFailed";
        setAvatarError(() => leaderboardText().avatarErrors[code]);
      },
    );
  }

  function handleClearAvatar() {
    if (busy) return;
    avatarSeqRef.current += 1;
    setAvatarBusy(false);
    setCustomAvatar(null);
    setAvatarError(null);
    onClearError();
  }

  async function handleSubmit() {
    if (!canSubmit) return;
    if (isJoin) {
      if (!supportsProfiles || mode === "anonymous") {
        await onConfirm({ kind: "join-anonymous", shareTools: submitShareTools });
      } else if (candidateProfile) {
        if (await onConfirm({ kind: "join-public", profile: candidateProfile, shareTools: submitShareTools }) === "expired") setExpired(true);
      }
      return;
    }
    if (mode === "anonymous") {
      await onConfirm({ kind: "edit-anonymous" });
    } else if (candidateProfile) {
      if (await onConfirm({ kind: "edit-public", profile: candidateProfile }) === "expired") setExpired(true);
    }
  }

  const sharingToolsActive = supportsToolUsage && (isJoin ? shareTools : currentShareTools);
  const scopePoints = isJoin
    ? sharingToolsActive ? t.joinPublicPointsWithTools : t.joinPublicPoints
    : sharingToolsActive ? t.editPublicPointsWithTools : t.editPublicPoints;
  const previewProviderChanged =
    !isJoin && currentProfile !== null && preview !== null && preview.provider !== currentProfile.provider;
  const providerSourceNote =
    preview?.provider === "github"
      ? t.previewSourceGitHub
      : preview?.provider === "google"
        ? t.previewSourceGoogle
        : preview?.provider === "custom"
          ? t.previewSourceCustom
          : null;

  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        void handleSubmit();
      }}
      className="space-y-3"
    >
      <div className={`${expired || error ? "max-h-[calc(100vh-14rem)]" : "max-h-[calc(100vh-10rem)]"} space-y-2.5 overflow-y-auto pr-1 -mr-1`}>
        {canConfigurePublic && (
          <fieldset disabled={busy} className="flex items-center justify-between gap-3">
            <span className="text-xs font-medium text-ink-2">{t.identityModeLabel}</span>
            <Segmented
              size="sm"
              label={t.identityModeLabel}
              value={mode}
              options={IDENTITY_MODES}
              onChange={handleModeChange}
            />
          </fieldset>
        )}

        {mode === "anonymous" ? (
          isJoin ? (
            <div className="space-y-3">
              <p className="text-[13px] leading-6 text-ink-2">{t.joinDialogLead}</p>
              <ul className="space-y-2 rounded-[var(--radius-control)] border border-line/70 bg-surface-2/50 p-3">
                {t.joinDialogPoints.map((point) => (
                  <li key={point} className="flex items-start gap-2 text-xs leading-5 text-ink-2">
                    <Check className="mt-0.5 h-3.5 w-3.5 shrink-0 text-primary" aria-hidden />
                    <span>{point}</span>
                  </li>
                ))}
              </ul>
            </div>
          ) : currentProfile ? (
            <div className="space-y-2 rounded-[var(--radius-control)] border border-line/70 bg-surface-2/50 p-3">
              <p className="flex items-center gap-1.5 text-[13px] font-medium text-ink">
                <Info className="h-3.5 w-3.5 shrink-0 text-primary" aria-hidden />
                <span>{t.switchToAnonymousTitle}</span>
              </p>
              <p className="text-xs leading-5 text-ink-2">
                {supportsToolUsage && currentShareTools ? t.switchToAnonymousBodyWithTools : t.switchToAnonymousBody}
              </p>
            </div>
          ) : (
            <p className="rounded-[var(--radius-control)] border border-line/70 bg-surface-2/50 p-3 text-xs leading-5 text-ink-2">
              {currentAlias ? t.identityCurrentAnonymous({ alias: currentAlias }) : t.identityCurrentAnonymousFallback}
            </p>
          )
        ) : (
          <div className="space-y-2.5">
            <div
              data-testid="leaderboard-profile-preview"
              className="rounded-[var(--radius-control)] border border-line/80 bg-surface-2/50 p-2.5"
            >
              <div className="mb-1.5 text-[11px] font-medium text-ink-3">{t.previewHeading}</div>
              {previewLoading ? (
                <div className="flex items-center gap-2.5" aria-busy="true">
                  <Skeleton className="h-9 w-9 shrink-0 rounded-full" />
                  <div className="min-w-0 flex-1 space-y-1.5">
                    <Skeleton className="h-3.5 w-32" />
                    <Skeleton className="h-3 w-20" />
                  </div>
                  <span className="sr-only">{t.previewLoading}</span>
                </div>
              ) : previewError ? (
                <div className="space-y-2">
                  <p role="alert" className="text-xs leading-5 text-bad">{previewError}</p>
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={busy}
                    onClick={() => setPreviewAttempt((value) => value + 1)}
                  >
                    <RefreshCw className="h-3.5 w-3.5" aria-hidden />
                    {t.retry}
                  </Button>
                </div>
              ) : livePreviewProfile ? (
                <div className="space-y-1.5">
                  <PublicProfileIdentity
                    profile={livePreviewProfile}
                    size="md"
                    emphasized
                    emptyNamePlaceholder={t.customNamePreviewEmpty}
                  />
                  {providerSourceNote && (
                    <p className="text-[11px] leading-4 text-ink-3">{providerSourceNote}</p>
                  )}
                  {previewProviderChanged && (
                    <p className="text-[11px] leading-4 text-ink-2">{t.previewReplaceProviderNote}</p>
                  )}
                </div>
              ) : null}
            </div>

            {isCustomPreview && (
              <div className="space-y-2.5 rounded-[var(--radius-control)] border border-line/70 bg-surface p-2.5">
                <Field
                  label={t.customNameLabel}
                  hint={
                    <span id={nameHintId}>
                      {t.customNameHint({ count: trimmedNameLength, max: MAX_DISPLAY_NAME_LENGTH })}
                    </span>
                  }
                >
                  <input
                    type="text"
                    value={customName}
                    disabled={busy}
                    autoComplete="nickname"
                    placeholder={t.customNamePlaceholder}
                    aria-invalid={showNameError || undefined}
                    aria-describedby={nameErrorMessage ? `${nameErrorId} ${nameHintId}` : nameHintId}
                    onChange={(event) => {
                      setCustomName(event.currentTarget.value);
                      if (!customNameTouched) setCustomNameTouched(true);
                      onClearError();
                    }}
                    onBlur={() => setCustomNameTouched(true)}
                    className={cn(inputClass, showNameError && "border-bad focus:border-bad")}
                  />
                </Field>
                {nameErrorMessage && (
                  <p id={nameErrorId} role="alert" className="-mt-1 text-xs leading-5 text-bad">
                    {nameErrorMessage}
                  </p>
                )}

                <div className="space-y-1 border-t border-line/60 pt-2">
                  <input
                    ref={fileInputRef}
                    type="file"
                    accept="image/png,image/jpeg,image/webp"
                    aria-label={t.avatarFileLabel}
                    data-testid="leaderboard-avatar-input"
                    className="hidden"
                    onChange={(event) => {
                      const file = event.currentTarget.files?.[0];
                      event.currentTarget.value = "";
                      if (file) handleSelectAvatar(file);
                    }}
                  />
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="text-[13px] font-medium text-ink">{t.avatarLabel}</span>
                    <div className="flex shrink-0 items-center gap-1.5">
                      <Button
                        size="sm"
                        variant="outline"
                        disabled={busy || avatarBusy}
                        onClick={() => fileInputRef.current?.click()}
                      >
                        <Upload className="h-3.5 w-3.5" aria-hidden />
                        {avatarBusy
                          ? t.avatarProcessing
                          : customAvatar
                            ? t.avatarChange
                            : t.avatarChoose}
                      </Button>
                      {customAvatar && (
                        <Button
                          size="sm"
                          variant="ghost"
                          disabled={busy || avatarBusy}
                          onClick={handleClearAvatar}
                        >
                          <Trash2 className="h-3.5 w-3.5" aria-hidden />
                          {t.avatarClear}
                        </Button>
                      )}
                    </div>
                  </div>
                  <p className="text-[11px] leading-4 text-ink-3">{t.avatarHint}</p>
                  {avatarError && (
                    <p role="alert" className="text-xs leading-5 text-bad">{avatarError}</p>
                  )}
                </div>
              </div>
            )}

            <ul className="space-y-1 rounded-[var(--radius-control)] border border-line/70 bg-surface-2/40 p-2.5">
              {scopePoints.map((point) => (
                <li key={point} className="flex items-start gap-2 text-[11px] leading-4 text-ink-2">
                  <Check className="mt-0.5 h-3 w-3 shrink-0 text-primary" aria-hidden />
                  <span>{point}</span>
                </li>
              ))}
            </ul>
          </div>
        )}

        {isJoin && supportsToolUsage && (
          <div
            data-testid="leaderboard-share-tools-control"
            className="rounded-[var(--radius-control)] border border-line/70 bg-surface p-3"
          >
            <div className="flex items-start justify-between gap-3">
              <div className="min-w-0 space-y-1">
                <div className="text-[13px] font-medium text-ink">{t.shareToolsLabel}</div>
                <p className="text-xs leading-5 text-ink-2">
                  {shareTools ? t.shareToolsOnHint : t.shareToolsJoinOffHint}
                </p>
              </div>
              <div className="pt-0.5">
                <Switch
                  checked={shareTools}
                  onChange={(next) => {
                    setShareTools(next);
                    onClearError();
                  }}
                  label={t.shareToolsLabel}
                  disabled={busy}
                />
              </div>
            </div>
          </div>
        )}

        {mode === "public" && identityUnchanged && (
          <p className="text-xs leading-5 text-ink-3">{t.identityUpToDate}</p>
        )}
      </div>

      {error && <p role="alert" className="text-xs leading-5 text-bad">{error}</p>}

      {expired && mode === "public" && (
        <div className="flex items-center gap-2">
          <p role="alert" className="flex-1 text-xs leading-5 text-bad">{t.previewExpired}</p>
          <Button type="button" size="sm" disabled={busy || avatarBusy} onClick={() => {
            setExpired(false);
            setPreview(null);
            onClearError();
          }}>{t.previewAgain}</Button>
        </div>
      )}
      <div className="flex justify-end gap-2 pt-1">
        <Button disabled={busy} onClick={onClose}>{t.cancel}</Button>
        <Button type="submit" variant="primary" disabled={!canSubmit}>
          {isJoin
            ? busy ? t.joining : t.confirmJoin
            : busy ? t.saving : t.save}
        </Button>
      </div>
    </form>
  );
}
