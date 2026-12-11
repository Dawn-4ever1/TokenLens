import { useCallback, useState, useSyncExternalStore } from "react";
import { currentLocale, subscribeLocale } from "./locale";

export function useLocale() {
  return useSyncExternalStore(subscribeLocale, currentLocale, currentLocale);
}

/** Keep the inputs to an asynchronous notice so visible errors can change language in place. */
export function useNotice<T extends "" | null>(empty: T) {
  const [notice, store] = useState<{ read: () => string } | null>(null);
  const set = useCallback((next: (() => string) | T) => {
    store(typeof next === "function" ? { read: next } : null);
  }, []);
  useLocale();
  return [notice?.read() ?? empty, set] as const;
}
