import { expect, test, type Page } from "@playwright/test";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { freezeClock } from "./clock";

const pages = ["Overview", "Trends", "Sessions", "Limits", "Leaderboard", "Pet", "Devices", "Cloud", "Settings"];
const button = (page: Page, name: string) => page.getByRole("button", { name, exact: true });
const nav = (page: Page, name: string) => page.getByRole("navigation").getByRole("button", { name, exact: true });
const radio = (page: Page, name: string) => page.getByRole("radio", { name, exact: true });

async function englishScreen(page: Page) {
  await expect(page.locator("html")).toHaveAttribute("lang", "en");
  const issues = await page.evaluate(() => {
    const result: string[] = [];
    const cjk = /[\p{Script=Han}\p{Script=Katakana}\p{Script=Hiragana}\p{Script=Hangul}]/u;
    const visible = (el: Element) => !!el.getClientRects().length && getComputedStyle(el).visibility !== "hidden";
    const tree = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    while (tree.nextNode()) {
      const el = tree.currentNode.parentElement;
      const value = tree.currentNode.textContent?.trim() ?? "";
      if (!el || !visible(el) || !cjk.test(value)) continue;
      // Language names are always written in their own language.
      if (value === "简体中文" && el.closest('span[lang="zh-CN"]')) continue;
      result.push(value);
    }
    for (const el of document.querySelectorAll("[title],[placeholder],[aria-label]")) {
      if (visible(el)) for (const attr of ["title","placeholder","aria-label"]) {
        const value = el.getAttribute(attr);
        if (value && cjk.test(value)) result.push(value);
      }
    }
    for (const el of [document.documentElement, document.querySelector("main")]) {
      if (el && el.scrollWidth > el.clientWidth + 1) result.push("Horizontal overflow: " + el.tagName);
    }
    return result;
  });
  expect(issues).toEqual([]);
}

const review = process.env.T95_REVIEW_DIR;
const variants = review ? ["editorial", "graphite", "paper"].flatMap(direction =>
  ["light", "dark"].flatMap(theme => [900, 1440].map(width => ({ direction, theme, width })))) :
  [{ direction: "editorial", theme: "light", width: 900 }];

