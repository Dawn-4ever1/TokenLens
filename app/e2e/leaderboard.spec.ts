import { expect, test, type Page } from "@playwright/test";
import { freezeClock } from "./clock";

async function openBoard(page: Page, query = "?server", direction = "editorial", theme = "light") {
  await freezeClock(page);
  await page.addInitScript(({ direction, theme }) => {
    localStorage.setItem("tokenlens.settings.v1", JSON.stringify({ direction, theme, refreshSeconds: 0 }));
    localStorage.setItem("tokenlens.page.v1", JSON.stringify("leaderboard"));
    // Track operations without storing request arguments or account data.
    const calls: string[] = [];
    Object.assign(window, {
      boardCalls: calls,
      __TAURI_EVENT_PLUGIN_INTERNALS__: { unregisterListener() {} },
      __TAURI_INTERNALS__: {
        transformCallback: () => 0,
        invoke: async (command: string, args: Record<string, unknown>) => {
          if (command.startsWith("plugin:event|")) return 0;
          if (command.includes("leaderboard") || command === "open_github_profile") calls.push(command);
          return (await import(new URL("/src/lib/mock.ts", location.href).href)).command(command, args);
        },
      },
    });
  }, { direction, theme });
  await page.goto("/" + query);
  await expect(page.locator("header h1")).toHaveText("排行榜");
}

const calls = (page: Page) => page.evaluate(() => (window as Window & { boardCalls?: string[] }).boardCalls ?? []);
const button = (page: Page, name: string) => page.getByRole("button", { name, exact: true });
const join = async (page: Page) => {
  await button(page, "加入排行榜").click();
  await button(page, "确认加入").click();
};

const visibility = (page: Page, name: RegExp) => page.getByRole("dialog").getByRole("radio", { name });
const publicId = "TLID-D7W0M3QJ0001";

test("a public preview needs confirmation, can be cancelled, and never changes the default", async ({ page }) => {
  await openBoard(page);
  const dialog = page.getByRole("dialog");
  await button(page, "加入排行榜").click();
  await expect(visibility(page, /匿名/)).toHaveAttribute("aria-checked", "true");
  expect(await calls(page)).not.toContain("leaderboard_preview");
  await visibility(page, /公开/).click();
  await expect(dialog).toContainText("octocat");
  await expect(dialog).toContainText(publicId);
  await expect(dialog).not.toContainText("mock@example.com");
  await button(page, "取消").click();
  expect(await calls(page)).not.toContain("set_leaderboard_joined");
  await expect(page.getByTestId("leaderboard-status")).toContainText("未加入");
  await join(page);
  await expect(page.locator("tr[data-me]")).toContainText("TL-");
  await expect(page.getByRole("main")).not.toContainText(publicId);
});

test("an anonymous member can publish a GitHub profile and return under a different alias", async ({ page }) => {
  await openBoard(page, "?server&board-lost-reply");
  await join(page);
  const me = page.locator("tr[data-me]");
  const oldAlias = (await me.innerText()).match(/TL-[A-Z0-9]+/)![0];
  await button(page, "身份设置").click();
  await visibility(page, /公开/).click();
  await expect(page.getByRole("dialog")).toContainText(publicId);
  await button(page, "保存").click();
  await expect(me).toContainText("octocat");
  await expect(me).toContainText(publicId);
  await expect(page.getByRole("main")).not.toContainText(oldAlias);
  await me.getByText(/octocat/).first().click();
  await expect.poll(() => calls(page)).toContain("open_github_profile");
  await page.getByRole("radio", { name: "本月" }).click();
  await expect(me).toContainText(publicId);
  await button(page, "身份设置").click();
  await visibility(page, /匿名/).click();
  await button(page, "保存").click();
  await expect(me).toContainText("TL-");
  await expect(me).not.toContainText(oldAlias);
  await expect(page.getByRole("main")).not.toContainText(publicId);
  await expect(page.getByRole("main")).not.toContainText("octocat");
});

test("Google display name is shown without a GitHub link even when not ranked", async ({ page }) => {
  await openBoard(page, "?server&google-board&empty-board");
  await button(page, "加入排行榜").click();
  await visibility(page, /公开/).click();
  await expect(page.getByRole("dialog")).toContainText("G User");
  await button(page, "确认加入").click();
  const status = page.getByTestId("leaderboard-status");
  await expect(status).toContainText("未上榜");
  await expect(status).toContainText("G User");
  await expect(status).toContainText(publicId);
  await expect(status.getByRole("button", { name: /G User/ })).toHaveCount(0);
  await button(page, "退出排行榜").click();
  await button(page, "确认退出").click();
  await expect(status).toContainText("未加入");
  await expect(status).not.toContainText(publicId);
});

