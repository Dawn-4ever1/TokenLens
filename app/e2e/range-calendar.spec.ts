import { mkdirSync } from "node:fs";
import { resolve } from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { freezeClock } from "./clock";

async function openCustomOverview(
  page: Page,
  options: {
    width?: number;
    height?: number;
    theme?: "light" | "dark";
    direction?: "editorial" | "graphite" | "paper";
    filters?: Record<string, unknown>;
  } = {},
) {
  const { width = 1200, height = 900, theme = "light", direction = "editorial", filters } = options;
  await page.setViewportSize({ width, height });
  await freezeClock(page);
  await page.addInitScript(
    ({ settings, initialFilters }) => {
      if (sessionStorage.getItem("range-cal-seeded")) return;
      sessionStorage.setItem("range-cal-seeded", "1");
      localStorage.clear();
      localStorage.setItem("tokenlens.settings.v1", JSON.stringify(settings));
      localStorage.setItem("tokenlens.page.v1", "overview");
      if (initialFilters) {
        localStorage.setItem("tokenlens.filters.v1", JSON.stringify(initialFilters));
      }
    },
    {
      settings: { theme, direction, refreshSeconds: 0 },
      initialFilters: filters ?? null,
    },
  );
  await page.goto("/?server");
  await expect(page.locator("header h1")).toHaveText("总览");
  await expect(page.locator(".skeleton")).toHaveCount(0);
}

async function readStoredFilters(page: Page) {
  return page.evaluate(() => JSON.parse(localStorage.getItem("tokenlens.filters.v1") ?? "{}"));
}

test("custom range calendar replaces native date inputs and supports two-click, reverse, single-day, disabled days and footer", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));

  await openCustomOverview(page);
  const picker = page.getByRole("radiogroup", { name: "时间范围" });
  await picker.getByRole("radio", { name: "自定义", exact: true }).click();

  const grid = page.getByRole("grid", { name: "2026年11月" });
  await expect(grid).toBeVisible();
  await expect(page.locator('input[type="date"]')).toHaveCount(0);

  // Month grid always renders 6 week rows (42 gridcells) plus the weekday header row.
  await expect(grid.getByRole("columnheader")).toHaveCount(7);
  await expect(grid.getByRole("gridcell")).toHaveCount(42);
  await expect(page.getByRole("button", { name: "后一个月", exact: true })).toBeDisabled();
  await expect(page.getByRole("button", { name: "前一个月", exact: true })).toBeEnabled();

  // Today marker and future disabled day.
  await expect(page.getByRole("button", { name: "2026年11月24日", exact: true })).toHaveAttribute("aria-current", "date");
  const futureDay = page.getByRole("button", { name: "2026年11月25日", exact: true });
  await expect(futureDay).toHaveAttribute("aria-disabled", "true");

  const initialStored = await readStoredFilters(page);
  await futureDay.click({ force: true });
  await expect(grid).toBeVisible();
  expect(await readStoredFilters(page)).toEqual(initialStored);

  // First click sets pending anchor only; filters stay unchanged and Escape discards it.
  await page.getByRole("button", { name: "2026年11月11日", exact: true }).click();
  await expect(grid).toBeVisible();
  await expect(page.getByText("11月11日 – 选择结束日期")).toBeVisible();
  expect(await readStoredFilters(page)).toEqual(initialStored);
  await page.keyboard.press("Escape");
  await expect(page.getByRole("grid")).toHaveCount(0);
  expect(await readStoredFilters(page)).toEqual(initialStored);

  // Reopening has no leftover pending anchor.
  const trigger = page.getByRole("button", { name: "修改日期", exact: true });
  await trigger.click();
  await expect(page.getByRole("grid", { name: "2026年11月" })).toBeVisible();
  await expect(page.getByText("选择结束日期")).toHaveCount(0);

  // Reverse order selection (20 then 5) stores 11-05..11-20 and closes.
  await page.getByRole("button", { name: "2026年11月20日", exact: true }).click();
  await page.getByRole("button", { name: "2026年11月5日", exact: true }).click();
  await expect(page.getByRole("grid")).toHaveCount(0);
  expect(await readStoredFilters(page)).toMatchObject({
    preset: "custom",
    customFrom: "2026-11-05",
    customTo: "2026-11-20",
  });

  // Reopening shows footer text with inclusive day count.
  await trigger.click();
  await expect(page.getByText("11月5日 – 11月20日 · 16 天")).toBeVisible();
  await expect(page.getByText("按看板时区的自然日，含起止两天")).toBeVisible();

  // Clicking the same day twice commits a single-day range and closes.
  await page.getByRole("button", { name: "2026年11月14日", exact: true }).click();
  await page.getByRole("button", { name: "2026年11月14日", exact: true }).click();
  await expect(page.getByRole("grid")).toHaveCount(0);
  expect(await readStoredFilters(page)).toMatchObject({
    preset: "custom",
    customFrom: "2026-11-14",
    customTo: "2026-11-14",
  });
  await trigger.click();
  await expect(page.getByText("11月14日 · 1 天", { exact: true })).toBeVisible();

  expect(errors).toEqual([]);
});

