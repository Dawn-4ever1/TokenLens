import type { Page } from "@playwright/test";

/** The day the mock data is tuned for: a Tuesday late in a month with history before it. */
export const FIXED_NOW = "2026-11-24T22:30:00+08:00";

/**
 * Pins `new Date()` / `Date.now()` before the app loads, so date-dependent figures do not
 * change with the day the suite runs (early in a month the default "月" range is nearly empty).
 * Register it before any other init script that seeds storage.
 */
export async function freezeClock(page: Page, iso = FIXED_NOW) {
  await page.addInitScript((stamp) => {
    const fixedNow = Date.parse(stamp);
    const RealDate = Date;
    class FixedDate extends RealDate {
      constructor(...args: unknown[]) {
        if (args.length === 0) super(fixedNow);
        else super(...(args as [number]));
      }
      static override now() {
        return fixedNow;
      }
    }
    window.Date = FixedDate as DateConstructor;
  }, iso);
}
