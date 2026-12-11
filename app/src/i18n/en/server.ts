import type { Caveat, DeviceStatus } from "../../lib/types";
import { exact } from "../number";

export function description(caveat: Caveat, device?: DeviceStatus, unpriced?: number): string {
  const name = device?.displayName ?? "A device";
  const client = caveat.client ?? "a tool";
  const error = device?.clients.find(entry => entry.client === caveat.client)?.errorCode;
  switch (caveat.code) {
    case "estimated_qoder": return "Some Qoder usage is estimated from credits at a calibrated rate.";
    case "unknown_precision": return "The precision of some token counts is unknown.";
    case "estimated_cost": return "Cost is estimated using public API prices.";
    case "partial_cost": return "Some price components are missing. The cost shown may be too low.";
    case "unpriced_tokens": return unpriced == null ? "Usage without a price is excluded from cost." : `${exact(unpriced)} unpriced ${unpriced === 1 ? "token is" : "tokens are"} excluded from cost.`;
    case "device_long_offline": return `${name} has been offline for more than three days.`;
    case "collector_outdated": return `${name} needs a tracker update.`;
    case "backfill_incomplete": return `${name} is still uploading historical usage.`;
    case "app_outdated": return "Update TokenLens to resume sync.";
    case "client_error": return `${name} couldn't read ${client}${error ? ` (${error})` : ""}.`;
    case "imported_history": return "This period includes imported history.";
    default: return "Some usage information is unavailable.";
  }
}