test("shortcut buttons commit exact ranges and highlight the active shortcut on reopen", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));

  await openCustomOverview(page);
  await page.getByRole("radiogroup", { name: "时间范围" }).getByRole("radio", { name: "自定义", exact: true }).click();
  const trigger = page.getByRole("button", { name: "修改日期", exact: true });

  const cases = [
    { label: "最近 7 天", from: "2026-11-18", to: "2026-11-24" },
    { label: "最近 30 天", from: "2026-10-26", to: "2026-11-24" },
    { label: "最近 90 天", from: "2026-08-27", to: "2026-11-24" },
    { label: "上个月", from: "2026-10-01", to: "2026-10-31" },
    { label: "今年", from: "2026-01-01", to: "2026-11-24" },
  ] as const;

  for (const item of cases) {
    const group = page.getByRole("group", { name: "快捷范围" });
    await expect(group).toBeVisible();
    await group.getByRole("button", { name: item.label, exact: true }).click();
    await expect(page.getByRole("grid")).toHaveCount(0);
    expect(await readStoredFilters(page)).toMatchObject({
      preset: "custom",
      customFrom: item.from,
      customTo: item.to,
    });

    await trigger.click();
    const reopenedGroup = page.getByRole("group", { name: "快捷范围" });
    for (const candidate of cases) {
      await expect(reopenedGroup.getByRole("button", { name: candidate.label, exact: true })).toHaveAttribute(
        "aria-pressed",
        candidate.label === item.label ? "true" : "false",
      );
    }
  }

  expect(errors).toEqual([]);
});

test("keyboard navigation moves across days and months with roving tabindex and clamps at today", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));

  await openCustomOverview(page, {
    filters: {
      preset: "custom",
      customFrom: "2026-11-10",
      customTo: "2026-11-20",
      devices: [],
      deviceScope: "all",
      clients: [],
      models: [],
      projects: [],
    },
  });

  await page.getByRole("button", { name: "修改日期", exact: true }).click();
  const grid = page.getByRole("grid", { name: "2026年11月" });
  await expect(grid).toBeVisible();

  // Exactly one day button has tabIndex=0, and it is the committed end date (2026-11-20).
  const tabbableDays = grid.locator('button[tabindex="0"]');
  await expect(tabbableDays).toHaveCount(1);
  await expect(tabbableDays).toHaveAccessibleName("2026年11月20日");

  // Focus lands on the roving tab-stop day.
  await tabbableDays.focus();
  await expect(page.getByRole("button", { name: "2026年11月20日", exact: true })).toBeFocused();

  // ArrowDown from 11-20 clamps to today (11-24) instead of landing on disabled 11-27.
  await page.keyboard.press("ArrowDown");
  await expect(page.getByRole("button", { name: "2026年11月24日", exact: true })).toBeFocused();

  // ArrowRight at today stays clamped on today.
  await page.keyboard.press("ArrowRight");
  await expect(page.getByRole("button", { name: "2026年11月24日", exact: true })).toBeFocused();

  // ArrowLeft moves to 11-23, PageUp moves to 10-23 (switching visible month & preserving focus).
  await page.keyboard.press("ArrowLeft");
  await expect(page.getByRole("button", { name: "2026年11月23日", exact: true })).toBeFocused();
  await page.keyboard.press("PageUp");
  await expect(page.getByRole("grid", { name: "2026年10月" })).toBeVisible();
  await expect(page.getByRole("button", { name: "2026年10月23日", exact: true })).toBeFocused();

  // Enter anchors 2026-10-23, Home jumps to Monday 2026-10-19, Enter commits 10-19..10-23.
  await page.keyboard.press("Enter");
  await expect(page.getByText("10月23日 – 选择结束日期")).toBeVisible();
  await page.keyboard.press("Home");
  await expect(page.getByRole("button", { name: "2026年10月19日", exact: true })).toBeFocused();
  await page.keyboard.press("Enter");

  await expect(page.getByRole("grid")).toHaveCount(0);
  expect(await readStoredFilters(page)).toMatchObject({
    preset: "custom",
    customFrom: "2026-10-19",
    customTo: "2026-10-23",
  });

  // Reopen on October (committed end 10-23), PageDown to November, Space commits single day 11-23.
  await page.getByRole("button", { name: "修改日期", exact: true }).click();
  const octGrid = page.getByRole("grid", { name: "2026年10月" });
  await expect(octGrid).toBeVisible();
  const octTabStop = octGrid.locator('button[tabindex="0"]');
  await expect(octTabStop).toHaveAccessibleName("2026年10月23日");
  await octTabStop.focus();
  await page.keyboard.press("PageDown");
  await expect(page.getByRole("grid", { name: "2026年11月" })).toBeVisible();
  await expect(page.getByRole("button", { name: "2026年11月23日", exact: true })).toBeFocused();
  await page.keyboard.press(" ");
  await page.keyboard.press(" ");
  await expect(page.getByRole("grid")).toHaveCount(0);
  expect(await readStoredFilters(page)).toMatchObject({
    preset: "custom",
    customFrom: "2026-11-23",
    customTo: "2026-11-23",
  });
  expect(errors).toEqual([]);
});

