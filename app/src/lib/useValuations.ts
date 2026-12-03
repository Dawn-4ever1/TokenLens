import { useEffect, useMemo, useState } from "react";
import { dashboardGet } from "./api";
import { useData } from "./data";
import type { DeviceScope, Query } from "./range";
import { readScopedValue } from "./scopedValue";
import { planSubscription, type Span, type SubscriptionStore, valueSubscription } from "./subscriptions";
import type { Summary } from "./types";

export function useReportScope(): DeviceScope {
  return useData().sourceKey.startsWith("local:") ? "current" : "all";
}

type Value = Awaited<ReturnType<typeof readScopedValue>>;
interface Reading {
  value: Value | null;
  failed?: boolean;
}

/** Keep subscription metadata in this window. Only dates, scope and usage filters cross IPC. */
export function useValuations(
  store: SubscriptionStore,
  range: Span,
  today: string,
  projectMonth = false,
  byDay = false,
) {
  const { options, tick, sourceKey, waitingForTimeZone } = useData();
  const scope = useReportScope();
  const { from, to } = range;
  const plans = useMemo(() => {
    const models = options?.models.map((m) => m.key) ?? [];
    return store.items.map((s) => planSubscription(s, { from, to }, today, store.cnyPerUsd, models, scope, byDay));
  }, [store, from, to, today, options, scope, byDay]);
  const queries = JSON.stringify(plans.map((p) => p.query));
  const ready = !waitingForTimeZone && (options !== null || !store.items.some((s) => s.vendors.length));
  const key = JSON.stringify([sourceKey, queries, tick, ready]);
  const [result, setResult] = useState<{ key: string; readings: Reading[] }>();
  useEffect(() => {
    if (!ready) return;
    let alive = true;
    // Stabilize on the actual IPC parameters: a fee, name or currency edit
    // revalues the existing readings without sending another dashboard request.
    const batch: (Query | null)[] = JSON.parse(queries);
    async function read(query: Query | null): Promise<Reading> {
      if (!query) return { value: null };
      try {
        return { value: await readScopedValue(query, (q) => dashboardGet<Summary>("summary", q)) };
      } catch {
        return { value: null, failed: true };
      }
    }
    Promise.all(batch.map(read)).then((readings) => {
      if (alive) setResult({ key, readings });
    });
    return () => {
      alive = false;
    };
  }, [queries, key, ready]);
  const current = key === result?.key ? result.readings : undefined;
  const rows = useMemo(() =>
    plans.map((p, i) => ({
      ...valueSubscription(p, current?.[i]?.value ?? null, today, projectMonth),
      failed: Boolean(current?.[i]?.failed),
    })), [plans, current, today, projectMonth]);
  return { rows, loading: plans.length > 0 && !current, failed: rows.some((r) => r.failed) };
}
