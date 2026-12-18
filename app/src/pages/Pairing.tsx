import { useNotice } from "../i18n/react";
import { pairingText } from "../i18n/zh-CN/pairing";
import { Check, ChevronDown, Copy, Mail, ShieldCheck } from "lucide-react";
import { createContext, useContext, useEffect, useMemo, useRef, useState, type FormEvent, type ReactNode } from "react";
import { Button, Dialog, Field, Segmented, cn, inputClass } from "@/components/ui";
import { app, errorMessage } from "@/lib/api";
import { AppMark } from "@/components/AppMark";
import { copyText } from "@/lib/clipboard";
import { formFactorLabel, platformLabel } from "@/lib/labels";
import { useStatus } from "@/lib/status";
import { ApiError } from "@/lib/types";

type FormFactor = "laptop" | "desktop";
type Where = "cloud" | "own";
type Method = "github" | "google" | "email" | "pair";

function GitHubIcon({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 24 24" aria-hidden className={className} fill="currentColor">
      <path d="M12 .5a12 12 0 0 0-3.79 23.39c.6.11.82-.26.82-.58v-2.23c-3.34.73-4.04-1.61-4.04-1.61-.55-1.39-1.34-1.76-1.34-1.76-1.09-.74.08-.73.08-.73 1.2.09 1.84 1.24 1.84 1.24 1.07 1.84 2.81 1.31 3.5 1 .11-.78.42-1.31.76-1.61-2.66-.3-5.47-1.33-5.47-5.93 0-1.31.47-2.38 1.24-3.22-.12-.3-.54-1.52.12-3.18 0 0 1.01-.32 3.3 1.23a11.5 11.5 0 0 1 6.01 0c2.29-1.55 3.3-1.23 3.3-1.23.66 1.66.24 2.88.12 3.18.77.84 1.24 1.91 1.24 3.22 0 4.61-2.81 5.63-5.49 5.92.43.37.81 1.1.81 2.22v3.29c0 .32.21.7.82.58A12 12 0 0 0 12 .5Z" />
    </svg>
  );
}

function GoogleIcon({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 24 24" aria-hidden className={className}>
      <path fill="#4285F4" d="M23.52 12.27c0-.85-.08-1.67-.22-2.45H12v4.64h6.46a5.52 5.52 0 0 1-2.4 3.62v3h3.88c2.27-2.09 3.58-5.17 3.58-8.81Z" />
      <path fill="#34A853" d="M12 24c3.24 0 5.96-1.07 7.94-2.91l-3.88-3c-1.08.72-2.45 1.15-4.06 1.15-3.13 0-5.78-2.11-6.73-4.96H1.29v3.1A12 12 0 0 0 12 24Z" />
      <path fill="#FBBC05" d="M5.27 14.28A7.2 7.2 0 0 1 4.89 12c0-.79.14-1.56.38-2.28v-3.1H1.29a12 12 0 0 0 0 10.76l3.98-3.1Z" />
      <path fill="#EA4335" d="M12 4.76c1.76 0 3.34.61 4.58 1.8l3.44-3.44C17.95 1.19 15.24 0 12 0A12 12 0 0 0 1.29 6.62l3.98 3.1C6.22 6.87 8.87 4.76 12 4.76Z" />
    </svg>
  );
}

function loginError(error: unknown): string {
  if (error instanceof ApiError) {
    if (error.kind === "bad_code" || error.kind === "unauthorized") {
      return pairingText().badCode;
    }
    if (error.kind === "bad_email") return pairingText().badEmail;
    if (error.kind === "rate_limited") return pairingText().rateLimited;
    if (error.kind === "unavailable") return pairingText().mailUnavailable;
  }
  return errorMessage(error);
}

function pairError(error: unknown): string {
  if (error instanceof ApiError && (error.kind === "bad_code" || error.kind === "unauthorized")) {
    return pairingText().invalidPair;
  }
  return errorMessage(error);
}

