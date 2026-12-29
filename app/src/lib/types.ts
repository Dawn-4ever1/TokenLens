// Mirrors server/src/dashboard.rs (camelCase JSON); see docs/04 §8.

export type Precision = "measured" | "estimated" | "mixed" | "unknown";

export interface RangeOut {
  from: string;
  to: string;
  timeZone: string;
}

export interface Breakdown {
  totalTokens: number;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  reasoningTokens: number;
}

export interface Measures extends Breakdown {
  costUsd: number | null;
  unpricedTokens: number;
  credits: number | null;
  messageCount: number;
  cacheHitRate: number | null;
  precision: Precision;
}

export interface Point extends Breakdown {
  costUsd: number;
  unpricedTokens: number;
  messageCount: number;
}

export interface Slice extends Measures {
  key: string;
  label: string;
}

export type CaveatCode =
  | "estimated_qoder"
  | "unknown_precision"
  | "estimated_cost"
  | "partial_cost"
  | "unpriced_tokens"
  | "device_long_offline"
  | "collector_outdated"
  | "app_outdated"
  | "backfill_incomplete"
  | "client_error"
  | "imported_history";

export interface Caveat {
  code: CaveatCode;
  message: string;
  severity: "info" | "warning" | "error";
  deviceId?: string;
  client?: string;
}

export interface Summary extends Measures {
  range: RangeOut;
  sessionCount: number;
  turnCount: number;
  activeDays: number;
  byClient: Slice[];
  byModel: (Slice & {
    /** Weighted decode speed (output tokens/s) across valid decode samples, including subagents; omitted when unavailable. */
    decodeTps?: number;
    /** @deprecated Legacy pre-decode output TPS; ignored by the UI and never mixed with `decodeTps`. */
    outputTps?: number;
  })[];
  byDevice: Slice[];
  byProject: Slice[];
  caveats: Caveat[];
  /** Which public price catalog the cost estimates use (D042); null until the server has one. */
  pricing: PricingInfo | null;
  generatedAt: string;
}

export interface PricingInfo {
  /** Local date of the newest catalog download, YYYY-MM-DD. */
  asOf: string;
  version: string;
}

export type Bucket = "hour" | "day" | "week" | "month";
export interface LeaderboardSource { server: string; email: string }
export type LeaderboardPeriod = "today" | "week" | "month";
export type LeaderboardToolKey =
  | "claude"
  | "codex"
  | "antigravity"
  | "dsh"
  | "zcode"
  | "qoder"
  | "opencode"
  | "cursor"
  | "other";
export type LeaderboardToolTokens = Record<LeaderboardToolKey, number>;
export interface LeaderboardProfile {
  publicId: string;
  provider: "github" | "google" | "custom";
  displayName: string;
  /** Bounded inline JPEG thumbnail. Never a remote image URL. */
  avatar: string | null;
}
export interface LeaderboardEntry {
  profile?: LeaderboardProfile | null;
  rank: number;
  alias: string;
  totalTokens: number;
  isMe: boolean;
  /** Present when the server supports tool breakdowns and this row's breakdown is visible. */
  toolTokens?: LeaderboardToolTokens | null;
}
export interface Leaderboard extends RangeOut {
  supportsProfiles?: boolean;
  supportsToolUsage?: boolean;
  profile?: LeaderboardProfile | null;
  shareTools?: boolean;
  period: LeaderboardPeriod;
  joined: boolean;
  alias: string | null;
  participantCount: number;
  entries: LeaderboardEntry[];
  me: LeaderboardEntry | null;
}

export type GroupBy = "none" | "client" | "model" | "device" | "project";

export interface Series extends Measures {
  key: string;
  label: string;
  points: Point[];
}

export interface Timeseries {
  range: RangeOut;
  bucket: Bucket;
  groupBy: GroupBy;
  buckets: string[];
  series: Series[];
  generatedAt: string;
}

export interface HeatDay {
  date: string;
  totalTokens: number;
  costUsd: number;
  messageCount: number;
}

export interface HeatCell {
  weekday: number;
  hour: number;
  totalTokens: number;
  messageCount: number;
}

export interface Heatmap {
  range: RangeOut;
  kind: "calendar" | "hour_weekday";
  days?: HeatDay[];
  cells?: HeatCell[];
  maxTotalTokens: number;
  generatedAt: string;
}

