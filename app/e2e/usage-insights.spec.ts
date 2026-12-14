import { expect, test, type Page } from "@playwright/test";
import { join } from "node:path";
import { freezeClock } from "./clock";

const captureDir = process.env.T99_SCREENSHOTS_DIR;
type Direction = "editorial" | "graphite" | "paper";

async function open(page: Page, view: string, query: string, direction: Direction = "editorial", language: "zh-CN" | "en" = "zh-CN") {
  await freezeClock(page);
  await page.addInitScript(({ view, direction, language }) => {
    localStorage.setItem("tokenlens.page.v1", JSON.stringify(view));
    localStorage.setItem("tokenlens.settings.v1", JSON.stringify({ direction, theme: "light", language, refreshSeconds: 0 }));
  }, { view, direction, language });
  await page.goto(`/?server&${query}`);
}

async function capture(page: Page, name: string) {
  if (!captureDir) return;
  await page.evaluate(() => document.fonts.ready);
  await page.screenshot({ path: join(captureDir, name + ".png"), animations: "disabled" });
}

for (const direction of ["editorial", "graphite", "paper"] as const) {
  test(`model TPS preserves the narrow overview layout in ${direction}`, async ({ page }) => {
    await page.setViewportSize({ width: 900, height: 1200 });
    await open(page, "overview", "usage-insights", direction);
    const models = page.getByTestId("overview-models");
    await expect(models.getByText("平均输出 TPS")).toBeVisible();
    await expect(models.getByTestId("model-output-tps").filter({ hasText: /tok\/s$/ }).first()).toBeVisible();
    expect(await models.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
    expect(await page.locator("main").evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
    if (direction === "editorial" && captureDir) {
      await models.scrollIntoViewIfNeeded();
      await capture(page, "overview-model-tps");
    }
  });
}

test("fixed quotas show elapsed markers, pace estimates and stale status", async ({ page }) => {
  await page.setViewportSize({ width: 1200, height: 900 });
  await open(page, "quota", "usage-insights");
  const claude = page.getByTestId("quota-claude");
  const codex = page.getByTestId("quota-codex");
  const hourly = claude.getByRole("listitem").first();
  await expect(hourly.getByText("周期已过 52%")).toBeVisible();
  await expect(hourly.getByTestId("quota-time-marker")).toBeVisible();
  await expect(hourly.getByTestId("quota-forecast")).toHaveText("充裕 · 预计可撑到重置");
  await expect(claude.getByRole("listitem").nth(1).getByTestId("quota-forecast")).toContainText("正常");
  await expect(codex.getByRole("listitem").first().getByTestId("quota-forecast")).toHaveText("读数较旧，暂不预测");
  await expect(codex.getByRole("listitem").nth(1).getByTestId("quota-forecast")).toContainText("偏快 · 预计还可用");
  await capture(page, "quota-pace");
});

test("session drawer uses whole-session shares and marks only the later main turn", async ({ page }) => {
  await page.setViewportSize({ width: 1200, height: 1050 });
  await open(page, "sessions", "usage-insights");
  await page.getByText("用量洞察示例", { exact: true }).click();
  const drawer = page.getByRole("dialog");
  await expect(drawer.getByTestId("subagent-token-share")).toHaveText("29.0%");
  await expect(drawer.getByTestId("subagent-cost-share")).toHaveText("25.0%");
  const shift = drawer.getByRole("row").filter({ has: page.getByTestId("turn-cache-shift") });
  await expect(shift).toHaveCount(1);
  await expect(shift.getByRole("cell").first()).toHaveText("3");
  await capture(page, "session-usage-insights");
});

test("English copy and missing cost or TPS fields use safe fallbacks", async ({ page }) => {
  await page.setViewportSize({ width: 900, height: 950 });
  await open(page, "overview", "usage-insights&legacy-insights&english-fixture", "paper", "en");
  const models = page.getByTestId("overview-models");
  await expect(models.getByText("Avg. output TPS")).toBeVisible();
  expect((await models.getByTestId("model-output-tps").allTextContents()).every((tps) => tps === "—")).toBe(true);

  const nav = page.getByRole("navigation");
  await nav.getByRole("button", { name: "Limits", exact: true }).click();
  await expect(page.getByTestId("quota-claude").getByTestId("quota-forecast").first()).toHaveText("Plenty left · Expected to last until reset");
  await nav.getByRole("button", { name: "Sessions", exact: true }).click();
  await page.getByText("Usage insights demo", { exact: true }).click();
  const drawer = page.getByRole("dialog");
  await expect(drawer.getByTestId("subagent-shares")).toContainText("Subagents’ share of the session");
  await expect(drawer.getByTestId("subagent-token-share")).toHaveText("29.0%");
  await expect(drawer.getByTestId("subagent-cost-share")).toHaveText("—");
  await expect(drawer.getByTestId("turn-cache-shift")).toHaveText("Cache reads ↓ · writes ↑");
});

test("partial pricing leaves token share available, and truncated details hide both shares", async ({ page }) => {
  await open(page, "sessions", "usage-insights=unpriced");
  await page.getByText("用量洞察示例", { exact: true }).click();
  const drawer = page.getByRole("dialog");
  await expect(drawer.getByTestId("subagent-token-share")).toHaveText("29.0%");
  await expect(drawer.getByTestId("subagent-cost-share")).toHaveText("—");
  await page.goto("/?server&usage-insights&session-speed=truncated");
  await page.getByText("用量洞察示例", { exact: true }).click();
  await expect(drawer.getByTestId("subagent-token-share")).toHaveText("—");
  await expect(drawer.getByTestId("subagent-cost-share")).toHaveText("—");
  await expect(drawer.getByTestId("turn-cache-shift")).toHaveCount(0);
});
