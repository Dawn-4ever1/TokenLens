import { currentLocale } from "../locale";
import { description } from "../en/server";
import type { Caveat, DeviceStatus } from "../../lib/types";

/** The server supplies ready-to-display Chinese and structured codes for other locales. */
export function serverCaveat(caveat: Caveat, device?: DeviceStatus, unpriced?: number) {
  return currentLocale() === "zh-CN" ? caveat.message : description(caveat, device, unpriced);
}