test("custom profile rejects an email and uses a small cropped thumbnail", async ({ page }) => {
  await page.setViewportSize({ width: 900, height: 600 });
  await openBoard(page, "?server&email-board");
  await button(page, "加入排行榜").click();
  await visibility(page, /公开/).click();
  const dialog = page.getByRole("dialog");
  const nickname = dialog.getByRole("textbox");
  await nickname.fill("private@example.test");
  await expect(button(page, "确认加入")).toBeDisabled();
  await nickname.fill("Green Tea");
  const png = await page.evaluate(() => {
    const canvas = document.createElement("canvas");
    canvas.width = 128;
    canvas.height = 80;
    const ctx = canvas.getContext("2d")!;
    ctx.fillStyle = "#285e4e";
    ctx.fillRect(0, 0, 128, 80);
    return canvas.toDataURL().split(",")[1]!;
  });
  await dialog.locator('input[type="file"]').setInputFiles({
    name: "photo.png", mimeType: "image/png", buffer: Buffer.from(png, "base64"),
  });
  await expect(dialog.locator('img[src^="data:image/jpeg;base64,"]').first()).toBeVisible();
  await button(page, "确认加入").click();
  const me = page.locator("tr[data-me]");
  await expect(me).toContainText("Green Tea");
  await expect(me).toContainText(publicId);
  await expect(me).not.toContainText("example");
  await expect(me.locator("img")).toHaveJSProperty("naturalWidth", 64);
  await expect(me.locator("img")).toHaveJSProperty("naturalHeight", 64);
});

test("a stale identity edit never restores membership after another device left", async ({ page }) => {
  await openBoard(page, "?server&left-elsewhere");
  await join(page);
  await button(page, "身份设置").click();
  await visibility(page, /公开/).click();
  await expect(page.getByRole("dialog")).toContainText(publicId);
  await button(page, "保存").click();
  await expect(page.getByRole("alert")).toContainText("参榜状态已变化");
  await expect(page.getByTestId("leaderboard-status")).toContainText("未加入");
  await expect(page.locator("tr[data-me]")).toHaveCount(0);
});

test("an expired custom preview preserves the draft and requires a second confirmation", async ({ page }) => {
  await openBoard(page, "?server&email-board&expired-preview");
  await button(page, "加入排行榜").click();
  await visibility(page, /公开/).click();
  const dialog = page.getByRole("dialog");
  const nickname = dialog.getByRole("textbox");
  await nickname.fill("Oak Leaf");
  await button(page, "确认加入").click();
  await expect(dialog.getByRole("alert")).toContainText("预览已过期");
  await expect(button(page, "确认加入")).toBeDisabled();
  await button(page, "重新预览").click();
  await expect(nickname).toHaveValue("Oak Leaf");
  expect((await calls(page)).filter(s => s === "set_leaderboard_joined")).toHaveLength(1);
  await button(page, "确认加入").click();
  await expect(page.locator("tr[data-me]")).toContainText("Oak Leaf");
});

test("an unavailable provider name allows only anonymous participation", async ({ page }) => {
  await openBoard(page, "?server&profile-unavailable");
  await button(page, "加入排行榜").click();
  await visibility(page, /公开/).click();
  await expect(page.getByRole("dialog").getByRole("alert")).toContainText("没有可公开的名称");
  await expect(button(page, "确认加入")).toBeDisabled();
  await visibility(page, /匿名/).click();
  await button(page, "确认加入").click();
  await expect(page.locator("tr[data-me]")).toContainText("TL-");
});

test("an anonymous-only server keeps the existing confirmation and never requests a profile", async ({ page }) => {
  await openBoard(page, "?server&anonymous-only");
  await join(page);
  await expect(page.locator("tr[data-me]")).toContainText("TL-");
  await expect(button(page, "身份设置")).toHaveCount(0);
  expect(await calls(page)).not.toContain("leaderboard_preview");
});

test("local and paired-only devices never request the board", async ({ page }) => {
  await openBoard(page, "");
  await expect(page.getByTestId("leaderboard-cloud-gate")).toBeVisible();
  expect(await calls(page)).toEqual([]);
  await button(page, "前往云端").click();
  await expect(page.locator("header h1")).toHaveText("云端");
  await page.goto("/?offline");
  await expect(page.getByTestId("leaderboard-cloud-gate")).toBeVisible();
  expect(await calls(page)).toEqual([]);
});

test("view, cancel, join, change periods, leave and rejoin under a new alias", async ({ page }) => {
  await openBoard(page);
  const status = page.getByTestId("leaderboard-status");
  const rows = page.locator("tbody tr");
  const me = page.locator("tr[data-me]");
  await expect(status).toContainText("未加入");
  await expect(rows).toHaveCount(8);
  await expect(page.getByRole("radio", { name: "本周" })).toHaveAttribute("aria-checked", "true");
  await expect(page.getByTestId("leaderboard-range")).toContainText("Asia/Shanghai");
  expect(await rows.evaluateAll(list => list.map(row => Number(row.getAttribute("data-rank")))))
    .toEqual([1, 2, 3, 4, 5, 5, 7, 8]);
  await button(page, "加入排行榜").click();
  const dialog = page.getByRole("dialog");
  await expect(dialog).toContainText("加入前");
  await expect(dialog).toContainText("所有设备");
  await button(page, "取消").click();
  expect((await calls(page)).every(name => name === "leaderboard")).toBe(true);
  await join(page);
  await expect(me).toHaveCount(1);
  const alias = (await me.innerText()).match(/TL-[A-Z0-9]+/)![0];
  await expect(status).toContainText(alias);
  await expect(page.getByRole("main")).not.toContainText("mock@example.com");
  await expect(page.getByRole("main")).not.toContainText("octocat");
  const scores = new Set<string>();
  for (const period of ["今日", "本周", "本月"]) {
    await page.getByRole("radio", { name: period }).click();
    await expect(page.getByTestId("leaderboard-rankings")).toContainText(period + "榜单");
    await expect(me).toContainText(alias);
    scores.add(await me.locator("td").last().innerText());
  }
  expect(scores.size).toBe(3);
  await button(page, "退出排行榜").click();
  await button(page, "确认退出").click();
  await expect(status).toContainText("未加入");
  await expect(me).toHaveCount(0);
  await expect(page.getByRole("main")).not.toContainText(alias);
  await join(page);
  await expect(me).toHaveCount(1);
  await expect(me).not.toContainText(alias);
  expect((await calls(page)).filter(name => name === "set_leaderboard_joined")).toHaveLength(3);
});