for (const { direction, theme, width } of variants) {
  test(`switch without reloading and inspect English pages and dialogs · ${direction} ${theme} ${width}`, async ({ page }) => {
    test.setTimeout(90_000);
    page.setDefaultTimeout(6_000);
    await freezeClock(page);
    await page.setViewportSize({ width, height: 960 });
    await page.addInitScript(({ direction, theme }) => {
      localStorage.setItem("tokenlens.settings.v1", JSON.stringify({ direction, theme, refreshSeconds: 0 }));
      localStorage.setItem("tokenlens.page.v1", JSON.stringify("settings"));
      // Exercise desktop-only screens with the same synthetic data as browser mode.
      Object.assign(window, {
        __TAURI_EVENT_PLUGIN_INTERNALS__: { unregisterListener() {} },
        __TAURI_INTERNALS__: {
          transformCallback: () => 0,
          invoke: async (command: string, args: Record<string, unknown>) => {
            if (command.startsWith("plugin:event|")) return 0;
            if (command === "pet_import_catalog") return [{
              key: "custom-" + "a".repeat(56), id: "sample", displayName: "Sample pet", description: "Fixture",
              spriteVersionNumber: 2, frames: [6,8,8,4,5,8,6,6,6,8,8], thumbnailUrl: "",
            }];
            return (await import(new URL("/src/lib/mock.ts", location.href).href)).command(command, args);
          },
        },
      });
    }, { direction, theme });
    await page.goto("/?server&english-fixture&update");
    await expect(page.locator("html")).toHaveAttribute("lang", "zh-CN");
    const oldTitle = await page.locator("header h1").innerText();
    const marker = await page.evaluateHandle(() => document);
    await radio(page, "English").click();
    const folder = review && join(review, direction + "-" + theme, String(width));
    if (folder) await mkdir(folder, { recursive: true });
    async function inspect(name: string) {
      await expect(page.locator(".skeleton").first()).toBeHidden();
      await page.evaluate(() => document.fonts.ready);
      await englishScreen(page);
      if (folder) await page.screenshot({ path: join(folder, name + ".png"), animations: "disabled" });
    }
    for (const name of pages) {
      await nav(page, name).click();
      await expect(page.locator("header h1")).toHaveText(name);
      // The header changes before the lazy page and its data arrive.
      const ready = {
        Overview: page.getByText("Token breakdown", {exact:true}).first(),
        Trends: page.getByText("Usage trends", {exact:true}).first(),
        Sessions: page.locator("tbody tr").first(),
        Limits: page.getByRole("meter").first(),
        Leaderboard: button(page, "Join leaderboard"),
        Pet: page.getByTestId("pet-preview-canvas"),
        Devices: button(page,"Actions for MacBook Pro"),
        Cloud: button(page,"Manage devices"),
        Settings: radio(page,"English"),
      }[name]!;
      await expect(ready).toBeVisible();
      await expect(page.locator("main .skeleton")).toHaveCount(0);
      if (folder) {
        await page.waitForLoadState("networkidle");
        await page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
      }
      if (name === "Trends") {
        await expect(page.getByText(/^Same days last week: [\d,.]+/)).toBeVisible();
        await expect(page.getByText(/^Same days last month: [\d,.]+/)).toBeVisible();
      }
      if (name === "Overview") {
        await expect(page.getByText("Daily · Total tokens", { exact: true })).toBeVisible();
      }
      await inspect(name);
      if (name === "Overview") {
        await button(page, "Filter").click();
        await expect(button(page, "Clear all")).toBeVisible();
        await inspect("Filter");
        await page.keyboard.press("Escape");
        await radio(page, "Custom").click();
        await expect(page.getByRole("group", { name: "Quick ranges" })).toBeVisible();
        await inspect("Calendar");
        await page.keyboard.press("Escape");
      } else if (name === "Sessions") {
        await page.locator("tbody tr").first().click();
        await expect(page.getByRole("dialog")).toContainText("Session details");
        await expect(page.getByText("Usage per turn", { exact: true })).toBeVisible();
        await expect(page.getByRole("heading", { name: /^Turn details \(\d+ turns?\)$/ })).toBeVisible();
        await inspect("Session details");
        await page.keyboard.press("Escape");
      } else if (name === "Devices") {
        await button(page, "Add device").click();
        await expect(page.getByRole("dialog")).toBeVisible();
        await inspect("Add device");
        await page.keyboard.press("Escape");
        for (const action of ["Rename", "Change device type", "Rotate this device's credentials", "Remove device"]) {
          await button(page, "Actions for MacBook Pro").click();
          await button(page, action).click();
          await expect(page.getByRole("dialog")).toBeVisible();
          await englishScreen(page);
          await page.keyboard.press("Escape");
        }
      } else if (name === "Pet") {
        await button(page,"Import ZIP").click();
        await expect(page.getByRole("dialog")).toBeVisible();
        await inspect("Import ZIP");
        await page.keyboard.press("Escape");
        await button(page,"Reset growth").last().click();
        await expect(page.getByRole("dialog")).toBeVisible();
        await inspect("Reset growth");
        await page.keyboard.press("Escape");
        await button(page,"Delete Sample pet").click();
        await expect(page.getByRole("dialog")).toBeVisible();
        await englishScreen(page);
        await page.keyboard.press("Escape");
      }
    }
    await button(page,"Disconnect server").click();
    await expect(page.getByRole("dialog")).toBeVisible();
    await englishScreen(page);
    await page.keyboard.press("Escape");
    await nav(page, "Version 0.4.1 available").click();
    await expect(page.getByRole("dialog")).toContainText("Release notes are easier to scan");
    await inspect("Update");
    await page.keyboard.press("Escape");
    await radio(page, "简体中文").click();
    await expect(page.locator("header h1")).toHaveText(oldTitle);
    expect(await marker.evaluate(doc => doc === document)).toBe(true);
    await marker.dispose();
  });
}