export interface SessionSummary extends Measures {
  sessionKey: string;
  sessionId: string;
  title?: string;
  deviceId: string;
  deviceName: string;
  client: string;
  models: string[];
  projectLabel?: string;
  startedAt: string;
  lastUsedAt: string;
  turnCount: number;
  subagentCount: number;
  /** Weighted whole main-session decode speed (output tokens/s) across valid decode samples; omitted when unavailable or on older servers. */
  decodeTps?: number;
  /** @deprecated Legacy pre-decode output TPS; ignored by the UI and never mixed with `decodeTps`. */
  outputTps?: number;
}

export type SessionSort = "recent" | "tokens" | "cost" | "turns";

export interface SessionPage {
  range: RangeOut;
  sessions: SessionSummary[];
  total: number;
  nextCursor?: string;
  generatedAt: string;
}

export interface SessionTurn extends Measures {
  index: number;
  startedAt: string;
  endedAt: string;
  /** Cumulative model step duration in milliseconds (not decode-only time). */
  durationMs?: number;
  /** True when every event in the turn recorded a valid duration (added in newer servers). */
  durationComplete?: boolean;
  /** Sum of valid paired decode durations (ms) from first content/reasoning/tool-arg token to completion. */
  decodeMs?: number;
  /** Sum of provider-measured output tokens for the same valid paired decode samples (already includes any provider-counted reasoning). */
  decodeTokens?: number;
  /** Sum of time-to-first-token waits (ms) across steps with reliable TTFT. */
  ttftMs?: number;
  /** Number of steps contributing to `ttftMs`. */
  ttftSteps?: number;
  /** Cumulative tool execution duration (ms) for this turn. */
  toolMs?: number;
  models: string[];
  isSubagent: boolean;
  subagentSessionId?: string;
}

export interface Subagent extends Measures {
  sessionId: string;
  startedAt: string;
  lastUsedAt: string;
  models: string[];
  turnCount: number;
}

export interface SessionDetail {
  session: SessionSummary;
  turns: SessionTurn[];
  subagents: Subagent[];
  /** Share of the whole session's cost, calculated before rounding when pricing is complete. */
  subagentCostShare?: number;
  truncated: boolean;
  generatedAt: string;
}

export interface ClientCoverage {
  client: string;
  detected: boolean;
  lastEventAt?: string;
  lastScanEvents?: number;
  errorCode?: string;
  updatedAt: string;
}

export type Connection = "online" | "offline" | "long_offline";

export type FormFactor = "laptop" | "desktop";

export interface DeviceStatus {
  deviceId: string;
  displayName: string;
  platform: string | null;
  formFactor: string | null;
  osName: string | null;
  osVersion: string | null;
  createdAt: string;
  lastSeenAt: string | null;
  lastUploadAt: string | null;
  collectorVersion: string | null;
  tokscaleRev: string | null;
  parserGeneration: string | null;
  backfillComplete: boolean;
  lastScanAt: string | null;
  lastScanDurationMs: number | null;
  outboxBacklog: number | null;
  connection: Connection;
  outdated: boolean;
  isCurrent: boolean;
  clients: ClientCoverage[];
}

export interface DeviceUsage extends Measures {
  deviceId: string;
  byClient: Slice[];
}

export interface Devices {
  range: RangeOut;
  devices: DeviceStatus[];
  usage: DeviceUsage[];
  clients: string[];
  caveats: Caveat[];
  thresholds: { onlineMs: number; longOfflineMs: number };
  minCollectorVersion: string;
  generatedAt: string;
}

export interface FilterOption {
  key: string;
  label: string;
  totalTokens: number;
  isCurrent?: boolean;
}

export interface FilterOptions {
  devices: FilterOption[];
  clients: FilterOption[];
  models: FilterOption[];
  projects: FilterOption[];
  firstEventDate?: string;
  timeZone: string;
}

export interface Health {
  status: string;
  serverVersion: string;
  schemaVersion: number;
  /** Stored rows of this device's tenant only. */
  eventCount: number;
  deviceCount: number;
  lastIngestAt?: string;
  timeZone: string;
  minCollectorVersion: string;
  minAppVersion: string;
  generatedAt: string;
}

