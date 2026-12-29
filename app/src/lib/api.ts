import { apiText } from "../i18n/zh-CN/api";
import type {
  AppStatus, FormFactor, HookClient, Leaderboard, LeaderboardPeriod, LeaderboardProfile, LeaderboardSource, PairCode,
  PetGrowthInfo, PetLiveStatus, PetNotificationStatus, PetNotificationTestResult, PetSettings, PetSettingsPatch,
  PetSnapshot, PetTaskDecision, Quotas, SpaceCode, UpdateStatus,
} from "./types";
import { ApiError, type ApiErrorKind } from "./types";
import type { Query } from "./range";

export const isTauri = (): boolean =>
  typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;

const KINDS: ApiErrorKind[] = [
  "not_paired", "unauthorized", "network", "bad_request", "not_found",
  "forbidden", "rate_limited", "server", "keychain", "unavailable",
  "bad_code", "bad_email", "not_signed_in", "account_mismatch",
  "InvalidConfig", "hook_io", "hook_not_installed", "hook_config_changed",
];

function toApiError(error: unknown): ApiError {
  if (error instanceof ApiError) return error;
  if (error && typeof error === "object" && "kind" in error) {
    const kind = (error as { kind: string }).kind as ApiErrorKind;
    const status = (error as { status?: number }).status;
    return new ApiError(KINDS.includes(kind) ? kind : "server", status);
  }
  return new ApiError("server");
}

function clean(query: Query): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [key, value] of Object.entries(query)) {
    if (value !== undefined && value !== "") out[key] = value;
  }
  return out;
}

async function call<T>(command: string, args: Record<string, unknown> = {}): Promise<T> {
  if (isTauri()) {
    const { invoke } = await import("@tauri-apps/api/core");
    try {
      return await invoke<T>(command, args);
    } catch (error) {
      throw toApiError(error);
    }
  }
  if (import.meta.env.DEV) {
    const mock = await import("./mock");
    try {
      return (await mock.command(command, args)) as T;
    } catch (error) {
      throw toApiError(error);
    }
  }
  throw new ApiError("unavailable");
}

/** GET /api/dashboard/{path}; the Rust side adds the read token. */
export function dashboardGet<T>(path: string, query: Query = {}): Promise<T> {
  return call<T>("dashboard_get", { path, query: clean(query) });
}

// Share-only writes must target an existing membership; null explicitly requests anonymity.
export type LeaderboardIdentityChange =
  | { profile: LeaderboardProfile | null; expectedAlias?: string; shareTools?: boolean }
  | { profile?: never; expectedAlias: string; shareTools: boolean };

