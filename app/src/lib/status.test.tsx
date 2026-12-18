import { StrictMode } from "react";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ACCOUNT_REFRESH_INTERVAL_MS, StatusProvider, useStatus } from "./status";
import type { AppStatus } from "./types";

const api = vi.hoisted(() => ({
  status: vi.fn(),
  refreshAccount: vi.fn(),
  tauri: false,
  native: new Map<string, () => void>(),
}));
vi.mock("./api", () => ({ app: api, isTauri: () => api.tauri }));
vi.mock("@tauri-apps/api/event", () => ({
  listen: async (event: string, callback: () => void) => {
    api.native.set(event, callback);
    return () => {
      if (api.native.get(event) === callback) api.native.delete(event);
    };
  },
}));

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}

function localStatus(accountEmail: string | null = null, overrides: Partial<AppStatus> = {}): AppStatus {
  return {
    paired: true, mode: "local", deviceId: "dev_fixture", server: null,
    appVersion: "0.0.0", autostart: false, platform: "macos", formFactor: "laptop", cloudServer: "https://example.test",
    collector: {
      running: true, paused: false, lastScanAt: null, lastUploadAt: null,
      lastHeartbeatAt: null, backlog: 0, uploadState: null, backfillComplete: true, lastError: null,
    },
    accountEmail, accountProvider: null,
    accountDisplayName: accountEmail ? "Restored account" : null,
    accountAvatarUrl: null, accountSpace: null,
    accountExpired: false,
    ...overrides,
  };
}

function serverStatus(accountEmail: string | null = "saved@example.test", overrides: Partial<AppStatus> = {}): AppStatus {
  return localStatus(accountEmail, {
    mode: "server",
    server: "https://tokenlens.online",
    ...overrides,
  });
}

function StatusView() {
  const { status, error, set } = useStatus();
  return <>
    <output data-testid="account">{status ? status.accountEmail ?? "signed out" : "loading"}</output>
    <output data-testid="mode">{status?.mode ?? "none"}</output>
    <output data-testid="expired">{status?.accountExpired ? "expired" : "active"}</output>
    <output data-testid="collector">{status?.collector.running ? "running" : "waiting"}</output>
    <output data-testid="error">{error ? "error" : "ok"}</output>
    <button onClick={() => set(localStatus("new@example.test"))}>Sign in</button>
    <button onClick={() => set(localStatus())}>Sign out</button>
    <button onClick={() => set(serverStatus(null))}>Sync now</button>
  </>;
}

async function flush() { await act(async () => { await Promise.resolve(); }); }
let visible = true;

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-12-17T08:00:00Z"));
  visible = true;
  vi.spyOn(document, "hasFocus").mockReturnValue(true);
  api.tauri = false;
  api.native.clear();
  vi.spyOn(document, "visibilityState", "get").mockImplementation(() => (visible ? "visible" : "hidden"));
  api.status.mockReset().mockResolvedValue(localStatus());
  api.refreshAccount.mockReset();
});

afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.useRealTimers(); });