function githubFailureMessage(code: string | null): string {
  switch (code) {
    case "missing_verified_email":
      return pairingText().githubUnverified;
    case "github_email_permission":
      return pairingText().githubScope;
    case "client_not_configured":
      return pairingText().githubConfig;
    case "network":
      return pairingText().githubNetwork;
    case "github_profile":
    case "github_response":
      return pairingText().githubProfile;
    case "oauth_failed":
      return pairingText().githubGrant;
    default:
      return pairingText().githubFailure;
  }
}

/** Shown only if automatic local setup failed; normal launches go straight to the dashboard. */
export function Pairing() {
  const { status, set } = useStatus();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useNotice(null);
  const retry = async () => {
    setBusy(true);
    setError(null);
    try {
      set(await app.useLocal({ formFactor: status?.formFactor ?? "laptop", name: "", autostart: true }));
    } catch {
      setError(() => pairingText().localDb);
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="flex h-full items-center justify-center p-6">
      <div className="card max-w-md space-y-4 p-6">
        <h1 className="display text-xl text-ink">{pairingText().prepareLocal}</h1>
        <p className="text-sm leading-6 text-ink-2">{pairingText().prepareLocalHint}</p>
        {error && <p role="alert" className="text-sm text-bad">{error}</p>}
        <Button variant="primary" disabled={busy} onClick={() => void retry()}>{busy ? pairingText().preparing : pairingText().restartLocal}</Button>
      </div>
    </div>
  );
}

type ConnectRequest = { onClose?: () => void };
const ConnectContext = createContext<((request: ConnectRequest) => void) | null>(null);

export function useConnectServer(onClose?: () => void) {
  const open = useContext(ConnectContext);
  if (!open) throw new Error("ConnectServerProvider missing");
  return () => open({ onClose });
}

/** Keep the login form and its polling outside the source-keyed dashboard.
 * Closing still unmounts the form and discards any emailed code. */
export function ConnectServerProvider({ children }: { children: ReactNode }) {
  const [request, setRequest] = useState<ConnectRequest | null>(null);
  const [busy, setBusy] = useState(false);
  const close = () => {
    setRequest(null);
    request?.onClose?.();
  };
  return (
    <ConnectContext.Provider value={setRequest}>
      {children}
      <Dialog open={request !== null} onOpenChange={(next) => !next && !busy && close()} title={pairingText().signIn} brand={<><AppMark className="h-8 w-8" /><span className="display text-xl text-ink">TokenLens</span></>}>
        {request && <ConnectForm onClose={close} onBusy={setBusy} />}
      </Dialog>
    </ConnectContext.Provider>
  );
}

function ConnectForm({ onClose, onBusy }: { onClose: () => void; onBusy: (busy: boolean) => void }) {
  const { status, set } = useStatus();
  const platform = status?.platform ?? "macos";
  const cloud = status?.cloudServer ?? "https://tokenlens.online";
  const [where, setWhere] = useState<Where>("cloud");
  const [method, setMethod] = useState<Method>("github");
  const [gh, setGh] = useState<{
    userCode: string;
    verificationUri: string;
    intervalSeconds: number;
    expiresInSeconds: number;
  } | null>(null);
  const [ghState, setGhState] = useState<"idle" | "pending" | "expired" | "denied" | "failed">("idle");
  const [ghFailure, setGhFailure] = useState<string | null>(null);
  const [gg, setGg] = useState<{ authUrl: string } | null>(null);
  const [ggState, setGgState] = useState<"idle" | "pending" | "expired" | "denied" | "failed">("idle");
  const [ggOpening, setGgOpening] = useState(false);
  const [ggOpenError, setGgOpenError] = useNotice(null);
  const [copyState, setCopyState] = useState<"idle" | "busy" | "copied" | "failed">("idle");
  const copyTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const githubGeneration = useRef(0);
  const googleGeneration = useRef(0);
  const googleStartOwner = useRef<number | null>(null);
  const invalidateGoogle = () => {
    const generation = ++googleGeneration.current;
    if (copyTimer.current) clearTimeout(copyTimer.current);
    setGgOpening(false);
    setGgOpenError(null);
    setCopyState("idle");
    return generation;
  };
  // Official Cloud uses account sign-in (GitHub, Google, Email); a self-hosted
  // server connects directly with an operator-issued pairing code.
  useEffect(() => {
    if (where === "own") {
      githubGeneration.current += 1;
      invalidateGoogle();
      setMethod("pair");
      setGh(null);
      setGhState("idle");
      setGhFailure(null);
      setGg(null);
      setGgState("idle");
      setCopyState("idle");
      setChooser(true);
    }
  }, [where]);
  useEffect(() => () => {
    githubGeneration.current += 1;
    googleGeneration.current += 1;
    googleStartOwner.current = null;
    if (copyTimer.current) clearTimeout(copyTimer.current);
  }, []);
  const [ownServer, setOwnServer] = useState("");
  const [email, setEmail] = useState("");
  const [code, setCode] = useState("");
  const [pairCode, setPairCode] = useState("");
  const [formFactor, setFormFactor] = useState<FormFactor>(status?.formFactor ?? "laptop");
  const [name, setName] = useState<string | null>(null);
  const [deviceOpen, setDeviceOpen] = useState(false);
  const [chooser, setChooser] = useState(true);
  const [busy, setBusy] = useState(false);
  const [sending, setSending] = useState(false);
  const [sentAt, setSentAt] = useState<number | null>(null);
  const [now, setNow] = useState(Date.now());
  const [error, setError] = useNotice(null);

  const server = where === "cloud" ? cloud : ownServer.trim();
  const defaultName = `${platformLabel(platform)} ${formFactorLabel(formFactor)}`;
  const displayName = (name ?? defaultName).trim();
  const latestPoll = useRef({
    server,
    formFactor,
    displayName,
    autostart: status?.autostart === true,
  });
  latestPoll.current = {
    server,
    formFactor,
    displayName,
    autostart: status?.autostart === true,
  };
  const emailOk = /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim());
  const codeOk = code.replace(/[^0-9]/g, "").length === 6;
  const pairCodeOk = pairCode.replace(/[^A-Z0-9]/gi, "").length >= 8;
  const serverOk = /^https?:\/\/[^\s/]+/i.test(server);
  const nameOk = displayName.length > 0 && [...displayName].length <= 64;
  const ready = method === "pair"
    ? serverOk && pairCodeOk && nameOk
    : emailOk && codeOk && serverOk && nameOk;

  useEffect(() => {
    if (sentAt === null) return;
    if (Date.now() - sentAt >= 60_000) return;
    const id = setInterval(() => {
      const current = Date.now();
      setNow(current);
      if (current - sentAt >= 60_000) clearInterval(id);
    }, 1000);
    return () => clearInterval(id);
  }, [sentAt]);
  const waitLeft = sentAt === null ? 0 : Math.max(0, 60_000 - (now - sentAt));

  const sendCode = async () => {
    if (!emailOk || !serverOk || sending) return;
    setSending(true);
    setError(null);
    try {
      await app.requestLoginCode(server, email.trim());
      const ts = Date.now();
      setNow(ts);
      setSentAt(ts);
    } catch (next) {
      setError(() => loginError(next));
    } finally {
      setSending(false);
    }
  };

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (!ready || busy) return;
    setBusy(true);
    onBusy(true);
    setError(null);
    try {
      if (method === "pair") {
        const next = await app.pair({
          server,
          code: pairCode.trim(),
          formFactor,
          name: displayName,
          autostart: status?.autostart === true,
        });
        setPairCode("");
        set(next);
        onClose();
        return;
      }
      const next = await app.loginAccount({
        server,
        email: email.trim(),
        code: code.trim(),
        formFactor,
        name: displayName,
        autostart: status?.autostart === true,
      });
      setCode("");
      setEmail("");
      set(next);
      onClose();
    } catch (next) {
      setError(() => method === "pair" ? pairError(next) : loginError(next));
    } finally {
      setBusy(false);
      onBusy(false);
    }
  };

  const startGitHub = async () => {
    if (!serverOk || busy || where !== "cloud") return;
    const generation = ++githubGeneration.current;
    setBusy(true);
    onBusy(true);
    setError(null);
    setGhState("idle");
    setGhFailure(null);
    try {
      const next = await app.startGitHubLogin(server);
      if (generation !== githubGeneration.current) return;
      setGh({
        ...next,
        // Older servers did not return the RFC 8628 timing fields. Keep their
        // existing behavior while honoring the interval on current servers.
        intervalSeconds: Math.max(1, next.intervalSeconds ?? 5),
        expiresInSeconds: Math.max(1, next.expiresInSeconds ?? 900),
      });
      setGhState("pending");
      setCopyState("idle");
      await app.openGitHubDevicePage(next.verificationUri).catch(() => undefined);
    } catch (next) {
      if (generation === githubGeneration.current) setError(() => loginError(next));
    } finally {
      setBusy(false);
      onBusy(false);
    }
  };

  useEffect(() => {
    if (!gh) return;
    const generation = githubGeneration.current;
    let alive = true;
    let timer: ReturnType<typeof setTimeout> | null = null;
    let delayMs = gh.intervalSeconds * 1000;
    const deadline = Date.now() + gh.expiresInSeconds * 1000;
    const schedule = () => {
      if (!alive || generation !== githubGeneration.current) return;
      const wait = Math.min(delayMs, Math.max(0, deadline - Date.now()));
      timer = setTimeout(() => void tick(), wait);
    };
    const tick = async () => {
      if (Date.now() >= deadline) {
        if (alive && generation === githubGeneration.current) {
          setGhState("expired");
          setGh(null);
          setCopyState("idle");
        }
        return;
      }
      try {
        const poll = latestPoll.current;
        const next = await app.pollGitHubLogin({
          server: poll.server,
          formFactor: poll.formFactor,
          name: poll.displayName,
          autostart: poll.autostart,
        });
        if (!alive || generation !== githubGeneration.current) return;
        if (next.status === "ok") {
          if (next.app) {
            set(next.app);
            onClose();
          } else {
            setError(() => pairingText().githubNoResult);
            setGhState("failed");
            setGh(null);
            setCopyState("idle");
          }
          return;
        }
        if (next.status === "expired" || next.status === "denied" || next.status === "failed") {
          setGhState(next.status);
          setGhFailure(next.failureCode ?? null);
          setGh(null);
          setCopyState("idle");
          return;
        }
        if (next.status === "slow_down") {
          // RFC 8628 requires increasing the interval after slow_down. GitHub
          // currently returns the new interval, but keep the increment too for
          // providers that only return the error name.
          delayMs = Math.max(
            delayMs + 5_000,
            Math.max(1, next.retryAfterSeconds ?? 0) * 1_000,
          );
        }
        schedule();
      } catch (next) {
        if (alive && generation === githubGeneration.current) {
          setError(() => loginError(next));
          setGhState("failed");
          setGh(null);
          setCopyState("idle");
        }
      }
    };
    // GitHub's device flow forbids an immediate first poll. The old code did
    // that and then ignored slow_down, which left the dialog waiting forever.
    schedule();
    return () => {
      alive = false;
      if (timer) clearTimeout(timer);
    };
    // The flow restarts only when a new device code arrives.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [gh]);

  const openGoogle = async (authUrl: string, generation = googleGeneration.current) => {
    if (generation !== googleGeneration.current) return;
    setGgOpening(true);
    setGgOpenError(null);
    try {
      await app.openGoogleAuthPage(authUrl);
    } catch {
      if (generation === googleGeneration.current) setGgOpenError(() => pairingText().browserFailed);
    } finally {
      if (generation === googleGeneration.current) setGgOpening(false);
    }
  };

  const copyGoogleLink = async (authUrl: string) => {
    const generation = googleGeneration.current;
    if (copyTimer.current) clearTimeout(copyTimer.current);
    setCopyState("busy");
    try {
      await copyText(authUrl);
      if (generation !== googleGeneration.current) return;
      setCopyState("copied");
      copyTimer.current = setTimeout(() => {
        if (generation === googleGeneration.current) setCopyState("idle");
      }, 2000);
    } catch {
      if (generation === googleGeneration.current) setCopyState("failed");
    }
  };

  const startGoogle = async () => {
    if (!serverOk || busy || where !== "cloud") return;
    const generation = invalidateGoogle();
    googleStartOwner.current = generation;
    setBusy(true);
    setError(null);
    setGgState("idle");
    setGgOpenError(null);
    setCopyState("idle");
    try {
      let next: { authUrl: string };
      try {
        next = await app.startGoogleLogin(server);
      } finally {
        if (googleStartOwner.current === generation) {
          googleStartOwner.current = null;
          setBusy(false);
        }
      }
      if (generation !== googleGeneration.current) return;
      setGg(next);
      setGgState("pending");
      await openGoogle(next.authUrl, generation);
    } catch (next) {
      if (generation === googleGeneration.current) setError(() => loginError(next));
    }
  };

  useEffect(() => {
    if (!gg) return;
    const generation = googleGeneration.current;
    let alive = true;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const schedule = () => {
      if (!alive || generation !== googleGeneration.current) return;
      timer = setTimeout(() => void tick(), 5000);
    };
    const tick = async () => {
      try {
        const poll = latestPoll.current;
        const next = await app.pollGoogleLogin({
          server: poll.server,
          formFactor: poll.formFactor,
          name: poll.displayName,
          autostart: poll.autostart,
        });
        if (!alive || generation !== googleGeneration.current) return;
        if (next.status === "ok") {
          if (next.app) {
            set(next.app);
            onClose();
          } else {
            invalidateGoogle();
            setBusy(false);
            setError(() => pairingText().googleNoResult);
            setGgState("failed");
            setGg(null);
          }
          return;
        }
        if (next.status === "expired" || next.status === "denied" || next.status === "failed") {
          invalidateGoogle();
          setBusy(false);
          setGgState(next.status);
          setGg(null);
          return;
        }
        schedule();
      } catch (next) {
        if (alive && generation === googleGeneration.current) {
          invalidateGoogle();
          setBusy(false);
          setError(() => loginError(next));
          setGgState("failed");
          setGg(null);
        }
      }
    };
    void tick();
    return () => {
      alive = false;
      if (timer) clearTimeout(timer);
    };
    // The flow restarts only when a new consent page arrives.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [gg]);

  const remaining = useMemo(() => Math.ceil(waitLeft / 1000), [waitLeft]);

  if (chooser && !gh && !gg && where === "cloud") {
    return (
      <div className="space-y-3">
        <Button type="button" className="h-11 w-full justify-center gap-2.5 text-sm" onClick={() => { setChooser(false); setMethod("github"); }}>
          <GitHubIcon className="h-5 w-5" />{pairingText().github}</Button>
        <Button type="button" className="h-11 w-full justify-center gap-2.5 text-sm" onClick={() => { setChooser(false); setMethod("google"); }}>
          <GoogleIcon className="h-5 w-5" />{pairingText().google}</Button>
        <div className="flex items-center gap-3 py-2 text-xs text-ink-3" aria-hidden>
          <span className="h-px flex-1 bg-line" />{pairingText().or}<span className="h-px flex-1 bg-line" />
        </div>
        <Button type="button" className="h-11 w-full justify-center gap-2.5 text-sm" onClick={() => { setChooser(false); setMethod("email"); }}>
          <Mail className="h-5 w-5" />{pairingText().email}</Button>
        <p className="pt-3 text-center text-xs leading-5 text-ink-3">{pairingText().cloudHint}</p>
        {(ghState !== "idle" || ggState !== "idle") && !error && (
          <p role="alert" className="text-center text-[13px] leading-5 text-bad">
            {ghState === "expired" || ggState === "expired" ? pairingText().timeout
              : ghState === "denied" || ggState === "denied" ? pairingText().cancelled
              : ghState !== "idle" ? githubFailureMessage(ghFailure)
              : pairingText().googleFailure}
          </p>
        )}
        {error && <p role="alert" className="text-center text-[13px] leading-5 text-bad">{error}</p>}
        <button type="button" className="mx-auto block pt-1 text-xs text-ink-3 underline decoration-line underline-offset-4 hover:text-ink" onClick={() => { setWhere("own"); setChooser(false); setMethod("pair"); setError(null); }}>{pairingText().selfHosted}</button>
      </div>
    );
  }
  return (
    <form className="max-h-[75vh] space-y-5 overflow-y-auto" onSubmit={submit}>
      {method === "github" && !gh ? (
        <div className="space-y-4">
          <p className="text-[13px] leading-6 text-ink-2">{pairingText().githubIntro}</p>
          {ghState === "expired" && <p role="alert" className="text-[13px] leading-5 text-bad">{pairingText().timeout}</p>}
          {ghState === "denied" && <p role="alert" className="text-[13px] leading-5 text-bad">{pairingText().cancelled}</p>}
          {ghState === "failed" && !error && <p role="alert" className="text-[13px] leading-5 text-bad">{githubFailureMessage(ghFailure)}</p>}
          {error && <p role="alert" className="text-[13px] leading-5 text-bad">{error}</p>}
          <Button type="button" variant="primary" className="h-11 w-full justify-center gap-2.5" disabled={!serverOk || busy} onClick={() => void startGitHub()}>
            <GitHubIcon className="h-5 w-5" /> {busy ? pairingText().opening : pairingText().openGithub}
          </Button>
          <button type="button" className="text-xs text-ink-3 hover:text-ink" onClick={() => { githubGeneration.current += 1; setError(null); setChooser(true); }}>{pairingText().back}</button>
        </div>
      ) : method === "github" ? (
        <div className="space-y-4">
          <p className="text-[13px] leading-6 text-ink-2">{pairingText().githubEnterCode}</p>
          {error && <p role="alert" className="text-[13px] leading-5 text-bad">{error}</p>}
          {gh && (
            <>
              <button
                type="button"
                className="flex w-full items-center justify-center gap-2 rounded-lg border border-line bg-surface-2 px-4 py-3 text-center transition hover:border-primary"
                title={pairingText().copyGithubCode}
                aria-label={copyState === "copied" ? pairingText().copiedGithubCode : pairingText().copyGithubCode}
                disabled={copyState === "busy"}
                onClick={async () => {
                  setCopyState("busy");
                  try {
                    await copyText(gh.userCode);
                    setCopyState("copied");
                    if (copyTimer.current) clearTimeout(copyTimer.current);
                    copyTimer.current = setTimeout(() => setCopyState("idle"), 2000);
                  } catch {
                    setCopyState("failed");
                  }
                }}
              >
                <span className="selectable font-mono text-2xl font-semibold tracking-[0.15em] text-ink">{gh.userCode}</span>
                {copyState === "copied" ? <Check className="h-4 w-4 shrink-0 text-good" aria-hidden /> : <Copy className="h-4 w-4 shrink-0 text-ink-3" aria-hidden />}
              </button>
              <p role="status" aria-live="polite" className={cn("min-h-5 text-center text-xs", copyState === "failed" ? "text-bad" : "text-good")}>
                {copyState === "failed" ? pairingText().copyCodeFailed : copyState === "copied" ? pairingText().pasteCode : ""}
              </p>
              <div className="flex flex-wrap justify-center gap-2">
                <Button type="button" size="sm" onClick={() => void app.openGitHubDevicePage(gh.verificationUri).catch(() => setError(() => pairingText().githubBrowserFailed))}>{pairingText().reopen}</Button>
                <Button type="button" size="sm" variant="ghost" onClick={() => { githubGeneration.current += 1; setGh(null); setGhState("idle"); setGhFailure(null); setCopyState("idle"); setError(null); }}>{pairingText().cancel}</Button>
              </div>
              <p className="text-center text-xs text-ink-3">{pairingText().waiting}</p>
            </>
          )}
        </div>
      ) : method === "google" && !gg ? (
        <div className="space-y-4">
          <p className="text-[13px] leading-6 text-ink-2">{pairingText().googleIntro}</p>
          {ggState === "expired" && <p role="alert" className="text-[13px] leading-5 text-bad">{pairingText().timeout}</p>}
          {ggState === "denied" && <p role="alert" className="text-[13px] leading-5 text-bad">{pairingText().cancelled}</p>}
          {ggState === "failed" && !error && <p role="alert" className="text-[13px] leading-5 text-bad">{pairingText().googleFailure}</p>}
          {error && <p role="alert" className="text-[13px] leading-5 text-bad">{error}</p>}
          <Button type="button" variant="primary" className="h-11 w-full justify-center gap-2.5" disabled={!serverOk || busy} onClick={() => void startGoogle()}>
            <GoogleIcon className="h-5 w-5" /> {busy ? pairingText().opening : pairingText().openGoogle}
          </Button>
          <button type="button" className="text-xs text-ink-3 hover:text-ink" onClick={() => { invalidateGoogle(); setError(null); setChooser(true); }}>{pairingText().back}</button>
        </div>
      ) : method === "google" ? (
        <div className="space-y-4">
          <p className="text-[13px] leading-6 text-ink-2">{pairingText().googleComplete}</p>
          {ggOpenError && <p role="alert" className="text-[13px] leading-5 text-bad">{ggOpenError}</p>}
          {error && <p role="alert" className="text-[13px] leading-5 text-bad">{error}</p>}
          {gg && (
            <>
              <div className="flex flex-wrap justify-center gap-2">
                <Button type="button" size="sm" disabled={ggOpening} onClick={() => void openGoogle(gg.authUrl)}>{ggOpening ? pairingText().opening : pairingText().reopen}</Button>
                <Button type="button" size="sm" disabled={copyState === "busy"} onClick={() => void copyGoogleLink(gg.authUrl)}>{pairingText().copyUrl}</Button>
                <Button type="button" size="sm" variant="ghost" onClick={() => { invalidateGoogle(); setGg(null); setGgState("idle"); setBusy(false); }}>{pairingText().cancel}</Button>
              </div>
              <p role="status" aria-live="polite" className={cn("min-h-5 text-center text-xs", copyState === "failed" ? "text-bad" : "text-good")}>
                {copyState === "failed" ? pairingText().copyFailed : copyState === "copied" ? pairingText().copiedUrl : ""}
              </p>
              <p role="status" aria-live="polite" className="text-center text-xs text-ink-3">{pairingText().waiting}</p>
            </>
          )}
        </div>
      ) : method === "pair" ? (
        <div className="space-y-4">
          <Field label={pairingText().server} hint={pairingText().serverHint}>
            <input aria-label={pairingText().server} className={inputClass} value={ownServer} onChange={(event) => setOwnServer(event.target.value)} placeholder="https://" autoComplete="off" spellCheck={false} inputMode="url" />
          </Field>
          <Field label={pairingText().pairCode} hint={pairingText().pairCodeHint}>
            <input aria-label={pairingText().pairCode} className={cn(inputClass, "font-mono tracking-[0.08em] uppercase")} value={pairCode} onChange={(event) => setPairCode(event.target.value.toUpperCase())} placeholder="XXXX-XXXX-XXXX" autoComplete="off" spellCheck={false} />
          </Field>
          {error && <p role="alert" className="text-[13px] leading-5 text-bad">{error}</p>}
          <Button type="submit" variant="primary" className="w-full" disabled={!ready || busy}>{busy ? pairingText().connecting : pairingText().connect}</Button>
          <button type="button" className="text-xs text-ink-3 hover:text-ink" onClick={() => { setWhere("cloud"); setChooser(true); setError(null); }}>{pairingText().back}</button>
        </div>
      ) : (
        <div className="space-y-4">
          <Field label={pairingText().emailLabel} hint={pairingText().emailHint}>
            <input aria-label={pairingText().emailLabel} className={inputClass} value={email} onChange={(event) => setEmail(event.target.value)} placeholder="you@example.com" autoComplete="email" spellCheck={false} inputMode="email" />
          </Field>
          <div>
            <span className="text-[13px] font-medium text-ink">{pairingText().verificationCode}</span>
            <div className="mt-1.5 grid grid-cols-[minmax(0,1fr)_auto] gap-2">
              <input aria-label={pairingText().verificationCode} className={cn(inputClass, "num font-mono tracking-[0.2em]")} value={code} onChange={(event) => setCode(event.target.value.replace(/[^0-9]/g, "").slice(0, 6))} placeholder="000000" autoComplete="one-time-code" spellCheck={false} inputMode="numeric" />
              <Button type="button" className="h-9 shrink-0" disabled={!emailOk || !serverOk || sending || waitLeft > 0} onClick={() => void sendCode()}>
                {sending ? pairingText().sending : waitLeft > 0 ? pairingText().resendCountdown({ remaining }) : sentAt === null ? pairingText().getCode : pairingText().resend}
              </Button>
            </div>
            <span className="mt-1 block text-xs leading-5 text-ink-3">{sentAt === null ? pairingText().codeHint : pairingText().sent}</span>
          </div>
          {error && <p role="alert" className="text-[13px] leading-5 text-bad">{error}</p>}
          <Button type="submit" variant="primary" className="w-full" disabled={!ready || busy}>{busy ? pairingText().signingIn : pairingText().signInConnect}</Button>
          <button type="button" className="text-xs text-ink-3 hover:text-ink" onClick={() => { setChooser(true); setError(null); }}>{pairingText().back}</button>
        </div>
      )}
      {method === "email" || method === "pair" || gh || gg ? (
        <div className="border-t border-line/70 pt-4">
          <button type="button" className="flex w-full items-center justify-between gap-2 text-left" aria-expanded={deviceOpen} onClick={() => setDeviceOpen((value) => !value)}>
            <span className="text-xs font-medium text-ink-2">{pairingText().devicePrivacy}</span>
            <ChevronDown className={cn("h-4 w-4 text-ink-3 transition-transform", deviceOpen && "rotate-180")} aria-hidden />
          </button>
          {deviceOpen && (
            <div className="mt-4 space-y-4">
              <Segmented label={pairingText().formFactor} value={formFactor} onChange={setFormFactor} options={[{ key: "laptop", label: pairingText().laptop }, { key: "desktop", label: pairingText().desktop }]} />
              <Field label={pairingText().displayName}><input className={inputClass} value={name ?? defaultName} onChange={(event) => setName(event.target.value)} maxLength={64} /></Field>
              <p className="flex gap-2 text-xs leading-5 text-ink-3"><ShieldCheck className="mt-0.5 h-4 w-4 shrink-0" aria-hidden />{pairingText().privacyHint}</p>
            </div>
          )}
        </div>
      ) : null}
    </form>

  );
}