for (const direction of ["editorial", "graphite", "paper"]) {
  test(`session columns and trend descriptions fit at 900px · ${direction}`, async ({ page }) => {
    await freezeClock(page);
    await page.setViewportSize({ width: 900, height: 960 });
    await page.addInitScript(direction => {
      localStorage.setItem("tokenlens.settings.v1", JSON.stringify({ direction, language: "zh-CN", refreshSeconds: 0 }));
    }, direction);
    await page.goto("/?server&english-fixture");
    for (const english of [false, true]) {
      if (english) {
        await nav(page, "设置").click();
        await radio(page, "English").click();
      }
      await nav(page, english ? "Sessions" : "会话").click();
      await expect(page.locator("tbody tr").first()).toBeVisible();
      await page.evaluate(() => document.fonts.ready);
      const overflow = await page.locator("table").evaluate(table => {
        const card = table.parentElement!;
        return card.scrollWidth - card.clientWidth;
      });
      expect(overflow).toBe(0);
      const placeholderFits = await page.getByRole("searchbox").evaluate(input => {
        const style = getComputedStyle(input);
        const ctx = document.createElement("canvas").getContext("2d")!;
        ctx.font = `${style.fontSize} ${style.fontFamily}`;
        // Native search inputs expose different clientWidth values across engines.
        const width = input.getBoundingClientRect().width - parseFloat(style.borderLeftWidth)
          - parseFloat(style.borderRightWidth) - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight);
        return ctx.measureText((input as HTMLInputElement).placeholder).width <= width;
      });
      expect(placeholderFits).toBe(true);
      await nav(page, english ? "Trends" : "趋势").click();
      const description = page.locator(".trend-controls-card header p");
      await expect(description).toBeVisible();
      for (const metric of ["Tokens", english ? "Cost" : "成本"]) {
        await radio(page, metric).click();
        expect(await description.evaluate(p => Math.round(p.getBoundingClientRect().height / parseFloat(getComputedStyle(p).lineHeight)))).toBe(1);
      }
    }
  });
}

test("an open pet window follows the dashboard and preserves its active bubble", async ({ page, context }) => {
  await page.goto("/");
  await nav(page, "设置").click();
  const pet = await context.newPage();
  await pet.goto("/pet.html?today=0");
  await pet.getByLabel("TokenLens 桌面宠物").click();
  await expect(pet.locator("#pet-bubble")).toHaveText("今天还没开工，随时待命");
  await radio(page, "English").click();
  await expect(pet.getByLabel("TokenLens desktop pet")).toBeVisible();
  await expect(pet.locator("#pet-bubble")).toHaveText("No work yet today. Ready when you are");
  await englishScreen(pet);
  await page.reload();
  await expect(page.locator("html")).toHaveAttribute("lang", "en");
  await radio(page, "简体中文").click();
  await expect(pet.getByLabel("TokenLens 桌面宠物")).toBeVisible();
});

test.describe("fresh installation", () => {
  test.use({ locale: "fr-CA" });
  test("follows the system without painting Chinese first", async ({ page }) => {
    await page.goto("/");
    await expect(page.locator("header h1")).toHaveText("Overview");
    await nav(page,"Settings").click();
    await expect(page.getByRole("radiogroup", {name:"Language"}).getByRole("radio", {name:"System"})).toHaveAttribute("aria-checked","true");
  });
});

test("English sign-in paths and local device dialogs", async ({ page }) => {
  await page.goto("/?english-fixture");
  await nav(page,"设置").click();
  await radio(page,"English").click();
  await nav(page,"Devices").click();
  await button(page,"Add device").click();
  await englishScreen(page);
  await button(page,"Sign in on this computer").click();
  const dialog = page.getByRole("dialog");
  for (const label of ["Continue with GitHub", "Continue with Google", "Continue with email", "Your own server"]) {
    await dialog.getByRole("button", {name:label,exact:true}).click();
    await englishScreen(page);
    await dialog.getByRole("button", {name:"Back to sign-in options",exact:true}).click();
  }
  await page.keyboard.press("Escape");
  await button(page,"Actions for MacBook Pro").click();
  await button(page,"Remove device").click();
  await expect(dialog).toContainText("Remove this device?");
  await englishScreen(page);
});

test("an open update dialog follows the locale and falls back to legacy notes", async ({page}) => {
  await page.goto("/?english-fixture&update");
  await nav(page,"有新版本 0.4.1").click();
  const dialog=page.getByRole("dialog");
  await expect(dialog).toContainText("配对、数据和设置保持不变");
  // Exercise a live store update while the modal prevents access to Settings.
  await page.evaluate(async () => (await import(new URL("/src/i18n/language.ts", location.href).href)).changeLanguage("en"));
  await expect(dialog).toContainText("Keep pairing, data, and settings");
  await englishScreen(page);
  await page.goto("/?english-fixture&update&legacy-notes");
  await nav(page,"设置").click();
  await radio(page,"English").click();
  await nav(page,"Version 0.4.1 available").click();
  await expect(dialog).toContainText("配对、数据和设置保持不变");
});