/** Local app state from the Rust side; never contains a token. */
export interface AppStatus {
  paired: boolean;
  /** Current dashboard source. Local collection continues with either source. */
  mode: "local" | "server" | null;
  deviceId: string | null;
  /** Connected server address, also present while viewing local data; null if disconnected. */
  server: string | null;
  appVersion: string;
  collector: {
    running: boolean;
    paused: boolean;
    lastScanAt: number | null;
    lastUploadAt: number | null;
    lastHeartbeatAt: number | null;
    backlog: number | null;
    uploadState: string | null;
    backfillComplete: boolean | null;
    lastError: string | null;
  };
  autostart: boolean | null;
  /** Explicit Mac menu-bar number preference; null on Windows/Linux and older servers. */
  menuBarTotal?: boolean | null;
  platform: "macos" | "windows" | "linux";
  /** Product-family default; the user can still change it before pairing. */
  formFactor: FormFactor;
  /** Hosted service preselected for new connections (D049). */
  cloudServer: string;
  /** Signed-in account email, or null when this computer is not signed in. */
  accountEmail: string | null;
  /** Sign-in method ("github"/"google") when the server reports one (D051). */
  accountProvider: string | null;
  accountDisplayName: string | null;
  accountAvatarUrl: string | null;
  /** Name of the signed-in space. */
  accountSpace: string | null;
  /** True when the account session expired or was revoked and the app fell back to local mode; cleared on re-login or sign-out. */
  accountExpired?: boolean;
  /** Minimum app version required by the connected server, if enforced. */
  minAppVersion?: string | null;
  /** True when the connected server rejected uploads because this app is too old. */
  appOutdated?: boolean;
}

export interface PairCode {
  code: string;
  expiresAt: string;
}

/** A space's replaceable pairing code; shown only after signing in (D049). */
export interface SpaceCode {
  code: string;
  replaceable: boolean;
}

/** Updater state from Rust; checking/downloading never carries user credentials. */
export interface UpdateStatus {
  autoCheck: boolean;
  phase: "idle" | "checking" | "available" | "latest" | "downloading" | "installing" | "error";
  version: string | null;
  notes: string | null;
  notesEn?: string | null;
  downloadedBytes: number;
  totalBytes: number | null;
  error: string | null;
  checkedAt: number | null;
}

/**
 * Subscription quotas the agents keep on this computer (D082). Read by the
 * Rust side from local files only; never contains account details or paths.
 */
export interface QuotaWindow {
  /** Window length; `null` when the agent does not say. */
  minutes: number | null;
  /** Models a separate allowance covers ("Opus"); `null` for all models. */
  scope: string | null;
  /** 0–100 */
  usedPercent: number;
  resetsAt: string | null;
}

export interface SubscriptionQuota {
  client: "claude" | "codex" | "devin-desktop" | "windsurf" | "jetbrains";
  plan: string | null;
  /** When the agent itself last read its quota. */
  updatedAt: string | null;
  status: "ok" | "unreadable";
  windows: QuotaWindow[];
}

export interface Quotas {
  subscriptions: SubscriptionQuota[];
}

export type PetSize = "small" | "medium" | "large";

export type PetActivity = "work" | "focus" | "sit" | "eat" | "drink" | "lie" | "sleep" | "stretch" | "yawn" | "look" | "play";
export type IdleLife = "lively" | "normal" | "quiet";
export type SystemNotificationMode = "off" | "whenOccluded" | "always";
export type PetLivePose = "waiting" | "error";
export type PetTaskChannel = "hook" | "t3";
export type PetTaskPhase = "waitingApproval" | "waitingInput" | "error" | "running" | "completed";
export type HookClient = "claude" | "codex" | "qoder";
export type HookClientStatus =
  | "notInstalled"
  | "installed"
  | "installedPendingConfirmation"
  | "connected"
  | "stalePath"
  | "invalidConfig";
export type PetTaskDecision = "allow" | "deny" | "terminal";
export type PetNotificationPermission = "supported" | "granted" | "denied" | "notDetermined" | "unavailable";

export interface PetPublicApproval {
  requestId: string;
  actionLabel: string;
  canInlineAllow: boolean;
  canInlineDeny: boolean;
  highRisk: boolean;
  armed: boolean;
}

export interface PetPublicLiveTask {
  id: string;
  channel: PetTaskChannel;
  tool: string;
  toolLabel: string;
  title: string;
  project: string | null;
  subagents: number;
  phase: PetTaskPhase;
  elapsedSecs: number;
  approval: PetPublicApproval | null;
}

export interface PetLiveCounts {
  waiting: number;
  error: number;
  running: number;
  total: number;
}

export type T3LiveStatus =
  | { kind: "detected"; running: boolean }
  | { kind: "notFound" };

export interface HooksStatus {
  claude: HookClientStatus;
  codex: HookClientStatus;
  qoder: HookClientStatus;
  inlineApprovalEnabled: boolean;
}

export interface PetLiveStatus {
  t3: T3LiveStatus;
  hooks: HooksStatus;
  liveCounts: PetLiveCounts;
  liveTasks: PetPublicLiveTask[];
}

export interface PetNotificationStatus {
  state: PetNotificationPermission;
  bundleReady: boolean;
}