describe("saved account recovery", () => {
  it.each(["restored", "expired"])("checks a newly unlocked connection immediately: %s", async (outcome) => {
    api.tauri = true;
    const local = localStatus();
    local.collector.lastError = "collector_keychain_error";
    api.status.mockResolvedValue(local);
    const check = deferred<string | null>();
    api.refreshAccount.mockResolvedValueOnce(null).mockReturnValueOnce(check.promise);
    render(<StatusProvider><StatusView /></StatusProvider>);
    await flush();
    expect(api.refreshAccount).toHaveBeenCalledTimes(1);

    api.status.mockResolvedValue(serverStatus(null));
    // The native status notification can arrive before the sync command returns.
    if (outcome === "expired") {
      await act(async () => { api.native.get("status-changed")?.(); });
      expect(api.refreshAccount).toHaveBeenCalledTimes(2);
    }
    fireEvent.click(screen.getByText("Sync now"));
    await flush();
    expect(api.refreshAccount).toHaveBeenCalledTimes(2);
    const next = outcome === "restored" ? serverStatus() : localStatus(null, { accountExpired: true });
    api.status.mockResolvedValue(next);
    await act(async () => { check.resolve(next.accountEmail); });
    expect(screen.getByTestId("account").textContent).toBe(next.accountEmail ?? "signed out");
    expect(screen.getByTestId("expired").textContent).toBe(next.accountExpired ? "expired" : "active");
    await act(async () => { window.dispatchEvent(new Event("focus")); });
    expect(api.refreshAccount).toHaveBeenCalledTimes(2);
  });

  it("defers the unlocked connection check until the dashboard regains focus", async () => {
    api.refreshAccount.mockResolvedValue(null);
    render(<StatusProvider><StatusView /></StatusProvider>);
    await flush();
    vi.mocked(document.hasFocus).mockReturnValue(false);
    api.status.mockResolvedValue(serverStatus(null));
    fireEvent.click(screen.getByText("Sync now"));
    await flush();
    expect(api.refreshAccount).toHaveBeenCalledTimes(1);
    vi.mocked(document.hasFocus).mockReturnValue(true);
    await act(async () => { window.dispatchEvent(new Event("focus")); });
    expect(api.refreshAccount).toHaveBeenCalledTimes(2);
  });

  it("restores once through StrictMode while local state remains available, without polling the account", async () => {
    const restoring = deferred<string | null>();
    api.refreshAccount.mockReturnValue(restoring.promise);
    render(<StrictMode><StatusProvider><StatusView /></StatusProvider></StrictMode>);
    await flush();
    expect(api.refreshAccount).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId("account").textContent).toBe("signed out");
    expect(screen.getByTestId("collector").textContent).toBe("running");

    api.status.mockResolvedValue(localStatus("saved@example.test"));
    await act(async () => { restoring.resolve("saved@example.test"); });
    expect(screen.getByTestId("account").textContent).toBe("saved@example.test");
    const localReads = api.status.mock.calls.length;
    await act(async () => { vi.advanceTimersByTime(15_000); });
    expect(api.status.mock.calls.length).toBeGreaterThan(localReads);
    expect(api.refreshAccount).toHaveBeenCalledTimes(1);
  });

  it("keeps local state usable when account recovery fails", async () => {
    const restoring = deferred<string | null>();
    api.refreshAccount.mockReturnValue(restoring.promise);
    render(<StatusProvider><StatusView /></StatusProvider>);
    await flush();
    await act(async () => { restoring.reject(new Error("offline")); });
    expect(screen.getByTestId("collector").textContent).toBe("running");
    expect(screen.getByTestId("error").textContent).toBe("ok");
    await act(async () => { vi.advanceTimersByTime(5_000); });
    expect(api.refreshAccount).toHaveBeenCalledTimes(1);
  });

  it.each(["Sign in", "Sign out"])("does not replace a concurrent %s with startup account data", async (action) => {
    const restoring = deferred<string | null>();
    api.refreshAccount.mockReturnValue(restoring.promise);
    render(<StatusProvider><StatusView /></StatusProvider>);
    await flush();
    fireEvent.click(screen.getByText(action));
    const localReads = api.status.mock.calls.length;
    api.status.mockResolvedValue(localStatus("old@example.test"));
    await act(async () => { restoring.resolve("old@example.test"); });
    expect(api.status).toHaveBeenCalledTimes(localReads);
    expect(screen.getByTestId("account").textContent).toBe(action === "Sign in" ? "new@example.test" : "signed out");
  });

  it("ignores account recovery after the provider has unmounted", async () => {
    const restoring = deferred<string | null>();
    api.refreshAccount.mockReturnValue(restoring.promise);
    const view = render(<StatusProvider><StatusView /></StatusProvider>);
    await flush();
    const localReads = api.status.mock.calls.length;
    view.unmount();
    await act(async () => { restoring.resolve("saved@example.test"); });
    expect(api.status).toHaveBeenCalledTimes(localReads);
  });
});