test("an empty period still allows leaving, and a failed write never marks the user joined", async ({ page }) => {
  await openBoard(page, "?server&empty-board");
  await join(page);
  await expect(page.getByTestId("leaderboard-status")).toContainText("未上榜");
  await expect(page.getByTestId("leaderboard-rankings")).toContainText("还没有人上榜");
  await expect(button(page, "退出排行榜")).toBeVisible();
  await page.goto("/?server&board-write-error");
  await join(page);
  await expect(page.getByRole("alert")).toContainText("操作未生效");
  await expect(page.getByTestId("leaderboard-status")).toContainText("未加入");
});

test("a lost write reply causes a fresh read, while a shared space cannot join", async ({ page }) => {
  await openBoard(page, "?server&board-lost-reply");
  await join(page);
  await expect(page.getByTestId("leaderboard-status")).toContainText("已加入");
  await button(page, "退出排行榜").click();
  await button(page, "确认退出").click();
  await expect(page.getByTestId("leaderboard-status")).toContainText("未加入");
  await page.goto("/?server&shared-board");
  await join(page);
  await expect(page.getByRole("dialog").getByRole("alert")).toContainText("共用的空间无法参榜");
});

test("old server and expired account provide distinct recovery paths", async ({ page }) => {
  await openBoard(page, "?server&old-board");
  await expect(page.getByTestId("leaderboard-unsupported")).toBeVisible();
  await expect(button(page, "加入排行榜")).toHaveCount(0);
  await page.goto("/?server&expired-board");
  await expect(page.getByTestId("leaderboard-not-signed-in")).toBeVisible();
  await button(page, "重新登录").click();
  await expect(page.getByRole("dialog")).toBeVisible();
  await expect(page.getByRole("table")).toHaveCount(0);
});

test("sign-out clears my rank and a different account starts opted out", async ({ page }) => {
  await openBoard(page);
  await join(page);
  await expect(page.locator("tr[data-me]")).toHaveCount(1);
  await button(page, "退出登录").click();
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("button", { name: "退出登录" }).click();
  await expect(page.getByTestId("leaderboard-cloud-gate")).toBeVisible();
  await expect(page.locator("tr[data-me]")).toHaveCount(0);
  await button(page, "登录，同步多台设备").click();
  await dialog.getByRole("button", { name: "使用邮箱继续" }).click();
  await dialog.getByLabel("邮箱", { exact: true }).fill("other@example.com");
  await dialog.getByLabel("验证码", { exact: true }).fill("123456");
  await dialog.getByRole("button", { name: "登录并连接" }).click();
  await expect(page.getByTestId("leaderboard-status")).toContainText("未加入");
  await expect(page.locator("tr[data-me]")).toHaveCount(0);
});

for (const direction of ["editorial", "graphite", "paper"]) {
  for (const theme of ["light", "dark"]) {
    test(`signed-in layout · ${direction} ${theme}`, async ({ page }) => {
      await page.setViewportSize({ width: 900, height: 600 });
      await openBoard(page, "?server&update", direction, theme);
      await join(page);
      await expect(page.locator("tr[data-me]")).toHaveCount(1);
      for (const width of [900, 1200]) {
        await page.setViewportSize({ width, height: 600 });
        const overflow = await page.evaluate(() => {
          const nav = document.querySelector("nav")!;
          const elements = [document.documentElement, document.querySelector("main")!, document.querySelector("table")!.parentElement!];
          return { horizontal: elements.some(el => el.scrollWidth > el.clientWidth + 1), sidebar: nav.scrollHeight > nav.clientHeight + 1 };
        });
        expect(overflow).toEqual({ horizontal: false, sidebar: false });
      }
      if (process.env.T102_REVIEW_DIR) {
        await page.setViewportSize({ width: direction === "editorial" ? 1200 : 900, height: 900 });
        await page.evaluate(() => document.fonts.ready);
        await page.screenshot({ path: `${process.env.T102_REVIEW_DIR}/${direction}-${theme}.png`, animations: "disabled" });
      }
    });
  }
}