export const app = {
  status: () => call<AppStatus>("app_status"),
  pair: (input: { server: string; code: string; formFactor: "laptop" | "desktop"; name: string; autostart: boolean }) =>
    call<AppStatus>("pair_device", input),
  useLocal: (input: { formFactor: "laptop" | "desktop"; name: string; autostart: boolean }) =>
    call<AppStatus>("use_local_mode", input),
  unpair: () => call<AppStatus>("unpair_device"),
  removeLocalDevice: () => call<AppStatus>("remove_local_device"),
  requestLoginCode: (server: string, email: string) =>
    call<void>("request_login_code", { server, email }),
  loginAccount: (input: {
    server: string;
    email: string;
    code: string;
    formFactor: "laptop" | "desktop";
    name: string;
    autostart: boolean;
  }) => call<AppStatus>("login_account", input),
  refreshAccount: () => call<string | null>("refresh_account"),
  accountPairCode: (rotate: boolean) => call<SpaceCode>("account_pair_code", { rotate }),
  leaderboard: (source: LeaderboardSource, period: LeaderboardPeriod) => call<Leaderboard>("leaderboard", { source, period }),
  leaderboardPreview: (source: LeaderboardSource) => call<LeaderboardProfile>("leaderboard_preview", { source }),
  // Omitted `identity` means membership only. Inside `identity`, omitting `profile`
  // keeps the published identity unchanged while explicit `null` requests anonymous.
  // `shareTools` is only sent when the server supports per-tool leaderboard columns.
  setLeaderboardJoined: (
    source: LeaderboardSource,
    joined: boolean,
    identity?: LeaderboardIdentityChange | null,
  ) => {
    const patch: Record<string, unknown> = {};
    if (identity) {
      if (identity.profile !== undefined) patch.profile = identity.profile;
      if (identity.expectedAlias !== undefined) patch.expectedAlias = identity.expectedAlias;
      if (identity.shareTools !== undefined) patch.shareTools = identity.shareTools;
    }
    return call<{ joined: boolean }>("set_leaderboard_joined", {
      source,
      joined,
      identity: Object.keys(patch).length > 0 ? patch : null,
    });
  },
  openGitHubProfile: (login: string) => call<void>("open_github_profile", { login }),
  logoutAccount: () => call<AppStatus>("logout_account"),
  startGitHubLogin: (server: string) =>
    call<{
      userCode: string;
      verificationUri: string;
      intervalSeconds?: number;
      expiresInSeconds?: number;
    }>("start_github_login", { server }),
  pollGitHubLogin: (input: {
    server: string;
    formFactor: "laptop" | "desktop";
    name: string;
    autostart: boolean;
  }) =>
    call<{ status: string; retryAfterSeconds?: number; failureCode?: string; app?: AppStatus }>("poll_github_login", input),
  openGitHubDevicePage: (url: string) => call<void>("open_github_device_page", { url }),
  startGoogleLogin: (server: string) =>
    call<{ authUrl: string }>("start_google_login", { server }),
  pollGoogleLogin: (input: {
    server: string;
    formFactor: "laptop" | "desktop";
    name: string;
    autostart: boolean;
  }) =>
    call<{ status: string; app?: AppStatus }>("poll_google_login", input),
  openGoogleAuthPage: (url: string) => call<void>("open_google_auth_page", { url }),
  setPaused: (paused: boolean) => call<AppStatus>("set_paused", { paused }),
  syncNow: () => call<AppStatus>("sync_now"),
  setAutostart: (enabled: boolean) => call<AppStatus>("set_autostart", { enabled }),
  setMenuBarTotal: (enabled: boolean) => call<AppStatus>("set_menu_bar_total", { enabled }),
  createPairCode: () => call<PairCode>("create_pair_code"),
  renameDevice: (deviceId: string, displayName: string) =>
    call<{ deviceId: string; displayName: string }>("rename_device", { deviceId, displayName }),
  setDeviceFormFactor: (deviceId: string, formFactor: FormFactor) =>
    call<{ deviceId: string; formFactor: FormFactor }>("set_device_form_factor", { deviceId, formFactor }),
  rotateCredentials: () => call<AppStatus>("rotate_credentials"),
  revokeDevice: (deviceId: string) => call<AppStatus>("revoke_device", { deviceId }),
  updateStatus: () => call<UpdateStatus>("update_status"),
  checkUpdate: () => call<UpdateStatus>("check_update"),
  installUpdate: (expectedVersion: string) => call<UpdateStatus>("install_update", { expectedVersion }),
  setAutoCheckUpdates: (enabled: boolean) => call<UpdateStatus>("set_auto_check_updates", { enabled }),
  /** Local files only: no request leaves this computer (D082). */
  subscriptionQuotas: () => call<Quotas>("subscription_quotas"),
  petSnapshot: () => call<PetSnapshot>("pet_snapshot"),
  petSettings: () => call<PetSettings>("pet_settings"),
  petLiveStatus: () => call<PetLiveStatus>("pet_live_status"),
  petHookInstall: (client: HookClient) => call<PetSettings>("pet_hook_install", { client }),
  petHookUninstall: (client: HookClient) => call<PetSettings>("pet_hook_uninstall", { client }),
  petHookRepair: (client: HookClient) => call<PetSettings>("pet_hook_repair", { client }),
  petTaskDecide: (taskId: string, requestId: string, decision: PetTaskDecision) =>
    call<boolean>("pet_task_decide", { taskId, requestId, decision }),
  petTaskFocus: (taskId: string) => call<boolean>("pet_task_focus", { taskId }),
  petTaskDismiss: (taskId: string) => call<boolean>("pet_task_dismiss", { taskId }),
  petSoundTest: (kind: "urgent" | "done") => call<boolean>("pet_sound_test", { kind }),
  petNotificationStatus: () => call<PetNotificationStatus>("pet_notification_status"),
  petNotificationTest: () => call<PetNotificationTestResult>("pet_notification_test"),
  petOpenNotificationSettings: () => call<boolean>("pet_open_notification_settings"),
  setPetSettings: (patch: PetSettingsPatch) => call<PetSettings>("set_pet_settings", { settings: patch }),
  petGrowth: () => call<PetGrowthInfo>("pet_growth"),
  resetPetGrowth: () => call<PetGrowthInfo>("reset_pet_growth"),
  petOpenDashboard: () => call<void>("pet_open_dashboard"),
  petContextMenu: () => call<void>("pet_context_menu"),
};

export function errorMessage(error: unknown): string {
  const kind = error instanceof ApiError ? error.kind : "server";
  switch (kind) {
    case "not_paired":
      return apiText().notPaired;
    case "unauthorized":
      return apiText().unauthorized;
    case "network":
      return apiText().network;
    case "rate_limited":
      return apiText().rateLimited;
    case "forbidden":
      return apiText().forbidden;
    case "not_found":
      return apiText().notFound;
    case "bad_request":
      return apiText().badRequest;
    case "keychain":
      return apiText().keychain;
    case "unavailable":
      return apiText().unavailable;
    case "bad_code":
      return apiText().badCode;
    case "account_mismatch":
      return apiText().accountMismatch;
    case "bad_email":
      return apiText().badEmail;
    case "not_signed_in":
      return apiText().notSignedIn;
    case "InvalidConfig":
      return apiText().invalidConfig;
    case "hook_io":
      return apiText().hookIo;
    case "hook_not_installed":
      return apiText().hookNotInstalled;
    case "hook_config_changed":
      return apiText().hookConfigChanged;
    default:
      return apiText().server;
  }
}