export interface PetNotificationTestResult {
  ok: boolean;
  status: "sent" | "denied" | "unavailable";
}

export type PetState =
  | "attention"
  | "exhausted"
  | "paused"
  | "celebrating"
  | "thinking"
  | "working"
  | "sleeping"
  | "idle";

export type PetOneShot = "levelUp" | "firstToday" | "record";

export type PetLevel = 1 | 2 | 3 | 4 | 5;

export interface PetBadges {
  quotaWarn: boolean;
  offline: boolean;
  paused: boolean;
}

export interface PetToday {
  /** Includes cache reads, matching the dashboard Overview. */
  totalTokens: number | null;
  scope: "account" | "local";
}

export interface PetQuotaSummary {
  tool: string;
  label: string;
  usedPercent: number;
  resetsAt: string | null;
}

export interface PetGrowth {
  xp: number;
  level: PetLevel;
  stage: string;
  levelStartXp: number;
  nextLevelXp: number | null;
  activeDays: number;
  currentStreak: number;
  longestStreak: number;
  todayXp: number;
}

/** Snapshot pushed from Rust to the pet window (`pet://snapshot`) and returned by `pet_snapshot` (D083). */
export interface PetSnapshot {
  character: string;
  appearanceRevision?: number;
  size: PetSize;
  clickThrough: boolean;
  bubbles: boolean;
  growthDecorations?: boolean;
  hoverCard?: boolean;
  state: PetState;
  livePose?: PetLivePose | null;
  liveTasks?: PetPublicLiveTask[];
  liveCounts?: PetLiveCounts;
  activity?: PetActivity | null;
  activityLine?: string;
  oneShot: PetOneShot | null;
  notice?: { kind: "agentDone"; text: string; shownAt: string } | null;
  badges: PetBadges;
  today: PetToday;
  quota: PetQuotaSummary | null;
  growth: PetGrowth;
  generatedAt: string;
}

export interface PetSettings {
  enabled: boolean;
  character: string;
  size: PetSize;
  bubbles: boolean;
  agentDoneReminder: boolean;
  t3LiveEnabled: boolean;
  hookClaudeEnabled: boolean;
  hookCodexEnabled: boolean;
  hookQoderEnabled: boolean;
  inlineApprovalEnabled: boolean;
  doneMinDurationSecs: 0 | 15 | 60;
  soundEnabled: boolean;
  systemNotificationMode: SystemNotificationMode;
  idleLife: IdleLife;
  growthDecorations: boolean;
  hoverCard: boolean;
  clickThrough: boolean;
  macAllSpaces: boolean;
}

export interface PetSettingsPatch {
  enabled?: boolean;
  character?: string;
  size?: PetSize;
  bubbles?: boolean;
  agentDoneReminder?: boolean;
  t3LiveEnabled?: boolean;
  hookClaudeEnabled?: boolean;
  hookCodexEnabled?: boolean;
  hookQoderEnabled?: boolean;
  inlineApprovalEnabled?: boolean;
  doneMinDurationSecs?: 0 | 15 | 60;
  soundEnabled?: boolean;
  systemNotificationMode?: SystemNotificationMode;
  idleLife?: IdleLife;
  growthDecorations?: boolean;
  hoverCard?: boolean;
  clickThrough?: boolean;
  macAllSpaces?: boolean;
  resetPosition?: boolean;
  /** Characters offered in the native right-click menu. */
  catalog?: { id: string; name: string }[];
}

/** Mirrors `rules` in the Rust `pet_growth` reply (pet/model.rs). */
export interface PetGrowthRules {
  attendanceXp: number;
  streakStepXp: number;
  streakCapXp: number;
  /** Each reached day-total threshold adds its listed XP. */
  tokenTiers: { threshold: number; xp: number }[];
  sessionXp: number;
  sessionCapPerDayXp: number;
}

export interface PetGrowthInfo extends PetGrowth {
  sessionCount?: number;
  highWaterXp?: number;
  rules?: PetGrowthRules;
}

export type ApiErrorKind =
  | "not_paired"
  | "unauthorized"
  | "network"
  | "bad_request"
  | "not_found"
  | "forbidden"
  | "rate_limited"
  | "server"
  | "keychain"
  | "unavailable"
  | "bad_code"
  | "bad_email"
  | "not_signed_in"
  | "account_mismatch"
  | "InvalidConfig"
  | "hook_io"
  | "hook_not_installed"
  | "hook_config_changed";

export class ApiError extends Error {
  constructor(
    public kind: ApiErrorKind,
    public status?: number,
  ) {
    super(kind);
  }
}
