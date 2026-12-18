import { expect, test, type Page } from "@playwright/test";
import { freezeClock } from "./clock";

const button = (page: Page, name: string) => page.getByRole("button", { name, exact: true });
const nav = (page: Page, name: string) => page.getByRole("navigation").getByRole("button", { name, exact: true });

async function setupMockBridge(page: Page, options: {
  pageName?: string;
  direction?: string;
  theme?: string;
  language?: "zh-CN" | "en";
  trackCalls?: boolean;
} = {}) {
  const { pageName = "overview", direction = "editorial", theme = "light", language = "zh-CN", trackCalls = false } = options;
  await page.addInitScript(({ pageName, direction, theme, language, trackCalls }) => {
    localStorage.setItem("tokenlens.settings.v1", JSON.stringify({ direction, theme, language, refreshSeconds: 0 }));
    localStorage.setItem("tokenlens.page.v1", JSON.stringify(pageName));
    if (!trackCalls) return;
    const calls: string[] = [];
    const listeners = new Map<string, ((event: { event: string; payload: unknown }) => void)[]>();
    let nextId = 1;
    Object.assign(window, {
      t104Calls: calls,
      t104Emit: (event: string, payload: unknown = null) => {
        for (const fn of listeners.get(event) ?? []) fn({ event, payload });
      },
      __TAURI_EVENT_PLUGIN_INTERNALS__: {
        unregisterListener(event: string) {
          listeners.delete(event);
        },
      },
      __TAURI_INTERNALS__: {
        transformCallback: (fn: (event: { event: string; payload: unknown }) => void) => {
          const id = nextId++;
          (window as unknown as Record<number, typeof fn>)[id] = fn;
          return id;
        },
        invoke: async (command: string, args: Record<string, unknown>) => {
          if (command === "plugin:event|listen") {
            const event = String(args.event);
            const handlerId = Number(args.handler);
            const fn = (window as unknown as Record<number, (event: { event: string; payload: unknown }) => void>)[handlerId];
            if (fn) {
              const list = listeners.get(event) ?? [];
              list.push(fn);
              listeners.set(event, list);
            }
            return handlerId;
          }
          if (command.startsWith("plugin:event|")) return 0;
          if (command === "refresh_account" || command === "app_status") calls.push(command);
          return (await import(new URL("/src/lib/mock.ts", location.href).href)).command(command, args);
        },
      },
    });
  }, { pageName, direction, theme, language, trackCalls });
}

async function emailSignIn(page: Page, email: string) {
  const dialog = page.getByRole("dialog");
  await expect(dialog).toBeVisible();
  await dialog.getByRole("button", { name: "使用邮箱继续", exact: true }).click();
  await dialog.getByLabel("邮箱", { exact: true }).fill(email);
  await dialog.getByLabel("验证码", { exact: true }).fill("123456");
  await dialog.getByRole("button", { name: "登录并连接", exact: true }).click();
}

for (const method of ["GitHub", "Google", "邮箱"]) {
  test(`in-progress ${method} login survives expiry of the old connection`, async ({ page }) => {
    await freezeClock(page);
    await setupMockBridge(page);
    await page.addInitScript(() => {
      // Startup has loaded a device, but the profile check has not returned yet.
      let checking = true;
      const release = new Promise<void>(resolve => Object.assign(window, { expireOld: resolve }));
      Object.assign(window, {
        __TAURI_EVENT_PLUGIN_INTERNALS__: { unregisterListener() {} },
        __TAURI_INTERNALS__: {
          transformCallback: () => 0,
          invoke: async (command: string, args: Record<string, unknown>) => {
            if (command.startsWith("plugin:event|")) return 0;
            if (command === "refresh_account") await release;
            const result = await (await import(new URL("/src/lib/mock.ts", location.href).href)).command(command, args);
            if (command === "refresh_account") checking = false;
            if (command === "app_status" && checking) {
              return { ...result, accountEmail: null, accountDisplayName: null, accountProvider: null };
            }
            return result;
          },
        },
      });
    });
    await page.goto("/?server&expired-account");
    await button(page, "登录，同步多台设备").click();
    const dialog = page.getByRole("dialog");
    if (method === "邮箱") {
      await button(page, "使用邮箱继续").click();
      await dialog.getByLabel("邮箱", { exact: true }).fill("new@example.test");
      await dialog.getByLabel("验证码", { exact: true }).fill("123456");
    } else {
      await button(page, `使用 ${method} 继续`).click();
      await button(page, `继续前往 ${method}`).click();
      await expect(dialog.getByText("等待授权…", { exact: true })).toBeVisible();
    }
    await page.evaluate(() => (window as unknown as { expireOld: () => void }).expireOld());
    const banner = page.getByTestId("account-expired-banner");
    await expect(banner).toBeVisible();
    await expect(dialog).toBeVisible();
    if (method === "邮箱") {
      await expect(dialog.getByLabel("邮箱", { exact: true })).toHaveValue("new@example.test");
      await button(page, "登录并连接").click();
    }
    await expect(dialog).toHaveCount(0, { timeout: 15_000 });
    await expect(banner).toHaveCount(0);
    const name = method === "GitHub" ? "GitHub 账号 octocat" : method === "Google" ? "Google 账号 G User" : "账号 new@example.test";
    await expect(page.getByRole("group", { name, exact: true })).toBeVisible();
  });
}

