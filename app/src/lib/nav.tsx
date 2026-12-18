import { navText } from "../i18n/zh-CN/nav";
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { isTauri } from "./api";
import { useData } from "./data";
import type { Filters } from "./range";
import { usePersistent } from "./store";

export type Page = "overview" | "trends" | "sessions" | "quota" | "leaderboard" | "pet" | "devices" | "cloud" | "settings";

export const PAGES: { key: Page; label: string; title?: string }[] = [
  { key: "overview", get label() { return navText().overview; } },
  { key: "trends", get label() { return navText().trends; } },
  { key: "sessions", get label() { return navText().sessions; } },
  { key: "quota", get label() { return navText().quota; } },
  { key: "leaderboard", get label() { return navText().leaderboard; }, get title() { return navText().leaderboardTitle; } },
  { key: "pet", get label() { return navText().pet; } },
  { key: "devices", get label() { return navText().devices; } },
  { key: "cloud", get label() { return navText().cloud; } },
  { key: "settings", get label() { return navText().settings; } },
];

interface NavContext {
  page: Page;
  /**
   * Switches page. `patch` narrows the global filters first (drill-down);
   * leaving the drilled page puts the earlier filters back, unless the user
   * changed them in the meantime.
   */
  go: (page: Page, patch?: Partial<Filters>) => void;
  sessionKey: string | null;
  openSession: (key: string | null) => void;
}

const Context = createContext<NavContext | null>(null);

const isPage = (value: unknown): value is Page => PAGES.some((page) => page.key === value);

interface Drill {
  page: Page;
  before: Filters;
  applied: Filters;
}

const same = (a: Filters, b: Filters) => JSON.stringify(a) === JSON.stringify(b);

/** What `go` does to the filters; `null` filters mean "leave them alone". */
export function drillStep(
  pending: Drill | null,
  current: Filters,
  next: Page,
  patch?: Partial<Filters>,
): { drill: Drill | null; filters: Filters | null } {
  const untouched = pending !== null && same(pending.applied, current);
  if (patch) {
    const applied = { ...current, ...patch };
    // A drill-down from a drilled page still returns to the original filters.
    return { drill: { page: next, before: untouched ? pending.before : current, applied }, filters: applied };
  }
  if (!pending || next === pending.page) return { drill: pending, filters: null };
  return { drill: null, filters: untouched ? pending.before : null };
}

export function NavProvider({ children }: { children: ReactNode }) {
  const { filters, setFilters } = useData();
  const [page, setPage] = usePersistent<Page>("tokenlens.page.v1", "overview", isPage);
  const [sessionKey, setSessionKey] = useState<string | null>(null);
  const drill = useRef<Drill | null>(null);
  const go = useCallback(
    (next: Page, patch?: Partial<Filters>) => {
      const step = drillStep(drill.current, filters, next, patch);
      drill.current = step.drill;
      if (step.filters) setFilters(step.filters);
      setPage(next);
    },
    [filters, setFilters, setPage],
  );
  // The pet's 「宠物设置…」 menu item opens the dashboard at `index.html#pet`,
  // or sends `pet://open-settings` when the window already exists. Going
  // through `go` restores any drilled-down filters, like a sidebar click.
  const goRef = useRef(go);
  goRef.current = go;
  useEffect(() => {
    if (import.meta.env.VITE_TOKENLENS_STAGE_PREVIEW === "1") goRef.current("pet");
    if (typeof location !== "undefined" && location.hash === "#pet") {
      goRef.current("pet");
      history.replaceState(null, "", location.pathname + location.search);
    }
    if (!isTauri()) return;
    let active = true;
    let unlisten: (() => void) | undefined;
    void import("@tauri-apps/api/event")
      .then(({ listen }) =>
        listen("pet://open-settings", () => goRef.current("pet")).then((stop) => {
          if (!active) stop();
          else unlisten = stop;
        }),
      )
      .catch(() => undefined);
    return () => {
      active = false;
      unlisten?.();
    };
  }, []);
  const value = useMemo(() => ({ page, go, sessionKey, openSession: setSessionKey }), [page, go, sessionKey]);
  return <Context.Provider value={value}>{children}</Context.Provider>;
}

export function useNav(): NavContext {
  const context = useContext(Context);
  if (!context) throw new Error("NavProvider missing");
  return context;
}
