import type { Query } from "./range";
import type { Summary } from "./types";

type Value = Pick<Summary, "costUsd" | "unpricedTokens">;

// The existing server accepts 50 IDs per filter and the desktop IPC caps a
// value at 4096 bytes. Summary's byModel/byClient lists are complete (not top-N).
function exceedsListLimit(list: string | undefined) {
  return list !== undefined && (list.split(",").length > 50 || new TextEncoder().encode(list).length > 4096);
}

/** Keep one summary per subscription even for a vendor with many historical model IDs. */
export async function readScopedValue(query: Query, get: (query: Query) => Promise<Summary>): Promise<Value> {
  const manyModels = exceedsListLimit(query.models);
  const manyClients = exceedsListLimit(query.clients);
  if (!manyModels && !manyClients) {
    const { costUsd, unpricedTokens } = await get(query);
    return { costUsd, unpricedTokens };
  }
  // Two independent marginal breakdowns cannot reconstruct a joint filter.
  if (manyModels && manyClients) throw new Error("scope-too-wide");
  const key = manyModels ? "models" : "clients";
  const wanted = new Set(query[key]!.split(","));
  const summary = await get({ ...query, [key]: undefined });
  const slices = (manyModels ? summary.byModel : summary.byClient).filter((s) => wanted.has(s.key));
  const priced = slices.filter((s) => s.costUsd !== null);
  return {
    costUsd: priced.length ? priced.reduce((sum, s) => sum + s.costUsd!, 0) : null,
    unpricedTokens: slices.reduce((sum, s) => sum + s.unpricedTokens, 0),
  };
}