test("real expiry falls back to local, persists on cancel, and clears after re-login", async ({ page }) => {
  await freezeClock(page);
  await setupMockBridge(page);
  await page.goto("/?server&expired-account");

  const banner = page.getByTestId("account-expired-banner");
  await expect(banner).toBeVisible();
  await expect(banner).toContainText("登录已过期，云端同步已暂停");
  await expect(banner.getByRole("button", { name: "重新登录", exact: true })).toBeVisible();
  await expect(button(page, "登录，同步多台设备")).toBeVisible();

  // Cancelling the sign-in dialog keeps the banner visible.
  await banner.getByRole("button", { name: "重新登录", exact: true }).click();
  await expect(page.getByRole("dialog")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(banner).toBeVisible();

  // Switching pages preserves the banner at the top of the dashboard.
  await nav(page, "设置").click();
  await expect(page.locator("header h1")).toHaveText("设置");
  await expect(banner).toBeVisible();

  // Signing in again clears the banner automatically.
  await banner.getByRole("button", { name: "重新登录", exact: true }).click();
  await emailSignIn(page, "restored@example.com");
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(banner).toHaveCount(0);
  await expect(page.getByRole("group", { name: "账号 restored@example.com", exact: true })).toBeVisible();
});

test("leaderboard real expiry switches to local without losing the top banner", async ({ page }) => {
  await freezeClock(page);
  await setupMockBridge(page, { pageName: "leaderboard" });
  await page.goto("/?server&expire-on-board");

  const banner = page.getByTestId("account-expired-banner");
  await expect(page.locator("header h1")).toHaveText("排行榜");
  await expect(page.getByTestId("leaderboard-cloud-gate")).toBeVisible();
  await expect(page.getByRole("table")).toHaveCount(0);
  await expect(banner).toBeVisible();
  await expect(banner).toContainText("登录已过期，云端同步已暂停");

  // Cancelling leaves the banner visible on the Leaderboard local gate.
  await banner.getByRole("button", { name: "重新登录", exact: true }).click();
  await expect(page.getByRole("dialog")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(banner).toBeVisible();
  await expect(page.getByTestId("leaderboard-cloud-gate")).toBeVisible();

  // Re-logging in clears the banner and restores rankings.
  await banner.getByRole("button", { name: "重新登录", exact: true }).click();
  await emailSignIn(page, "board@example.com");
  await expect(banner).toHaveCount(0);
  await expect(page.getByTestId("leaderboard-status")).toBeVisible();
  await expect(page.locator("tbody tr")).toHaveCount(8);

  // Startup expiry while already on Leaderboard also falls back cleanly with the banner.
  await page.goto("/?server&expired-account");
  await expect(page.getByTestId("leaderboard-cloud-gate")).toBeVisible();
  await expect(banner).toBeVisible();
});

test("sign-out, unsigned local mode, offline mode, and plain device pairing never falsely show the banner", async ({ page }) => {
  await freezeClock(page);
  await setupMockBridge(page);

  // Unsigned local mode.
  await page.goto("/");
  await expect(page.locator("header h1")).toHaveText("总览");
  await expect(page.getByTestId("account-expired-banner")).toHaveCount(0);

  // Active sign-out switches to local without showing the expired banner.
  await page.goto("/?server");
  await expect(page.getByRole("group", { name: "GitHub 账号 octocat", exact: true })).toBeVisible();
  await button(page, "退出登录").click();
  await page.getByRole("dialog").getByRole("button", { name: "退出登录", exact: true }).click();
  await expect(button(page, "登录，同步多台设备")).toBeVisible();
  await expect(page.getByTestId("account-expired-banner")).toHaveCount(0);

  // Offline signed-in mode keeps account state and does not flag expiry.
  await page.goto("/?server&offline");
  await expect(page.getByRole("group", { name: "GitHub 账号 octocat", exact: true })).toBeVisible();
  await expect(page.getByTestId("account-expired-banner")).toHaveCount(0);

  // Plain self-hosted device pairing does not flag expiry (and clears any prior expired banner).
  await page.goto("/?expired-account");
  await expect(page.getByTestId("account-expired-banner")).toBeVisible();
  await page.getByTestId("account-expired-banner").getByRole("button", { name: "重新登录", exact: true }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("button", { name: "使用自己的服务器", exact: true }).click();
  await dialog.getByLabel("服务器地址", { exact: true }).fill("https://own.example.com");
  await dialog.getByLabel("配对码", { exact: true }).fill("ABCD-EFGH-1234");
  await dialog.getByRole("button", { name: "连接服务器", exact: true }).click();
  await expect(dialog).toHaveCount(0);
  await expect(page.getByTestId("account-expired-banner")).toHaveCount(0);
});

test("long-open dashboard revalidates only on throttled foreground activity, never while idle", async ({ page }) => {
  const start = new Date("2026-11-24T09:00:00+08:00");
  await page.clock.setFixedTime(start);
  await setupMockBridge(page, { trackCalls: true });
  await page.goto("/?server&expire-after=1");

  const refreshCalls = () =>
    page.evaluate(() => ((window as Window & { t104Calls?: string[] }).t104Calls ?? []).filter((name) => name === "refresh_account").length);

  await expect.poll(refreshCalls).toBe(1);
  await expect(page.getByTestId("account-expired-banner")).toHaveCount(0);

  // Foreground interaction inside the 30-minute throttle window does not re-call refresh_account.
  await page.clock.setFixedTime(new Date(start.getTime() + 10 * 60_000));
  await page.locator("header h1").click();
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  await page.waitForTimeout(250);
  expect(await refreshCalls()).toBe(1);
  await expect(page.getByTestId("account-expired-banner")).toHaveCount(0);

  // Sitting idle for hours (even with background status-changed notifications) must not renew.
  await page.clock.setFixedTime(new Date(start.getTime() + 2 * 60 * 60_000));
  await page.evaluate(() => (window as Window & { t104Emit?: (event: string) => void }).t104Emit?.("status-changed"));
  await page.waitForTimeout(250);
  expect(await refreshCalls()).toBe(1);
  await expect(page.getByTestId("account-expired-banner")).toHaveCount(0);

  // A burst of foreground events after the interval triggers exactly one revalidation,
  // detects expiry, switches to local, and reveals the top banner.
  await page.evaluate(() => {
    window.dispatchEvent(new Event("focus"));
    window.dispatchEvent(new Event("pointerdown"));
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter" }));
  });
  await expect.poll(refreshCalls).toBe(2);
  const banner = page.getByTestId("account-expired-banner");
  await expect(banner).toBeVisible();
  await expect(banner).toContainText("登录已过期，云端同步已暂停");
  await page.waitForTimeout(250);
  expect(await refreshCalls()).toBe(2);
});

for (const direction of ["editorial", "graphite", "paper"] as const) {
  for (const theme of ["light", "dark"] as const) {
    test(`banner layout fits zh-CN and English on narrow viewports · ${direction} ${theme}`, async ({ page }) => {
      await freezeClock(page);
      await page.setViewportSize({ width: 900, height: 720 });
      await setupMockBridge(page, { direction, theme, language: "zh-CN" });
      await page.goto("/?expired-account&english-fixture");

      const banner = page.getByTestId("account-expired-banner");
      await expect(banner).toBeVisible();
      await expect(banner).toContainText("登录已过期，云端同步已暂停");
      await expect(banner.getByRole("button", { name: "重新登录", exact: true })).toBeVisible();

      for (const language of ["zh-CN", "en"] as const) {
        if (language === "en") {
          await page.evaluate(async () => (await import(new URL("/src/i18n/language.ts", location.href).href)).changeLanguage("en"));
          await expect(banner).toContainText("Sign-in expired. Cloud sync is paused.");
          await expect(banner.getByRole("button", { name: "Sign in again", exact: true })).toBeVisible();
        }
        await page.evaluate(() => document.fonts.ready);
        const check = await page.evaluate((lang) => {
          const bannerEl = document.querySelector<HTMLElement>('[data-testid="account-expired-banner"]')!;
          const navEl = document.querySelector<HTMLElement>("nav")!;
          const mainEl = document.querySelector<HTMLElement>("main")!;
          const overflow = [document.documentElement, mainEl, bannerEl].some((el) => el.scrollWidth > el.clientWidth + 1);
          const sidebarOverflow = navEl.scrollHeight > navEl.clientHeight + 1;
          const cjk = /[\p{Script=Han}\p{Script=Katakana}\p{Script=Hiragana}\p{Script=Hangul}]/u;
          const bannerCjk = lang === "en" && cjk.test(bannerEl.innerText);
          return { overflow, sidebarOverflow, bannerCjk };
        }, language);
        expect(check).toEqual({ overflow: false, sidebarOverflow: false, bannerCjk: false });
      }
    });
  }
}
