import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useLocale } from "../i18n/react";
import { spaceName } from "./labels";
import { app, isTauri } from "./api";
import type { AppStatus } from "./types";

/** Foreground revalidation throttle for rolling 30-day session renewal. */
export const ACCOUNT_REFRESH_INTERVAL_MS = 30 * 60_000;

interface StatusContext {
  status: AppStatus | null;
  error: unknown;
  refresh: () => Promise<void>;
  set: (status: AppStatus) => void;
}

const Context = createContext<StatusContext | null>(null);

function sameAccountConnection(a: AppStatus | null, b: AppStatus): boolean {
  return (
    a?.accountEmail === b.accountEmail &&
    a?.accountDisplayName === b.accountDisplayName &&
    a?.mode === b.mode &&
    a?.deviceId === b.deviceId &&
    a?.server === b.server
  );
}

/**
 * Poll local state; restore the saved account once at startup and revalidate
 * on throttled foreground activity so active dashboard use renews the session
 * without background timers extending idle sessions.
 */
export function StatusProvider({ children }: { children: ReactNode }) {
  const [status, setStatus] = useState<AppStatus | null>(null);
  const [error, setError] = useState<unknown>(null);
  const statusRef = useRef<AppStatus | null>(null);
  const mountedRef = useRef(false);
  const revision = useRef(0);
  const accountRevision = useRef(0);
  const startupStarted = useRef(false);
  const startupRestoreFailed = useRef(false);
  const accountInFlight = useRef<Promise<string | null> | null>(null);
  const lastAccountCheckAt = useRef(0);

  const publish = useCallback((next: AppStatus, fromAction: boolean) => {
    const previous = statusRef.current;
    const changed = !sameAccountConnection(previous, next);
    const unverified = next.mode === "server" && !next.accountEmail && !next.accountDisplayName;
    // A keychain retry can surface first via status-changed or the sync
    // result. The second copy of the same connection must not cancel its check.
    if ((previous && changed) || (fromAction && !unverified)) {
      accountRevision.current += 1;
      startupRestoreFailed.current = false;
      accountInFlight.current = null;
      if (changed) {
        if (unverified) startupStarted.current = false;
        else lastAccountCheckAt.current = Date.now();
      }
    }
    statusRef.current = next;
    setStatus((prior) => (prior && JSON.stringify(prior) === JSON.stringify(next) ? prior : next));
    setError(null);
  }, []);

  const set = useCallback((next: AppStatus) => {
    revision.current += 1;
    publish(next, true);
  }, [publish]);

  const refresh = useCallback(async () => {
    const current = ++revision.current;
    try {
      const next = await app.status();
      if (revision.current !== current || !mountedRef.current) return;
      publish(next, false);
    } catch (next) {
      if (revision.current === current && mountedRef.current) setError(next);
    }
  }, [publish]);

  const onForegroundActivity = useCallback(() => {
    // Even the initial check must wait for a visible, focused dashboard.
    if (document.visibilityState !== "visible" || !document.hasFocus()) return;
    if (!mountedRef.current || accountInFlight.current) return;
    const initial = !startupStarted.current;
    startupStarted.current = true;
    if (!initial) {
      const current = statusRef.current;
      const signedIn = Boolean(current?.accountEmail || current?.accountDisplayName);
      const mayHaveSession = signedIn || current?.mode === "server" || startupRestoreFailed.current;
      if (!mayHaveSession) return;
      const elapsed = Date.now() - lastAccountCheckAt.current;
      if (elapsed >= 0 && elapsed < ACCOUNT_REFRESH_INTERVAL_MS) return;
    }
    const checkRevision = accountRevision.current;
    lastAccountCheckAt.current = Date.now();
    const request = app.refreshAccount();
    accountInFlight.current = request;
    void request.then(
      () => {
        if (accountInFlight.current === request) accountInFlight.current = null;
        if (accountRevision.current === checkRevision) {
          startupRestoreFailed.current = false;
          lastAccountCheckAt.current = Date.now();
          if (mountedRef.current) void refresh();
        }
      },
      () => {
        if (accountInFlight.current === request) accountInFlight.current = null;
        if (accountRevision.current === checkRevision) {
          if (initial) startupRestoreFailed.current = true;
          lastAccountCheckAt.current = Date.now();
        }
        // Offline account recovery or revalidation must not turn local collection into an error.
      },
    );
  }, [refresh]);

  useEffect(() => {
    if (status?.mode === "server" && !startupStarted.current) onForegroundActivity();
  }, [status, onForegroundActivity]);

  useEffect(() => {
    let active = true;
    mountedRef.current = true;
    void refresh();
    const id = setInterval(() => {
      if (document.visibilityState === "visible") void refresh();
    }, 5000);
    onForegroundActivity();
    const onPageShow = (event: PageTransitionEvent) => {
      if (event.persisted) onForegroundActivity();
    };
    window.addEventListener("focus", onForegroundActivity);
    window.addEventListener("pageshow", onPageShow);
    document.addEventListener("visibilitychange", onForegroundActivity);
    window.addEventListener("pointerdown", onForegroundActivity, { capture: true, passive: true });
    window.addEventListener("keydown", onForegroundActivity, { capture: true, passive: true });
    window.addEventListener("click", onForegroundActivity, { capture: true, passive: true });
    const stops: (() => void)[] = [];
    if (isTauri()) {
      void import("@tauri-apps/api/event")
        .then(({ listen }) => {
          const attach = (event: string, handler: () => void) =>
            listen(event, handler)
              .then((stop) => {
                if (!active) stop();
                else stops.push(stop);
              })
              .catch(() => undefined);
          void attach("status-changed", () => void refresh());
          // Reopening an already-focused WebView from the tray or Dock may not fire DOM focus.
          void attach("dashboard-opened", onForegroundActivity);
        })
        .catch(() => undefined);
    }
    return () => {
      active = false;
      mountedRef.current = false;
      clearInterval(id);
      window.removeEventListener("focus", onForegroundActivity);
      window.removeEventListener("pageshow", onPageShow);
      document.removeEventListener("visibilitychange", onForegroundActivity);
      window.removeEventListener("pointerdown", onForegroundActivity, { capture: true });
      window.removeEventListener("keydown", onForegroundActivity, { capture: true });
      window.removeEventListener("click", onForegroundActivity, { capture: true });
      stops.forEach((stop) => stop());
    };
  }, [refresh, onForegroundActivity]);
  const locale = useLocale();
  const value = useMemo(() => ({
    status: status ? { ...status, accountSpace: spaceName(status.accountSpace) } : null, error, refresh, set,
  }), [status, error, refresh, set, locale]);
  return <Context.Provider value={value}>{children}</Context.Provider>;
}

export function useStatus(): StatusContext {
  const context = useContext(Context);
  if (!context) throw new Error("StatusProvider missing");
  return context;
}
