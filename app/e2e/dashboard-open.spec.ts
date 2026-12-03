import { expect, test, type Page } from "@playwright/test";
import { freezeClock } from "./clock";

const early = new Date("2026-11-24T03:00:00+08:00");
const late = new Date("2026-11-24T23:55:00+08:00");

function total(page: Page) {
  const card = page.locator("section").filter({ has: page.getByRole("heading", { name: "TOKENS", exact: true }) }).first();
  return card.locator(".display .num");
}

test("returning to the dashboard and reopening a closed page both show the available tokens", async ({ context, page }) => {
  await context.addInitScript(() => {
    localStorage.setItem("tokenlens.settings.v1", JSON.stringify({ refreshSeconds: 0, exactNumbers: true }));
    localStorage.setItem("tokenlens.filters.v1", JSON.stringify({ preset: "today", devices: [], clients: [], models: [], projects: [] }));
  });
  await page.clock.setFixedTime(early);
  await page.goto("/?server");
  await expect(total(page)).toHaveText("0");

  // The same synthetic ledger now contains the rest of the day's sessions.
  await page.evaluate(() => window.dispatchEvent(new Event("blur")));
  await page.clock.setFixedTime(late);
  const available: number = await page.evaluate(async () => {
    const path = "/src/lib/mock.ts";
    const { command } = await import(path);
    const summary = await command("dashboard_get", { path: "summary", query: { from: "2026-11-24", to: "2026-11-24" } });
    return summary.totalTokens;
  });
  expect(available).toBeGreaterThan(0);
  const displayed = available.toLocaleString("en-US");
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  await expect(total(page)).toHaveText(displayed);

  await page.close();
  const reopened = await context.newPage();
  await freezeClock(reopened, late.toISOString());
  await reopened.goto("/?server");
  await expect(total(reopened)).toHaveText(displayed);
});
