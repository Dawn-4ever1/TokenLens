import { expect, test, type Page } from "@playwright/test";
import { join } from "node:path";
import { freezeClock } from "./clock";

const captureDir = process.env.TPS_SCREENSHOTS_DIR || process.env.T99_SCREENSHOTS_DIR;
const BARE_TPS = /^(?:0|<0\.1|\d+(?:\.\d)?|\d{1,3}(?:,\d{3})+|\d+(?:\.\d+)?[KM])$/;
type Direction = "editorial" | "graphite" | "paper";

async function open(page: Page, view: string, query: string, direction: Direction = "editorial", language: "zh-CN" | "en" = "zh-CN") {
  await freezeClock(page);
  await page.addInitScript(({ view, direction, language }) => {
    localStorage.setItem("tokenlens.page.v1", JSON.stringify(view));
    localStorage.setItem("tokenlens.settings.v1", JSON.stringify({ direction, theme: "light", language, refreshSeconds: 0 }));
  }, { view, direction, language });
  await page.goto(`/?server&${query}`);
}

async function focusTooltipTrigger(page: Page, trigger: ReturnType<Page["locator"]>) {
  await trigger.scrollIntoViewIfNeeded();
  // Wait for deferred scroll events to dispatch so Radix Tooltip does not dismiss on scroll.
  await page.evaluate(() => new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
  await trigger.focus();
}

async function capture(page: Page, name: string) {
  if (!captureDir) return;
  await page.evaluate(() => document.fonts.ready);
  await page.screenshot({ path: join(captureDir, name + ".png"), animations: "disabled" });
}

for (const direction of ["editorial", "graphite", "paper"] as const) {
  test(`model TPS column stays aligned and overflow-free across widths in ${direction}`, async ({ page }) => {
    for (const width of [1440, 1200, 900]) {
      await page.setViewportSize({ width, height: 1050 });
      await open(page, "overview", "usage-insights&tps-fixture", direction);
      const models = page.getByTestId("overview-models");
      await expect(models.getByRole("columnheader", { name: "TPS", exact: true })).toBeVisible();
      await expect(models.getByTestId("model-output-tps").filter({ hasText: BARE_TPS }).first()).toBeVisible();
      await expect(models.getByTestId("model-output-tps").filter({ hasText: /tok\/s/ })).toHaveCount(0);

      // Zero-output measured model renders "0" rather than "—".
      const zeroRow = models.locator("tbody tr").filter({ hasText: "claude-zero-output-probe" });
      await expect(zeroRow.getByTestId("model-output-tps")).toHaveText("0");

      // Long model name truncates inside the card without overflowing.
      const longRow = models.locator("tbody tr").filter({ hasText: "claude-opus-4-5-extended-thinking-preview-long-variant" });
      await expect(longRow).toHaveCount(1);

      const geometry = await models.evaluate((card) => {
        const rows = [...card.querySelectorAll<HTMLTableRowElement>("tbody tr")];
        const centerY = (el: Element) => {
          const r = el.getBoundingClientRect();
          return r.y + r.height / 2;
        };
        const rowChecks = rows.map((row) => {
          const cells = [...row.querySelectorAll<HTMLTableCellElement>("td")];
          const [modelCell, tokensCell, tpsCell, costCell, cacheCell] = cells;
          const icon = modelCell!.querySelector<HTMLElement>("span[aria-hidden]");
          const label = modelCell!.querySelector<HTMLElement>(".truncate");
          const tokensRect = tokensCell!.getBoundingClientRect();
          const tpsRect = tpsCell!.getBoundingClientRect();
          const costRect = costCell!.getBoundingClientRect();
          return {
            iconDeltaY: Math.abs(centerY(icon!) - centerY(tpsCell!)),
            labelDeltaY: Math.abs(centerY(label!) - centerY(costCell!)),
            cacheDeltaY: Math.abs(centerY(label!) - centerY(cacheCell!)),
            tpsAfterTokens: tpsRect.left >= tokensRect.right - 1,
            costAfterTps: costRect.left >= tpsRect.right - 1,
            tpsRight: tpsRect.right,
          };
        });
        const tpsRights = rowChecks.map((r) => r.tpsRight);
        return {
          cardOverflow: card.scrollWidth - card.clientWidth,
          rowChecks,
          tpsRightSpread: Math.max(...tpsRights) - Math.min(...tpsRights),
        };
      });

      expect(geometry.cardOverflow).toBeLessThanOrEqual(1);
      expect(await page.locator("main").evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
      expect(geometry.tpsRightSpread).toBeLessThanOrEqual(1);
      for (const row of geometry.rowChecks) {
        expect(row.iconDeltaY).toBeLessThanOrEqual(2);
        expect(row.labelDeltaY).toBeLessThanOrEqual(2);
        expect(row.cacheDeltaY).toBeLessThanOrEqual(2);
        expect(row.tpsAfterTokens).toBe(true);
        expect(row.costAfterTps).toBe(true);
      }

      if (width === 1440) {
        await expect(page.locator("main .skeleton")).toHaveCount(0);
        const tpsTrigger = models.getByRole("columnheader", { name: "TPS", exact: true }).locator("[tabindex='0']");
        await focusTooltipTrigger(page, tpsTrigger);
        await expect(page.getByRole("tooltip")).toContainText("tok/s");
        await tpsTrigger.blur();
      }
      if (captureDir && (width === 1440 || width === 1200 || width === 900)) {
        if (direction !== "editorial" || width === 900) await models.scrollIntoViewIfNeeded();
        await capture(page, `overview-${direction}-${width}`);
      }
    }
  });
}

for (const direction of ["editorial", "graphite", "paper"] as const) {
  test(`sessions TPS column aligns between output and cost and matches detail in ${direction}`, async ({ page }) => {
    for (const width of [1440, 1200, 900]) {
      await page.setViewportSize({ width, height: 1000 });
      await open(page, "sessions", "usage-insights&tps-fixture", direction);
      const table = page.locator("table");
      await expect(table.locator("tbody tr").first()).toBeVisible();

      const headerOrder = await table.locator("thead th").evaluateAll((cells) =>
        cells.filter((cell) => getComputedStyle(cell).display !== "none").map((cell) => cell.textContent?.trim()),
      );
      expect(headerOrder.indexOf("TPS")).toBe(headerOrder.indexOf("输出") + 1);
      expect(headerOrder.indexOf("成本")).toBe(headerOrder.indexOf("TPS") + 1);

      const zeroRow = table.locator("tbody tr").filter({ hasText: "零输出实测示例" });
      await expect(zeroRow.getByTestId("session-output-tps")).toHaveText("0");

      const qoderRow = table.locator("tbody tr").filter({ hasText: "Qoder" }).first();
      await expect(qoderRow.getByTestId("session-output-tps")).toHaveText("—");

      await expect(table.getByTestId("session-output-tps").filter({ hasText: /tok\/s/ })).toHaveCount(0);

      const overflow = await table.evaluate((el) => {
        const wrapper = el.parentElement!;
        return wrapper.scrollWidth - wrapper.clientWidth;
      });
      expect(overflow).toBeLessThanOrEqual(1);
      expect(await page.locator("main").evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);

      if (width === 1440) {
        // Keyboard-accessible tooltip explains main-session TPS and tok/s unit.
        const tpsTrigger = table.getByRole("columnheader", { name: "TPS", exact: true }).locator("[tabindex='0']");
        await focusTooltipTrigger(page, tpsTrigger);
        await expect(page.getByRole("tooltip")).toContainText("tok/s");
        await expect(page.getByRole("tooltip")).toContainText("不含子代理");
        await tpsTrigger.blur();

        // Session list TPS matches main-session TPS inside the detail drawer (excluding subagents).
        const insightsRow = table.locator("tbody tr").filter({ hasText: "用量洞察示例" });
        const listTps = (await insightsRow.getByTestId("session-output-tps").textContent())?.trim() ?? "";
        expect(listTps).toMatch(BARE_TPS);
        await insightsRow.click();
        const drawer = page.getByRole("dialog");
        await expect(drawer.getByTestId("speed-output-tps")).toContainText(`${listTps} tok/s`);
        await page.keyboard.press("Escape");
      }

      if (captureDir && (width === 1440 || width === 1200 || width === 900)) {
        await capture(page, `sessions-${direction}-${width}`);
      }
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
  await expect(page.locator("main .skeleton")).toHaveCount(0);
  const modelTpsHeader = models.getByRole("columnheader", { name: "TPS", exact: true });
  await expect(modelTpsHeader).toBeVisible();
  await focusTooltipTrigger(page, modelTpsHeader.locator("[tabindex='0']"));
  await expect(page.getByRole("tooltip")).toContainText("tok/s");
  await modelTpsHeader.locator("[tabindex='0']").blur();
  expect((await models.getByTestId("model-output-tps").allTextContents()).every((tps) => tps === "—")).toBe(true);
  expect(await models.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);

  const nav = page.getByRole("navigation");
  await nav.getByRole("button", { name: "Limits", exact: true }).click();
  await expect(page.getByTestId("quota-claude").getByTestId("quota-forecast").first()).toHaveText("Plenty left · Expected to last until reset");
  await nav.getByRole("button", { name: "Sessions", exact: true }).click();
  await expect(page.locator("tbody tr").first()).toBeVisible();
  const sessionTpsHeader = page.getByRole("columnheader", { name: "TPS", exact: true });
  await expect(sessionTpsHeader).toBeVisible();
  await focusTooltipTrigger(page, sessionTpsHeader.locator("[tabindex='0']"));
  await expect(page.getByRole("tooltip")).toContainText("excluding subagents");
  await sessionTpsHeader.locator("[tabindex='0']").blur();
  expect((await page.getByTestId("session-output-tps").allTextContents()).every((tps) => tps === "—")).toBe(true);
  expect(await page.locator("table").evaluate((el) => el.parentElement!.scrollWidth - el.parentElement!.clientWidth)).toBeLessThanOrEqual(1);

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
