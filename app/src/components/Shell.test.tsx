import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { setLocale } from "@/i18n/locale";
import { StatusProvider } from "@/lib/status";
import type { AppStatus } from "@/lib/types";
import { ConnectServerProvider } from "@/pages/Pairing";
import { TipProvider } from "./ui";
import { Shell } from "./Shell";

const mocks = vi.hoisted(() => ({
  page: "overview" as "overview" | "leaderboard",
  status: vi.fn<() => Promise<AppStatus>>(),
  refreshAccount: vi.fn<() => Promise<string | null>>(),
  loginAccount: vi.fn(),
  logoutAccount: vi.fn(),
  pair: vi.fn(),
}));

vi.mock("@/lib/api", () => ({
  isTauri: () => false,
  errorMessage: () => "error",
  app: {
    status: mocks.status,
    refreshAccount: mocks.refreshAccount,
    loginAccount: mocks.loginAccount,
    logoutAccount: mocks.logoutAccount,
    pair: mocks.pair,
    requestLoginCode: vi.fn().mockResolvedValue(undefined),
  },
}));

vi.mock("@/lib/nav", async (original) => ({
  ...await original<typeof import("@/lib/nav")>(),
  useNav: () => ({
    page: mocks.page,
    go: vi.fn(),
    sessionKey: null,
    openSession: vi.fn(),
  }),
}));

vi.mock("./FilterBar", () => ({
  RangePicker: () => null,
  DeviceScopePicker: () => null,
  FilterMenu: () => null,
  RefreshStatus: () => null,
}));
vi.mock("./SessionDrawer", () => ({ SessionDrawer: () => null }));
vi.mock("./UpdateNotice", () => ({ UpdateNotice: () => null, UpdateDialog: () => null }));
vi.mock("@/pages/Overview", () => ({ Overview: () => <div data-testid="overview-stub" /> }));

function makeStatus(overrides: Partial<AppStatus> = {}): AppStatus {
  return {
    paired: true,
    mode: "local",
    deviceId: "dev_fixture",
    server: null,
    appVersion: "0.5.56",
    autostart: false,
    platform: "macos",
    formFactor: "laptop",
    cloudServer: "https://tokenlens.online",
    collector: {
      running: true,
      paused: false,
      lastScanAt: null,
      lastUploadAt: null,
      lastHeartbeatAt: null,
      backlog: 0,
      uploadState: null,
      backfillComplete: true,
      lastError: null,
    },
    accountEmail: null,
    accountProvider: null,
    accountDisplayName: null,
    accountAvatarUrl: null,
    accountSpace: null,
    accountExpired: false,
    ...overrides,
  };
}

async function renderShell(initial: AppStatus) {
  mocks.status.mockResolvedValue(initial);
  mocks.refreshAccount.mockResolvedValue(initial.accountEmail);
  const view = render(
    <TipProvider>
      <StatusProvider>
        <ConnectServerProvider>
          <Shell />
        </ConnectServerProvider>
      </StatusProvider>
    </TipProvider>,
  );
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });
  return view;
}

beforeEach(() => {
  setLocale("zh-CN");
  mocks.page = "overview";
  mocks.status.mockReset();
  mocks.refreshAccount.mockReset();
  mocks.loginAccount.mockReset();
  mocks.logoutAccount.mockReset();
  mocks.pair.mockReset();
});

afterEach(() => {
  cleanup();
  setLocale("zh-CN");
});

describe("account-expired top banner", () => {
  it("shows bilingual copy when expired in local mode, persists across cancel, and clears on re-login", async () => {
    await renderShell(makeStatus({ mode: "local", accountExpired: true }));
    const banner = screen.getByTestId("account-expired-banner");
    expect(banner.textContent).toContain("登录已过期，云端同步已暂停");
    expect(screen.getByRole("button", { name: "重新登录" })).toBeTruthy();

    act(() => { setLocale("en"); });
    expect(banner.textContent).toContain("Sign-in expired. Cloud sync is paused.");
    expect(screen.getByRole("button", { name: "Sign in again" })).toBeTruthy();

    act(() => { setLocale("zh-CN"); });
    fireEvent.click(screen.getByRole("button", { name: "重新登录" }));
    expect(screen.getByRole("dialog")).toBeTruthy();

    // Cancelling the dialog leaves the banner visible.
    fireEvent.click(screen.getByRole("button", { name: "关闭对话框" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.getByTestId("account-expired-banner")).toBeTruthy();

    // Completing re-login clears accountExpired and hides the banner automatically.
    const restored = makeStatus({
      mode: "server",
      server: "https://tokenlens.online",
      accountEmail: "back@example.test",
      accountSpace: "我的空间",
      accountExpired: false,
    });
    mocks.loginAccount.mockResolvedValue(restored);
    mocks.status.mockResolvedValue(restored);
    fireEvent.click(screen.getByRole("button", { name: "重新登录" }));
    fireEvent.click(screen.getByRole("button", { name: "使用邮箱继续" }));
    fireEvent.change(screen.getByLabelText("邮箱"), { target: { value: "back@example.test" } });
    fireEvent.change(screen.getByLabelText("验证码"), { target: { value: "123456" } });
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "登录并连接" }));
      await Promise.resolve();
    });
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.queryByTestId("account-expired-banner")).toBeNull();
  });

  it("does not show on explicit sign-out", async () => {
    const signedIn = makeStatus({
      mode: "server",
      server: "https://tokenlens.online",
      accountEmail: "active@example.test",
      accountDisplayName: "octocat",
      accountProvider: "github",
      accountExpired: false,
    });
    const signedOut = makeStatus({ mode: "local", accountExpired: false });
    mocks.logoutAccount.mockResolvedValue(signedOut);
    await renderShell(signedIn);
    expect(screen.queryByTestId("account-expired-banner")).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "退出登录" }));
    const confirmButtons = screen.getAllByRole("button", { name: "退出登录" });
    await act(async () => {
      fireEvent.click(confirmButtons[confirmButtons.length - 1]!);
      await Promise.resolve();
    });
    expect(screen.queryByTestId("account-expired-banner")).toBeNull();
  });

  it.each([
    ["unsigned local mode", makeStatus({ mode: "local", accountExpired: false })],
    ["signed-in cloud mode", makeStatus({ mode: "server", server: "https://tokenlens.online", accountEmail: "a@example.test", accountExpired: false })],
    ["plain self-hosted device pairing", makeStatus({ mode: "server", server: "https://self.example.test", accountEmail: null, accountExpired: false })],
    ["stale flag while still signed in", makeStatus({ mode: "server", server: "https://tokenlens.online", accountEmail: "a@example.test", accountExpired: true })],
  ])("does not falsely show for %s", async (_label, fixture) => {
    await renderShell(fixture);
    expect(screen.queryByTestId("account-expired-banner")).toBeNull();
  });
});