describe("foreground throttled account renewal", () => {
  it("never renews while idle or on background status-changed events", async () => {
    api.tauri = true;
    api.status.mockResolvedValue(serverStatus("saved@example.test"));
    api.refreshAccount.mockResolvedValue("saved@example.test");
    render(<StatusProvider><StatusView /></StatusProvider>);
    await flush();
    expect(api.refreshAccount).toHaveBeenCalledTimes(1);

    await act(async () => { vi.advanceTimersByTime(ACCOUNT_REFRESH_INTERVAL_MS * 4); });
    await act(async () => { api.native.get("status-changed")?.(); });
    await flush();
    expect(api.refreshAccount).toHaveBeenCalledTimes(1);

    // Events while hidden must not extend the session either.
    visible = false;
    await act(async () => {
      document.dispatchEvent(new Event("visibilitychange"));
      window.dispatchEvent(new Event("focus"));
      window.dispatchEvent(new Event("pointerdown"));
      api.native.get("dashboard-opened")?.();
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter" }));
    });
    expect(api.refreshAccount).toHaveBeenCalledTimes(1);
  });

  it("defers startup and passive resume events until the dashboard has focus", async () => {
    api.tauri = true;
    api.status.mockResolvedValue(serverStatus());
    api.refreshAccount.mockResolvedValue("saved@example.test");
    const focused = vi.mocked(document.hasFocus).mockReturnValue(false);
    render(<StatusProvider><StatusView /></StatusProvider>);
    await flush();
    expect(api.refreshAccount).not.toHaveBeenCalled();

    focused.mockReturnValue(true);
    await act(async () => { window.dispatchEvent(new Event("focus")); });
    expect(api.refreshAccount).toHaveBeenCalledTimes(1);
    focused.mockReturnValue(false);
    await act(async () => {
      vi.advanceTimersByTime(ACCOUNT_REFRESH_INTERVAL_MS);
      document.dispatchEvent(new Event("visibilitychange"));
      window.dispatchEvent(new PageTransitionEvent("pageshow", { persisted: true }));
      api.native.get("dashboard-opened")?.();
    });
    expect(api.refreshAccount).toHaveBeenCalledTimes(1);

    focused.mockReturnValue(true);
    await act(async () => { window.dispatchEvent(new Event("focus")); });
    expect(api.refreshAccount).toHaveBeenCalledTimes(2);
  });

  it.each(["focus", "visibility", "pageshow", "pointerdown", "keydown", "click", "dashboard-opened"] as const)(
    "throttles %s within the interval and revalidates once after it elapses",
    async (trigger) => {
      api.tauri = true;
      api.status.mockResolvedValue(serverStatus("saved@example.test"));
      api.refreshAccount.mockResolvedValue("saved@example.test");
      render(<StatusProvider><StatusView /></StatusProvider>);
      await flush();
      expect(api.refreshAccount).toHaveBeenCalledTimes(1);

      const fire = async () => {
        await act(async () => {
          if (trigger === "focus") window.dispatchEvent(new Event("focus"));
          if (trigger === "visibility") document.dispatchEvent(new Event("visibilitychange"));
          if (trigger === "pageshow") window.dispatchEvent(new PageTransitionEvent("pageshow", { persisted: true }));
          if (trigger === "pointerdown") window.dispatchEvent(new Event("pointerdown"));
          if (trigger === "keydown") window.dispatchEvent(new KeyboardEvent("keydown", { key: "a" }));
          if (trigger === "click") window.dispatchEvent(new MouseEvent("click"));
          if (trigger === "dashboard-opened") api.native.get("dashboard-opened")?.();
        });
      };

      await act(async () => { vi.advanceTimersByTime(ACCOUNT_REFRESH_INTERVAL_MS - 1_000); });
      await fire();
      expect(api.refreshAccount).toHaveBeenCalledTimes(1);

      await act(async () => { vi.advanceTimersByTime(1_000); });
      await fire();
      await flush();
      expect(api.refreshAccount).toHaveBeenCalledTimes(2);
    },
  );

  it("coalesces simultaneous foreground events and never fires concurrent refreshAccount calls", async () => {
    api.tauri = true;
    api.status.mockResolvedValue(serverStatus("saved@example.test"));
    const second = deferred<string | null>();
    api.refreshAccount
      .mockResolvedValueOnce("saved@example.test")
      .mockReturnValueOnce(second.promise);
    render(<StatusProvider><StatusView /></StatusProvider>);
    await flush();
    expect(api.refreshAccount).toHaveBeenCalledTimes(1);

    await act(async () => { vi.advanceTimersByTime(ACCOUNT_REFRESH_INTERVAL_MS); });
    await act(async () => {
      document.dispatchEvent(new Event("visibilitychange"));
      window.dispatchEvent(new Event("focus"));
      api.native.get("dashboard-opened")?.();
      window.dispatchEvent(new Event("pointerdown"));
      window.dispatchEvent(new MouseEvent("click"));
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "Tab" }));
    });
    expect(api.refreshAccount).toHaveBeenCalledTimes(2);

    // Even after another full interval while still in flight, do not pile up calls.
    await act(async () => { vi.advanceTimersByTime(ACCOUNT_REFRESH_INTERVAL_MS); });
    await act(async () => { window.dispatchEvent(new Event("focus")); });
    expect(api.refreshAccount).toHaveBeenCalledTimes(2);

    // Resolving after expiry updates status to local + accountExpired.
    api.status.mockResolvedValue(localStatus(null, { accountExpired: true }));
    await act(async () => { second.resolve(null); });
    await flush();
    expect(screen.getByTestId("account").textContent).toBe("signed out");
    expect(screen.getByTestId("mode").textContent).toBe("local");
    expect(screen.getByTestId("expired").textContent).toBe("expired");

    // Once expired and switched to local, further clicks do not keep calling refreshAccount.
    await act(async () => { vi.advanceTimersByTime(ACCOUNT_REFRESH_INTERVAL_MS * 2); });
    await act(async () => { window.dispatchEvent(new Event("focus")); });
    expect(api.refreshAccount).toHaveBeenCalledTimes(2);
  });

  it("keeps signed-in state intact when foreground revalidation fails offline", async () => {
    api.status.mockResolvedValue(serverStatus("saved@example.test"));
    api.refreshAccount
      .mockResolvedValueOnce("saved@example.test")
      .mockRejectedValueOnce(new Error("offline"));
    render(<StatusProvider><StatusView /></StatusProvider>);
    await flush();
    expect(screen.getByTestId("account").textContent).toBe("saved@example.test");

    await act(async () => { vi.advanceTimersByTime(ACCOUNT_REFRESH_INTERVAL_MS); });
    await act(async () => { window.dispatchEvent(new Event("focus")); });
    await flush();
    expect(api.refreshAccount).toHaveBeenCalledTimes(2);
    expect(screen.getByTestId("account").textContent).toBe("saved@example.test");
    expect(screen.getByTestId("expired").textContent).toBe("active");
    expect(screen.getByTestId("error").textContent).toBe("ok");

    // Respects throttle cooldown even after an offline failure.
    await act(async () => { vi.advanceTimersByTime(60_000); });
    await act(async () => { window.dispatchEvent(new Event("focus")); });
    expect(api.refreshAccount).toHaveBeenCalledTimes(2);
  });

  it.each(["Sign in", "Sign out"])("does not let a stale foreground revalidation overwrite a concurrent %s", async (action) => {
    api.status.mockResolvedValue(serverStatus("saved@example.test"));
    const rechecking = deferred<string | null>();
    api.refreshAccount
      .mockResolvedValueOnce("saved@example.test")
      .mockReturnValueOnce(rechecking.promise);
    render(<StatusProvider><StatusView /></StatusProvider>);
    await flush();

    await act(async () => { vi.advanceTimersByTime(ACCOUNT_REFRESH_INTERVAL_MS); });
    await act(async () => { window.dispatchEvent(new Event("focus")); });
    expect(api.refreshAccount).toHaveBeenCalledTimes(2);

    fireEvent.click(screen.getByText(action));
    const readsAfterAction = api.status.mock.calls.length;
    api.status.mockResolvedValue(localStatus(null, { accountExpired: true }));
    await act(async () => { rechecking.resolve(null); });
    await flush();

    expect(api.status).toHaveBeenCalledTimes(readsAfterAction);
    expect(screen.getByTestId("account").textContent).toBe(action === "Sign in" ? "new@example.test" : "signed out");
    expect(screen.getByTestId("expired").textContent).toBe("active");
  });

  it("skips foreground revalidation for signed-out local mode and handles a backwards clock jump", async () => {
    api.status.mockResolvedValue(localStatus());
    api.refreshAccount.mockResolvedValue(null);
    render(<StatusProvider><StatusView /></StatusProvider>);
    await flush();
    expect(api.refreshAccount).toHaveBeenCalledTimes(1);

    await act(async () => { vi.advanceTimersByTime(ACCOUNT_REFRESH_INTERVAL_MS * 2); });
    await act(async () => { window.dispatchEvent(new Event("focus")); });
    expect(api.refreshAccount).toHaveBeenCalledTimes(1);

    // Signing in starts a fresh throttle window, and a backwards clock jump revalidates on focus.
    fireEvent.click(screen.getByText("Sign in"));
    await act(async () => { window.dispatchEvent(new Event("focus")); });
    expect(api.refreshAccount).toHaveBeenCalledTimes(1);

    vi.setSystemTime(new Date("2026-12-17T07:00:00Z"));
    await act(async () => { window.dispatchEvent(new Event("focus")); });
    await flush();
    expect(api.refreshAccount).toHaveBeenCalledTimes(2);
  });
});