test("popover stays fully inside a 900x900 viewport without horizontal overflow", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));

  await openCustomOverview(page, {
    width: 900,
    height: 900,
    filters: {
      preset: "custom",
      customFrom: "2026-10-28",
      customTo: "2026-11-12",
      devices: [],
      deviceScope: "all",
      clients: [],
      models: [],
      projects: [],
    },
  });

  await page.getByRole("button", { name: "修改日期", exact: true }).click();
  const popover = page.locator("[data-radix-popper-content-wrapper]");
  await expect(popover).toBeVisible();

  const box = (await popover.boundingBox())!;
  expect(box.x).toBeGreaterThanOrEqual(0);
  expect(box.y).toBeGreaterThanOrEqual(0);
  expect(box.x + box.width).toBeLessThanOrEqual(900);
  expect(box.y + box.height).toBeLessThanOrEqual(900);

  const overflow = await page.evaluate(() => document.documentElement.scrollWidth > innerWidth);
  expect(overflow).toBe(false);
  expect(errors).toEqual([]);
});

test("visual review screenshots across directions and themes", async ({ page }, testInfo) => {
  const target = process.env.CALENDAR_SHOTS_DIR;
  test.skip(!target || testInfo.project.name !== "chrome", "Set CALENDAR_SHOTS_DIR=<folder> to capture screenshots");

  const shotsDir = resolve(target!);
  mkdirSync(shotsDir, { recursive: true });

  const initialFilters = {
    preset: "custom",
    customFrom: "2026-10-28",
    customTo: "2026-11-12",
    devices: [],
    deviceScope: "all",
    clients: [],
    models: [],
    projects: [],
  };

  async function capturePopover(filename: string) {
    const content = page.locator("[data-radix-popper-content-wrapper] > div").first();
    await expect(content).toBeVisible();
    const box = (await content.boundingBox())!;
    const padX = 24;
    const padTop = 52;
    const padBottom = 24;
    const x = Math.max(0, Math.floor(box.x - padX));
    const y = Math.max(0, Math.floor(box.y - padTop));
    const width = Math.min(1200 - x, Math.ceil(box.width + padX * 2));
    const height = Math.min(900 - y, Math.ceil(box.height + padTop + padBottom));
    await page.screenshot({ path: `${shotsDir}/${filename}`, clip: { x, y, width, height } });
  }

  await openCustomOverview(page, { width: 1200, height: 900, direction: "editorial", theme: "light", filters: initialFilters });

  for (const direction of ["editorial", "graphite", "paper"] as const) {
    for (const theme of ["light", "dark"] as const) {
      await page.evaluate(
        ({ nextDirection, nextTheme, nextFilters }) => {
          localStorage.setItem("tokenlens.settings.v1", JSON.stringify({ theme: nextTheme, direction: nextDirection, refreshSeconds: 0 }));
          localStorage.setItem("tokenlens.filters.v1", JSON.stringify(nextFilters));
        },
        { nextDirection: direction, nextTheme: theme, nextFilters: initialFilters },
      );
      await page.reload();
      await expect(page.locator("header h1")).toHaveText("总览");
      await expect(page.locator(".skeleton")).toHaveCount(0);
      await page.getByRole("button", { name: "修改日期", exact: true }).click();
      await expect(page.getByRole("grid", { name: "2026年11月" })).toBeVisible();
      // Move pointer away from the popover so committed screenshots have no stray hover state.
      await page.mouse.move(10, 10);
      await capturePopover(`${direction}-${theme}.png`);
    }
  }

  // Pending anchor + hover preview screenshot in editorial light.
  await page.evaluate(
    ({ nextFilters }) => {
      localStorage.setItem("tokenlens.settings.v1", JSON.stringify({ theme: "light", direction: "editorial", refreshSeconds: 0 }));
      localStorage.setItem("tokenlens.filters.v1", JSON.stringify(nextFilters));
    },
    { nextFilters: initialFilters },
  );
  await page.reload();
  await expect(page.locator("header h1")).toHaveText("总览");
  await expect(page.locator(".skeleton")).toHaveCount(0);
  await page.getByRole("button", { name: "修改日期", exact: true }).click();
  await expect(page.getByRole("grid", { name: "2026年11月" })).toBeVisible();
  await page.getByRole("button", { name: "2026年11月5日", exact: true }).click();
  await page.getByRole("button", { name: "2026年11月19日", exact: true }).hover();
  await expect(page.getByText("11月5日 – 选择结束日期")).toBeVisible();
  await capturePopover("editorial-light-pending.png");
});
