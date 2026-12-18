import { expect, test, type Page } from "@playwright/test";
import { freezeClock } from "./clock";

async function openBoard(
  page: Page,
  query = "?server",
  direction = "editorial",
  theme = "light",
  language?: "zh-CN" | "en",
) {
  await freezeClock(page);
  await page.addInitScript(({ direction, theme, language }) => {
    localStorage.setItem(
      "tokenlens.settings.v1",
      JSON.stringify({ direction, theme, refreshSeconds: 0, ...(language ? { language } : {}) }),
    );
    localStorage.setItem("tokenlens.page.v1", JSON.stringify("leaderboard"));
    // Track operations and safe boolean flags without storing account data.
    const calls: string[] = [];
    let currentAlias: string | null = null;
    const membershipCalls: {
      joined: boolean;
      hasIdentity: boolean;
      hasProfileKey: boolean;
      hasProfile: boolean;
      hasExpectedAlias: boolean;
      hasShareTools: boolean;
      shareTools?: boolean;
    }[] = [];
    Object.assign(window, {
      boardCalls: calls,
      boardMembershipCalls: membershipCalls,
      boardPreviewOverride: null as null | { kind: "error"; error: { kind: string; status?: number } } | { kind: "profile"; profile: Record<string, unknown> },
      __TAURI_EVENT_PLUGIN_INTERNALS__: { unregisterListener() {} },
      __TAURI_INTERNALS__: {
        transformCallback: () => 0,
        invoke: async (command: string, args: Record<string, unknown>) => {
          if (command.startsWith("plugin:event|")) return 0;
          if (command.includes("leaderboard") || command === "open_github_profile") calls.push(command);
          if (command === "leaderboard_preview") {
            const override = (window as Window & {
              boardPreviewOverride?: null | { kind: "error"; error: { kind: string; status?: number } } | { kind: "profile"; profile: Record<string, unknown> };
            }).boardPreviewOverride;
            if (override?.kind === "error") throw override.error;
            if (override?.kind === "profile") return override.profile;
          }
          if (command === "set_leaderboard_joined") {
            const identity = args.identity as Record<string, unknown> | null | undefined;
            membershipCalls.push({
              joined: Boolean(args.joined),
              hasIdentity: identity !== null && identity !== undefined,
              hasProfileKey: Boolean(identity && Object.prototype.hasOwnProperty.call(identity, "profile")),
              hasProfile: Boolean(identity && identity.profile),
              hasExpectedAlias: currentAlias !== null && identity?.expectedAlias === currentAlias,
              hasShareTools: Boolean(identity && "shareTools" in identity && identity.shareTools !== undefined),
              shareTools: typeof identity?.shareTools === "boolean" ? identity.shareTools : undefined,
            });
            const mock = window as Window & { nextWriteError?: { kind: string; status: number } };
            const error = mock.nextWriteError;
            delete mock.nextWriteError;
            if (error) throw error;
          }
          const result = await (await import(new URL("/src/lib/mock.ts", location.href).href)).command(command, args);
          if (command === "leaderboard") {
            currentAlias = result.alias ?? result.me?.alias ?? null;
            const mock = window as Window & { nextReadWithoutTools?: boolean };
            if (mock.nextReadWithoutTools) {
              delete mock.nextReadWithoutTools;
              return { ...result, supportsToolUsage: undefined, shareTools: undefined };
            }
          }
          return result;
        },
      },
    });
  }, { direction, theme, language });
  await page.goto("/" + query);
  await expect(page.locator("header h1")).toHaveText(language === "en" ? "Leaderboard" : "排行榜");
}

const calls = (page: Page) => page.evaluate(() => (window as Window & { boardCalls?: string[] }).boardCalls ?? []);
const membershipCalls = (page: Page) =>
  page.evaluate(() => (window as Window & {
    boardMembershipCalls?: {
      joined: boolean;
      hasIdentity: boolean;
      hasProfileKey: boolean;
      hasProfile: boolean;
      hasExpectedAlias: boolean;
      hasShareTools: boolean;
      shareTools?: boolean;
    }[];
  }).boardMembershipCalls ?? []);
const button = (page: Page, name: string) => page.getByRole("button", { name, exact: true });
const join = async (page: Page) => {
  await button(page, "加入排行榜").click();
  await button(page, "确认加入").click();
};

const visibility = (page: Page, name: RegExp) => page.getByRole("dialog").getByRole("radio", { name });
const shareToolsSwitch = (page: Page) => page.getByRole("dialog").getByRole("switch", { name: "分享各工具用量" });
const publicId = "TLID-D7W0M3QJ0001";
const EXPECTED_TOOL_HEADERS = [
  "Claude Code", "Codex", "Antigravity", "DSH", "ZCode", "Qoder", "OpenCode", "Cursor", "其他",
];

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
  await button(page, "隐私设置").click();
  await expect(button(page, "保存")).toBeDisabled();
  await expect(page.getByRole("dialog")).toContainText("当前设置未变化");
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
  await button(page, "隐私设置").click();
  await expect(page.getByTestId("leaderboard-profile-current")).toContainText("octocat");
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
  await button(page, "隐私设置").click();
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
  await expect(page.locator("thead th")).toHaveCount(3);
  await join(page);
  await expect(page.locator("tr[data-me]")).toContainText("TL-");
  await expect(button(page, "隐私设置")).toHaveCount(0);
  await expect(button(page, "身份设置")).toHaveCount(0);
  await expect(button(page, "分享设置")).toHaveCount(0);
  await expect(page.getByTestId("leaderboard-tool-scroll-controls")).toHaveCount(0);
  expect(await calls(page)).not.toContain("leaderboard_preview");
  expect((await membershipCalls(page)).every((item) => !item.hasShareTools)).toBe(true);
});

test("a server with profiles but without tool usage shows only totals without bars or shareTools", async ({ page }) => {
  await openBoard(page, "?server&no-tool-usage");
  await expect(page.locator("thead th")).toHaveCount(3);
  await expect(page.locator('td[data-col="total"] div')).toHaveCount(0);
  await button(page, "加入排行榜").click();
  await expect(page.getByTestId("leaderboard-share-tools-control")).toHaveCount(0);
  await button(page, "确认加入").click();
  await expect(page.getByTestId("leaderboard-tool-sharing")).toHaveCount(0);
  await expect(button(page, "身份设置")).toHaveCount(0);
  await expect(button(page, "分享设置")).toHaveCount(0);
  await button(page, "隐私设置").click();
  const dialog = page.getByRole("dialog");
  await expect(dialog.getByTestId("leaderboard-identity-section")).toBeVisible();
  await expect(dialog.getByTestId("leaderboard-share-tools-control")).toHaveCount(0);
  await expect(dialog).toContainText("当前设置未变化");
  await expect(button(page, "保存")).toBeDisabled();
  await button(page, "取消").click();
  expect((await membershipCalls(page)).every((item) => !item.hasShareTools)).toBe(true);
});

test("a server with tool usage but without profiles shows only the sharing block and alias note", async ({ page }) => {
  await openBoard(page, "?server&tools-only");
  await button(page, "加入排行榜").click();
  const dialog = page.getByRole("dialog");
  await expect(dialog.getByRole("radio")).toHaveCount(0);
  await expect(dialog.getByTestId("leaderboard-share-tools-control")).toBeVisible();
  await button(page, "确认加入").click();

  const me = page.locator("tr[data-me]");
  const alias = (await me.locator('td[data-col="participant"]').innerText()).match(/TL-[A-Z0-9]+/)![0];
  await expect(button(page, "隐私设置")).toBeVisible();
  await expect(button(page, "身份设置")).toHaveCount(0);
  await expect(button(page, "分享设置")).toHaveCount(0);

  await button(page, "隐私设置").click();
  await expect(dialog.getByTestId("leaderboard-identity-section")).toHaveCount(0);
  await expect(dialog.getByRole("radio")).toHaveCount(0);
  await expect(dialog.getByTestId("leaderboard-share-tools-control")).toBeVisible();
  await expect(dialog).toContainText("新的随机代号");
  await expect(dialog).toContainText("当前设置未变化");
  await expect(button(page, "保存")).toBeDisabled();

  await shareToolsSwitch(page).click();
  await expect(button(page, "保存")).toBeEnabled();
  await button(page, "保存").click();

  await expect(page.getByTestId("leaderboard-tool-sharing")).toContainText("已分享");
  await expect(me).toContainText("TL-");
  await expect(me).not.toContainText(alias);
  expect(await calls(page)).not.toContain("leaderboard_preview");
  expect((await membershipCalls(page)).at(-1)).toEqual({
    joined: true,
    hasIdentity: true,
    hasProfileKey: false,
    hasProfile: false,
    hasExpectedAlias: true,
    hasShareTools: true,
    shareTools: true,
  });
});

test("nav uses two-character 排行, tool columns appear in order without bars, and shareTools toggles independently", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await openBoard(page);
  const navBtn = page.getByRole("navigation", { name: "主导航" }).getByRole("button", { name: "排行", exact: true });
  await expect(navBtn).toHaveAttribute("aria-current", "page");
  await expect(navBtn).toHaveText("排行");
  await expect(page.locator("header h1")).toHaveText("排行榜");

  // Exact column order and zero progress bars across every period.
  await expect(page.locator("thead th")).toHaveCount(12);
  const headers = await page.locator("thead th").evaluateAll((list) => list.map((el) => el.textContent?.trim() ?? ""));
  expect(headers.slice(3)).toEqual(EXPECTED_TOOL_HEADERS);
  for (const period of ["今日", "本周", "本月"]) {
    await page.getByRole("radio", { name: period }).click();
    await expect(page.getByTestId("leaderboard-rankings")).toContainText(period + "榜单");
    await expect(page.locator('td[data-col="total"] div')).toHaveCount(0);
  }
  await page.getByRole("radio", { name: "本周" }).click();

  // Distinguish unshared "—" from real zero "0".
  const unsharedRow = page.locator("tbody tr", { hasText: "Kite" });
  await expect(unsharedRow.locator('td[data-col="claude"]')).toHaveText("—");
  await expect(unsharedRow.locator('td[data-col="claude"]')).toHaveAttribute("data-tool-state", "hidden");
  const sharedRow = page.locator("tbody tr", { hasText: "river-lab" });
  await expect(sharedRow.locator('td[data-col="claude"]')).toHaveAttribute("data-tool-state", "value");
  await expect(sharedRow.locator('td[data-col="dsh"]')).toHaveText("0");
  await expect(sharedRow.locator('td[data-col="dsh"]')).toHaveAttribute("data-tool-state", "zero");

  // Join defaults shareTools to OFF with explicit notice; self row still displays own breakdown.
  await button(page, "加入排行榜").click();
  const dialog = page.getByRole("dialog");
  await expect(shareToolsSwitch(page)).toHaveAttribute("aria-checked", "false");
  await expect(dialog).toContainText("默认关闭");
  await button(page, "确认加入").click();

  const me = page.locator("tr[data-me]");
  await expect(me).toHaveCount(1);
  const alias = (await me.locator('td[data-col="participant"]').innerText()).match(/TL-[A-Z0-9]+/)![0];
  await expect(page.getByTestId("leaderboard-tool-sharing")).toContainText("仅自己可见");
  await expect(me.locator('td[data-col="claude"]')).toHaveAttribute("data-tool-state", "value");
  await expect(me.locator('td[data-col="antigravity"]')).toHaveText("0");
  await expect(me.locator('td[data-col="antigravity"]')).toHaveAttribute("data-tool-state", "zero");

  // Joined status card shows a single Privacy settings button plus Leave leaderboard.
  await expect(button(page, "隐私设置")).toBeVisible();
  await expect(button(page, "身份设置")).toHaveCount(0);
  await expect(button(page, "分享设置")).toHaveCount(0);

  // Edit ONLY shareTools while staying anonymous via Privacy settings:
  // No preview call; omit `profile`, send expectedAlias and receive a fresh alias.
  await button(page, "隐私设置").click();
  await expect(button(page, "保存")).toBeDisabled();
  await expect(dialog).toContainText("当前设置未变化");
  await shareToolsSwitch(page).click();
  await expect(shareToolsSwitch(page)).toHaveAttribute("aria-checked", "true");
  await expect(dialog).toContainText("新的随机代号");
  await expect(button(page, "保存")).toBeEnabled();
  await button(page, "保存").click();
  await expect(page.getByTestId("leaderboard-tool-sharing")).toContainText("已分享");
  await expect(me).toContainText("TL-");
  await expect(me).not.toContainText(alias);
  expect(await calls(page)).not.toContain("leaderboard_preview");

  // Switch to public via Privacy settings (requires preview, preserves shareTools),
  // then toggle ONLY shareTools off via Privacy settings while staying public (zero preview calls).
  await button(page, "隐私设置").click();
  await expect(dialog.getByTestId("leaderboard-share-tools-control")).toBeVisible();
  await visibility(page, /公开/).click();
  await expect(dialog).toContainText("octocat");
  await button(page, "保存").click();
  await expect(me).toContainText("octocat");
  await expect(page.getByTestId("leaderboard-tool-sharing")).toContainText("已分享");
  const previewCallsAfterPublish = (await calls(page)).filter((name) => name === "leaderboard_preview").length;

  await button(page, "隐私设置").click();
  await expect(dialog.getByTestId("leaderboard-profile-current")).toContainText("octocat");
  await expect(button(page, "更新资料")).toBeVisible();
  await expect(dialog).toContainText("当前设置未变化");
  await expect(button(page, "保存")).toBeDisabled();
  await shareToolsSwitch(page).click();
  await expect(dialog).toContainText("不会修改你已发布的公开身份或头像");
  await expect(button(page, "保存")).toBeEnabled();
  await button(page, "保存").click();
  await expect(page.getByTestId("leaderboard-tool-sharing")).toContainText("仅自己可见");
  await expect(me).toContainText("octocat");
  await expect(me.locator('td[data-col="claude"]')).toHaveAttribute("data-tool-state", "value");
  expect((await calls(page)).filter((name) => name === "leaderboard_preview")).toHaveLength(previewCallsAfterPublish);

  const writes = await membershipCalls(page);
  expect(writes).toEqual([
    { joined: true, hasIdentity: true, hasProfileKey: true, hasProfile: false, hasExpectedAlias: false, hasShareTools: true, shareTools: false },
    { joined: true, hasIdentity: true, hasProfileKey: false, hasProfile: false, hasExpectedAlias: true, hasShareTools: true, shareTools: true },
    { joined: true, hasIdentity: true, hasProfileKey: true, hasProfile: true, hasExpectedAlias: true, hasShareTools: false, shareTools: undefined },
    { joined: true, hasIdentity: true, hasProfileKey: false, hasProfile: false, hasExpectedAlias: true, hasShareTools: true, shareTools: false },
  ]);
});

test("saving identity and tool sharing together sends a single atomic request", async ({ page }) => {
  await openBoard(page, "?server&email-board&expired-preview");
  await join(page);
  const dialog = page.getByRole("dialog");
  const me = page.locator("tr[data-me]");
  await expect(page.getByTestId("leaderboard-tool-sharing")).toContainText("仅自己可见");

  // Anonymous -> public + shareTools ON in one save, surviving a 409 expired preview.
  await button(page, "隐私设置").click();
  await visibility(page, /公开/).click();
  const nickname = dialog.getByRole("textbox");
  await nickname.fill("Oak Leaf");
  await shareToolsSwitch(page).click();
  await expect(button(page, "保存")).toBeEnabled();
  await button(page, "保存").click();

  await expect(dialog.getByRole("alert")).toContainText("预览已过期");
  await expect(button(page, "保存")).toBeDisabled();
  await button(page, "重新预览").click();
  await expect(nickname).toHaveValue("Oak Leaf");
  await expect(shareToolsSwitch(page)).toHaveAttribute("aria-checked", "true");
  await expect(button(page, "保存")).toBeEnabled();
  await button(page, "保存").click();

  await expect(me).toContainText("Oak Leaf");
  await expect(page.getByTestId("leaderboard-tool-sharing")).toContainText("已分享");

  // Opening Privacy settings while public does not fetch preview until "更新资料" is clicked.
  const previewCountBefore = (await calls(page)).filter((name) => name === "leaderboard_preview").length;
  await button(page, "隐私设置").click();
  await expect(dialog.getByTestId("leaderboard-profile-current")).toContainText("Oak Leaf");
  await expect(button(page, "保存")).toBeDisabled();
  expect((await calls(page)).filter((name) => name === "leaderboard_preview")).toHaveLength(previewCountBefore);

  // Enter update flow: invalid nickname disables Save even when shareTools changes;
  // "保留现有身份" discards the draft and restores saving shareTools alone.
  await button(page, "更新资料").click();
  await expect(dialog.getByTestId("leaderboard-profile-preview")).toContainText("Oak Leaf");
  expect((await calls(page)).filter((name) => name === "leaderboard_preview")).toHaveLength(previewCountBefore + 1);
  await expect(dialog).toContainText("当前设置未变化");
  await expect(button(page, "保存")).toBeDisabled();
  await shareToolsSwitch(page).click();
  await nickname.fill("bad@example.test");
  await expect(button(page, "保存")).toBeDisabled();
  await button(page, "保留现有身份").click();
  await expect(dialog.getByTestId("leaderboard-profile-current")).toContainText("Oak Leaf");
  await expect(shareToolsSwitch(page)).toHaveAttribute("aria-checked", "false");
  await expect(button(page, "保存")).toBeEnabled();

  // Re-enter update flow (draft was discarded -> starts from "Oak Leaf" again) and save both nickname + shareTools OFF together.
  await button(page, "更新资料").click();
  await expect(dialog.getByRole("textbox")).toHaveValue("Oak Leaf");
  await dialog.getByRole("textbox").fill("Maple");
  await expect(button(page, "保存")).toBeEnabled();
  await button(page, "保存").click();
  await expect(me).toContainText("Maple");
  await expect(page.getByTestId("leaderboard-tool-sharing")).toContainText("仅自己可见");

  // Switch from public -> anonymous AND turn shareTools ON in one atomic save.
  await button(page, "隐私设置").click();
  await visibility(page, /匿名/).click();
  await shareToolsSwitch(page).click();
  await expect(dialog).toContainText("各工具分项");
  await expect(dialog).not.toContainText("当前已开启各工具用量分享");
  await button(page, "保存").click();
  await expect(me).toContainText("TL-");
  await expect(page.getByRole("main")).not.toContainText("Maple");
  await expect(page.getByTestId("leaderboard-tool-sharing")).toContainText("已分享");

  const writes = await membershipCalls(page);
  expect(writes).toEqual([
    { joined: true, hasIdentity: true, hasProfileKey: true, hasProfile: false, hasExpectedAlias: false, hasShareTools: true, shareTools: false },
    { joined: true, hasIdentity: true, hasProfileKey: true, hasProfile: true, hasExpectedAlias: true, hasShareTools: true, shareTools: true },
    { joined: true, hasIdentity: true, hasProfileKey: true, hasProfile: true, hasExpectedAlias: true, hasShareTools: true, shareTools: true },
    { joined: true, hasIdentity: true, hasProfileKey: true, hasProfile: true, hasExpectedAlias: true, hasShareTools: true, shareTools: false },
    { joined: true, hasIdentity: true, hasProfileKey: true, hasProfile: false, hasExpectedAlias: true, hasShareTools: true, shareTools: true },
  ]);
});

test("matching previews and visibility round trips save only sharing, even after discarding an expired edit", async ({ page }) => {
  await openBoard(page, "?server&email-board&board-lost-reply");
  const dialog = page.getByRole("dialog", { name: "隐私设置" });
  const status = page.getByTestId("leaderboard-status");
  await button(page, "加入排行榜").click();
  await visibility(page, /公开/).click();
  await page.getByRole("textbox").fill("Oak");
  await button(page, "确认加入").click();
  await expect(status).toContainText("Oak");

  await button(page, "隐私设置").click();
  const group = dialog.getByRole("radiogroup", { name: "榜单显示方式" });
  await group.getByRole("radio", { name: "匿名" }).click();
  await group.getByRole("radio", { name: "公开" }).click();
  await expect(dialog.getByTestId("leaderboard-profile-current")).toContainText("Oak");
  await expect(button(page, "保存")).toBeDisabled();
  expect((await calls(page)).filter(name => name === "leaderboard_preview")).toHaveLength(1);
  await button(page, "更新资料").click();
  await expect(dialog.getByRole("textbox")).toHaveValue("Oak");
  await shareToolsSwitch(page).click();
  await expect(dialog).toContainText("不会修改你已发布的公开身份或头像");
  await button(page, "保存").click();
  await expect(status).toContainText("已分享");
  await expect(page.getByRole("alert")).toHaveCount(0);

  await button(page, "隐私设置").click();
  await shareToolsSwitch(page).click();
  await button(page, "更新资料").click();
  await dialog.getByRole("textbox").fill("Maple");
  await page.evaluate(() => { Object.assign(window, { nextWriteError: { kind: "server", status: 409 } }); });
  await button(page, "保存").click();
  await expect(dialog.getByRole("alert")).toContainText("预览已过期");
  await expect(button(page, "保存")).toBeDisabled();
  await button(page, "保留现有身份").click();
  await expect(dialog.getByTestId("leaderboard-profile-current")).toContainText("Oak");
  await button(page, "保存").click();
  await expect(status).toContainText("仅自己可见");
  await expect(status).toContainText("Oak");
  await expect(page.getByRole("alert")).toHaveCount(0);
  expect((await membershipCalls(page)).slice(1)).toEqual([
    { joined: true, hasIdentity: true, hasProfileKey: false, hasProfile: false, hasExpectedAlias: true, hasShareTools: true, shareTools: true },
    { joined: true, hasIdentity: true, hasProfileKey: true, hasProfile: true, hasExpectedAlias: true, hasShareTools: true, shareTools: false },
    { joined: true, hasIdentity: true, hasProfileKey: false, hasProfile: false, hasExpectedAlias: true, hasShareTools: true, shareTools: false },
  ]);
});

test("a lost combined edit needs explicit confirmation of sharing off, not just the new profile", async ({ page }) => {
  await openBoard(page, "?server&empty-board&board-lost-reply");
  await button(page, "加入排行榜").click();
  await shareToolsSwitch(page).click();
  await button(page, "确认加入").click();
  await expect(page.getByTestId("leaderboard-status")).toContainText("已分享");
  await button(page, "隐私设置").click();
  await visibility(page, /公开/).click();
  await expect(page.getByRole("dialog")).toContainText("octocat");
  await shareToolsSwitch(page).click();
  // A response with the legacy capabilities cannot confirm that the opt-out was stored.
  await page.evaluate(() => { Object.assign(window, { nextReadWithoutTools: true }); });
  await button(page, "保存").click();
  await expect(page.getByTestId("leaderboard-status")).toContainText("octocat");
  await expect(page.getByRole("alert")).toContainText("暂时无法确认");
  await button(page, "刷新").click();
  await expect(page.getByTestId("leaderboard-status")).toContainText("仅自己可见");
  await expect(page.getByRole("alert")).toHaveCount(0);
  expect(await membershipCalls(page)).toHaveLength(2);
});

test("sharing-only errors keep the dialog on a shared space and request sign-in on expiry", async ({ page }) => {
  await openBoard(page);
  await join(page);
  await button(page, "隐私设置").click();
  await shareToolsSwitch(page).click();
  await page.evaluate(() => { Object.assign(window, { nextWriteError: { kind: "forbidden", status: 403 } }); });
  await button(page, "保存").click();
  await expect(page.getByRole("dialog").getByRole("alert")).toContainText("共用的空间无法参榜");
  await expect(shareToolsSwitch(page)).toBeChecked();

  await page.evaluate(() => { Object.assign(window, { nextWriteError: { kind: "unauthorized", status: 401 } }); });
  await button(page, "保存").click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(page.getByTestId("leaderboard-not-signed-in")).toBeVisible();
  await expect(button(page, "重新登录")).toBeVisible();
  expect((await membershipCalls(page)).slice(1).map(call => call.hasProfileKey)).toEqual([false, false]);
});

test("toggling tool sharing after changing login method or preview failure never mutates published profile", async ({ page }) => {
  await openBoard(page, "?server&board-lost-reply");
  await button(page, "加入排行榜").click();
  const dialog = page.getByRole("dialog");
  await visibility(page, /公开/).click();
  await expect(dialog).toContainText("octocat");
  await shareToolsSwitch(page).click();
  await button(page, "确认加入").click();

  const me = page.locator("tr[data-me]");
  await expect(me).toContainText("octocat");
  await expect(page.getByTestId("leaderboard-tool-sharing")).toContainText("已分享");
  const previewCountBefore = (await calls(page)).filter((name) => name === "leaderboard_preview").length;

  // Simulate switching login method so preview now fails (422 profile unavailable).
  await page.evaluate(() => {
    Object.assign(window, { boardPreviewOverride: { kind: "error", error: { kind: "bad_request", status: 422 } } });
  });

  // Opening Privacy settings in public mode does NOT request preview.
  // Turning off shareTools still works with omitted `profile`, zero preview calls, and confirmed lost reply.
  await button(page, "隐私设置").click();
  await expect(dialog.getByTestId("leaderboard-profile-current")).toContainText("octocat");
  await expect(button(page, "保存")).toBeDisabled();
  await shareToolsSwitch(page).click();
  await expect(dialog).toContainText("不会修改你已发布的公开身份或头像");
  await expect(button(page, "保存")).toBeEnabled();
  await button(page, "保存").click();
  await expect(page.getByTestId("leaderboard-tool-sharing")).toContainText("仅自己可见");
  await expect(me).toContainText("octocat");
  await expect(me).toContainText(publicId);
  await expect(page.getByRole("alert")).toHaveCount(0);
  expect((await calls(page)).filter((name) => name === "leaderboard_preview")).toHaveLength(previewCountBefore);

  // Entering "更新资料" with a failing preview disables Save even if shareTools was toggled;
  // clicking "保留现有身份" lets the user exit update mode and save shareTools alone.
  await button(page, "隐私设置").click();
  await shareToolsSwitch(page).click();
  await button(page, "更新资料").click();
  await expect(dialog.getByRole("alert")).toContainText("没有可公开的名称");
  await expect(button(page, "保存")).toBeDisabled();
  await button(page, "保留现有身份").click();
  await expect(dialog.getByTestId("leaderboard-profile-current")).toContainText("octocat");
  await expect(button(page, "保存")).toBeEnabled();
  await button(page, "保存").click();
  await expect(page.getByTestId("leaderboard-tool-sharing")).toContainText("已分享");
  await expect(me).toContainText("octocat");

  // Simulate switching login method to Google so preview returns a different provider.
  await page.evaluate((id) => {
    Object.assign(window, {
      boardPreviewOverride: {
        kind: "profile",
        profile: { publicId: id, provider: "google", displayName: "G User", avatar: null },
      },
    });
  }, publicId);

  const previewCountBeforeShareOnly = (await calls(page)).filter((name) => name === "leaderboard_preview").length;
  // Turning sharing off without clicking "更新资料" never fetches a preview or replaces GitHub with Google.
  await button(page, "隐私设置").click();
  await shareToolsSwitch(page).click();
  await button(page, "保存").click();
  await expect(page.getByTestId("leaderboard-tool-sharing")).toContainText("仅自己可见");
  await expect(me).toContainText("octocat");
  await expect(me).not.toContainText("G User");
  expect((await calls(page)).filter((name) => name === "leaderboard_preview")).toHaveLength(previewCountBeforeShareOnly);

  // Only explicit "更新资料" preview and confirmation replaces the published profile.
  await button(page, "隐私设置").click();
  await button(page, "更新资料").click();
  await expect(dialog).toContainText("G User");
  await expect(dialog).toContainText("仅在你确认保存上方预览后才会替换原身份");
  await button(page, "取消").click();
  await expect(me).toContainText("octocat");

  await button(page, "隐私设置").click();
  await button(page, "更新资料").click();
  await expect(dialog).toContainText("G User");
  await button(page, "保存").click();
  await expect(me).toContainText("G User");
  await expect(page.getByTestId("leaderboard-tool-sharing")).toContainText("仅自己可见");

  const writes = await membershipCalls(page);
  expect(writes).toEqual([
    { joined: true, hasIdentity: true, hasProfileKey: true, hasProfile: true, hasExpectedAlias: false, hasShareTools: true, shareTools: true },
    { joined: true, hasIdentity: true, hasProfileKey: false, hasProfile: false, hasExpectedAlias: true, hasShareTools: true, shareTools: false },
    { joined: true, hasIdentity: true, hasProfileKey: false, hasProfile: false, hasExpectedAlias: true, hasShareTools: true, shareTools: true },
    { joined: true, hasIdentity: true, hasProfileKey: false, hasProfile: false, hasExpectedAlias: true, hasShareTools: true, shareTools: false },
    { joined: true, hasIdentity: true, hasProfileKey: true, hasProfile: true, hasExpectedAlias: true, hasShareTools: false, shareTools: undefined },
  ]);
});

test("anonymous user blocked by preview failure can switch back to anonymous and save sharing only", async ({ page }) => {
  await openBoard(page, "?server&profile-unavailable");
  await join(page);
  const dialog = page.getByRole("dialog");

  await button(page, "隐私设置").click();
  await shareToolsSwitch(page).click();
  await visibility(page, /公开/).click();
  await expect(dialog.getByRole("alert")).toContainText("没有可公开的名称");
  await expect(button(page, "保存")).toBeDisabled();

  await visibility(page, /匿名/).click();
  await expect(button(page, "保存")).toBeEnabled();
  await expect(dialog).toContainText("新的随机代号");
  await button(page, "保存").click();
  await expect(page.getByTestId("leaderboard-tool-sharing")).toContainText("已分享");
  expect((await membershipCalls(page)).at(-1)).toEqual({
    joined: true,
    hasIdentity: true,
    hasProfileKey: false,
    hasProfile: false,
    hasExpectedAlias: true,
    hasShareTools: true,
    shareTools: true,
  });
});

test("switching back to anonymous describes per-tool sharing scope accurately in zh-CN", async ({ page }) => {
  await openBoard(page);
  await button(page, "加入排行榜").click();
  const dialog = page.getByRole("dialog");
  await visibility(page, /公开/).click();
  await expect(dialog).toContainText("octocat");
  await shareToolsSwitch(page).click();
  await button(page, "确认加入").click();

  // With shareTools ON, zh-CN switch-to-anonymous must not claim totals-only visibility or mention 分享设置.
  await button(page, "隐私设置").click();
  await visibility(page, /匿名/).click();
  await expect(dialog).not.toContainText("只能看到新代号、名次和总用量");
  await expect(dialog).toContainText("各工具分项");
  await expect(dialog).not.toContainText("分享设置");

  // Turning shareTools OFF in the same dialog dynamically updates the anonymous visibility note.
  await shareToolsSwitch(page).click();
  await expect(dialog).toContainText("只能看到新代号、名次和总用量");
  await button(page, "取消").click();
});

test("switching back to anonymous describes per-tool sharing scope accurately in English", async ({ page }) => {
  await openBoard(page, "?server", "editorial", "light", "en");
  const dialog = page.getByRole("dialog");
  await button(page, "Join leaderboard").click();
  await visibility(page, /Public/).click();
  await expect(dialog).toContainText("octocat");
  await button(page, "Confirm and join").click();

  // Drafting an opt-in does not mean usage has already been shared.
  await button(page, "Privacy settings").click();
  await expect(dialog.getByRole("radiogroup", { name: "Leaderboard identity" })).toBeVisible();
  await visibility(page, /Anonymous/).click();
  await dialog.getByRole("switch", { name: "Share per-tool usage" }).click();
  await expect(dialog).not.toContainText("only see your new alias, rank and token totals");
  await expect(dialog).toContainText("total tokens, and per-tool usage");
  await expect(dialog).not.toContainText("will still see your new alias");
  await expect(dialog).not.toContainText("Sharing settings");
  expect(await page.evaluate(() => /[\p{Script=Han}]/u.test(document.body.innerText))).toBe(false);

  // Turning shareTools OFF in the same dialog updates the note to totals-only.
  await dialog.getByRole("switch", { name: "Share per-tool usage" }).click();
  await expect(dialog).toContainText("only see your new alias, rank and token totals");
  await button(page, "Cancel").click();
});

test("me ranked outside top 50 sees all nine tool columns without altering top-50 cap or counts", async ({ page }) => {
  await page.setViewportSize({ width: 1200, height: 800 });
  await openBoard(page, "?server&outside-top");
  await expect(page.locator("tbody tr")).toHaveCount(50);
  await expect(page.getByTestId("leaderboard-rankings")).toContainText("55 人上榜 · 展示前 50 人");
  await expect(page.getByTestId("leaderboard-me-outside-top")).toHaveCount(0);

  await join(page);

  await expect(page.getByTestId("leaderboard-rankings")).toContainText("56 人上榜 · 展示前 50 人");
  await expect(page.locator("tbody tr")).toHaveCount(50);
  const topRanks = await page.locator("tbody tr").evaluateAll((list) => list.map((row) => Number(row.getAttribute("data-rank"))));
  expect(topRanks[0]).toBe(1);
  expect(topRanks[49]).toBe(50);
  await expect(page.locator("tbody tr[data-me]")).toHaveCount(0);

  const status = page.getByTestId("leaderboard-status");
  await expect(status).toContainText("第 56 名");
  await expect(status).toContainText("未列入前 50 行");

  const outsideRow = page.locator('tfoot[data-testid="leaderboard-me-outside-top"] tr[data-me="true"][data-outside-top="true"]');
  await expect(outsideRow).toHaveCount(1);
  await expect(outsideRow).toHaveAttribute("data-rank", "56");
  await expect(outsideRow.locator('td[data-col="participant"]')).toContainText("我");

  const toolStates = await outsideRow.locator("td[data-tool-state]").evaluateAll((cells) =>
    cells.map((cell) => ({ col: cell.getAttribute("data-col"), state: cell.getAttribute("data-tool-state") })),
  );
  expect(toolStates).toHaveLength(9);
  expect(toolStates.every((item) => item.state === "value" || item.state === "zero")).toBe(true);
  expect(toolStates.some((item) => item.state === "value")).toBe(true);
  expect(toolStates.some((item) => item.state === "zero")).toBe(true);

  // Horizontal scroll keeps the appended self row aligned with the top-50 sticky columns.
  const scroller = page.getByTestId("leaderboard-table-scroll");
  await scroller.focus();
  await page.keyboard.press("End");
  await expect.poll(() => scroller.evaluate((el) => el.scrollWidth - el.clientWidth - el.scrollLeft)).toBeLessThanOrEqual(2);
  const aligned = await page.evaluate(() => {
    const topTotal = document.querySelector<HTMLElement>('tbody tr td[data-col="total"]')!.getBoundingClientRect();
    const outTotal = document.querySelector<HTMLElement>('tfoot tr td[data-col="total"]')!.getBoundingClientRect();
    const topOther = document.querySelector<HTMLElement>('tbody tr td[data-col="other"]')!.getBoundingClientRect();
    const outOther = document.querySelector<HTMLElement>('tfoot tr td[data-col="other"]')!.getBoundingClientRect();
    return {
      totalDelta: Math.abs(topTotal.x - outTotal.x),
      otherDelta: Math.abs(topOther.x - outOther.x),
    };
  });
  expect(aligned.totalDelta).toBeLessThanOrEqual(1);
  expect(aligned.otherDelta).toBeLessThanOrEqual(1);
});

test("tabbing to tool number buttons after horizontal scroll at 900px scrolls them clear of sticky columns", async ({ page, browserName }) => {
  // On macOS WebKit the keyboard navigation preference determines whether
  // Tab or Option+Tab visits buttons. Probe it before loading the dashboard.
  let tab = "Tab";
  if (browserName === "webkit" && process.platform === "darwin") {
    await page.setContent('<button id="a">A</button><button id="b">B</button>');
    await page.focus("#a");
    await page.keyboard.press("Tab");
    if (!(await page.locator("#b").evaluate(el => document.activeElement === el))) tab = "Alt+Tab";
  }
  await page.setViewportSize({ width: 900, height: 800 });
  await openBoard(page);
  await join(page);
  await expect(page.locator("tr[data-me]")).toHaveCount(1);

  const scroller = page.getByTestId("leaderboard-table-scroll");
  await scroller.focus();
  await page.keyboard.press("End");
  await expect.poll(() => scroller.evaluate((el) => el.scrollWidth - el.clientWidth - el.scrollLeft)).toBeLessThanOrEqual(2);

  // Focus row 1's sticky total button, then Tab across every tool number button on row 1.
  const firstRow = page.locator("tbody tr").first();
  const totalBtn = firstRow.locator('td[data-col="total"] button');
  await totalBtn.focus();

  const expectedToolCols = await firstRow.locator("td[data-tool-state='value'] button").evaluateAll((buttons) =>
    buttons.map((btn) => btn.closest("td")?.getAttribute("data-col") ?? ""),
  );
  expect(expectedToolCols.length).toBeGreaterThanOrEqual(4);

  const assertFocusedToolVisible = async (expectedCol: string) => {
    const geom = await page.evaluate(() => {
      const active = document.activeElement as HTMLElement | null;
      const cell = active?.closest<HTMLElement>("td");
      const scrollerEl = document.querySelector<HTMLElement>('[data-testid="leaderboard-table-scroll"]')!;
      const totalHeader = scrollerEl.querySelector<HTMLElement>('th[data-col="total"]')!;
      const activeRect = active?.getBoundingClientRect();
      const scrollerRect = scrollerEl.getBoundingClientRect();
      const totalRect = totalHeader.getBoundingClientRect();
      return {
        col: cell?.getAttribute("data-col") ?? null,
        activeLeft: activeRect?.left ?? -1,
        activeRight: activeRect?.right ?? -1,
        stickyRight: totalRect.right,
        scrollerRight: scrollerRect.right,
        scrollLeft: scrollerEl.scrollLeft,
      };
    });
    expect(geom.col).toBe(expectedCol);
    expect(geom.activeLeft).toBeGreaterThanOrEqual(geom.stickyRight - 0.5);
    expect(geom.activeRight).toBeLessThanOrEqual(geom.scrollerRight + 0.5);
  };

  for (const col of expectedToolCols) {
    await page.keyboard.press(tab);
    await assertFocusedToolVisible(col);
  }

  // Shift+Tab backwards through the same tool buttons must also keep every button clear of sticky columns.
  for (let i = expectedToolCols.length - 2; i >= 0; i--) {
    await page.keyboard.press(`Shift+${tab}`);
    await assertFocusedToolVisible(expectedToolCols[i]!);
  }
});

async function openExactBoard(page: Page, direction: string, legacy = false) {
  await page.setViewportSize({ width: 900, height: 700 });
  await freezeClock(page);
  await page.addInitScript(direction => {
    localStorage.setItem("tokenlens.settings.v1", JSON.stringify({ exactNumbers: true, direction }));
    localStorage.setItem("tokenlens.page.v1", JSON.stringify("leaderboard"));
    Object.assign(window, { __TAURI_EVENT_PLUGIN_INTERNALS__: { unregisterListener() {} }, __TAURI_INTERNALS__: {
      transformCallback: () => 0,
      invoke: async (command: string, args: Record<string, unknown>) => {
        if (command.startsWith("plugin:event|")) return 0;
        const result = await (await import(new URL("/src/lib/mock.ts", location.href).href)).command(command, args);
        if (command !== "leaderboard") return result;
        const totalTokens = Number.MAX_SAFE_INTEGER;
        const zero = { claude: 0, codex: 0, antigravity: 0, dsh: 0, zcode: 0, qoder: 0, opencode: 0, cursor: 0, other: 0 };
        // A tie spans the cutoff. The maximum in the last column occurs only in tfoot.
        const entries = Array.from({ length: 50 }, (_, i) => ({
          rank: 1, alias: "TL-TOP" + i, isMe: false, totalTokens, toolTokens: { ...zero, claude: totalTokens },
        }));
        const me = { rank: 1, alias: "TL-SELF", isMe: true, totalTokens, toolTokens: { ...zero, other: totalTokens } };
        if (!result.supportsToolUsage) {
          // Isolate the footer's contribution to sizing on the second period.
          const top = entries.map(({ rank, alias, isMe }) => ({
            rank, alias, isMe, totalTokens: args.period === "today" ? 1 : totalTokens,
          }));
          return { ...result, joined: true, alias: me.alias, entries: top, me: { ...me, toolTokens: undefined }, participantCount: 51 };
        }
        return { ...result, joined: true, alias: me.alias, entries, me, participantCount: 51 };
      },
    } });
  }, direction);
  await page.goto(legacy ? "/?server&no-tool-usage" : "/?server");
  await expect(page.locator("tbody tr")).toHaveCount(50);
}

async function expectExactFit(page: Page, section: string, key: string) {
  const cell = page.locator(`${section} td[data-col="${key}"]`).first();
  await expect(cell).toHaveText("9,007,199,254,740,991");
  expect(await cell.evaluate(el => {
    const box = el.getBoundingClientRect();
    const num = el.querySelector(".num")!.getBoundingClientRect();
    return num.left >= box.left && num.right <= box.right + 1 && el.scrollWidth <= el.clientWidth + 1;
  }), `${section} ${key}`).toBe(true);
}

test("long exact totals and independent tool maxima in the top 50 and footer fit at 900px", async ({ page }) => {
  await openExactBoard(page, "graphite");
  for (const [section, key] of [["tbody", "total"], ["tbody", "claude"], ["tfoot", "total"], ["tfoot", "other"]] as const) {
    await expectExactFit(page, section, key);
  }
});

for (const direction of ["editorial", "graphite", "paper"]) {
  test(`legacy exact totals fit the top 50 and footer at 900px · ${direction}`, async ({ page }) => {
    await openExactBoard(page, direction, true);
    await expect(page.locator("thead th")).toHaveCount(3);
    await expectExactFit(page, "tbody", "total");
    await page.getByRole("radio", { name: "今日" }).click();
    await expect(page.locator('tbody td[data-col="total"]').first()).toHaveText("1");
    await expect(page.locator("tbody tr")).toHaveCount(50);
    await expect(page.locator("tfoot tr[data-me]")).toHaveCount(1);
    await expectExactFit(page, "tfoot", "total");
  });
}

test("horizontal scroll controls, keyboard scrolling, and sticky first three columns work at 900px and 1440px", async ({ page }) => {
  await openBoard(page);
  await join(page);
  await expect(page.locator("tr[data-me]")).toHaveCount(1);

  for (const width of [900, 1440]) {
    await page.setViewportSize({ width, height: 800 });
    const scroller = page.getByTestId("leaderboard-table-scroll");
    const controls = page.getByTestId("leaderboard-tool-scroll-controls");
    const leftBtn = controls.getByRole("button", { name: "向左滚动各工具列" });
    const rightBtn = controls.getByRole("button", { name: "向右滚动各工具列" });

    await expect(controls).toBeVisible();
    await scroller.evaluate((el) => { el.scrollLeft = 0; });
    await expect(leftBtn).toBeDisabled();
    await expect(rightBtn).toBeEnabled();

    const beforeBoxes = await page.evaluate(() => {
      const row = document.querySelector<HTMLElement>("tbody tr")!;
      const rank = row.querySelector<HTMLElement>('td[data-col="rank"]')!.getBoundingClientRect();
      const user = row.querySelector<HTMLElement>('td[data-col="participant"]')!.getBoundingClientRect();
      const total = row.querySelector<HTMLElement>('td[data-col="total"]')!.getBoundingClientRect();
      return { rankX: rank.x, userX: user.x, totalX: total.x, rankRight: rank.right, userRight: user.right };
    });
    expect(Math.abs(beforeBoxes.rankRight - beforeBoxes.userX)).toBeLessThanOrEqual(1);
    expect(Math.abs(beforeBoxes.userRight - beforeBoxes.totalX)).toBeLessThanOrEqual(1);

    // Click right scroll button and confirm scroll advances cleanly.
    await rightBtn.click();
    await expect.poll(() => scroller.evaluate((el) => el.scrollLeft)).toBeGreaterThan(0);
    await expect(leftBtn).toBeEnabled();

    // Keyboard End jumps to the far right, ArrowLeft steps back, Home returns to the start.
    await scroller.focus();
    await page.keyboard.press("End");
    await expect.poll(() => scroller.evaluate((el) => el.scrollWidth - el.clientWidth - el.scrollLeft)).toBeLessThanOrEqual(2);
    await expect(rightBtn).toBeDisabled();

    // Verify first three columns remained pinned at the exact same x coordinates and never overlap.
    const afterBoxes = await page.evaluate(() => {
      const row = document.querySelector<HTMLElement>("tbody tr")!;
      const rank = row.querySelector<HTMLElement>('td[data-col="rank"]')!.getBoundingClientRect();
      const user = row.querySelector<HTMLElement>('td[data-col="participant"]')!.getBoundingClientRect();
      const total = row.querySelector<HTMLElement>('td[data-col="total"]')!.getBoundingClientRect();
      const other = row.querySelector<HTMLElement>('td[data-col="other"]')!.getBoundingClientRect();
      const root = document.documentElement;
      const main = document.querySelector("main")!;
      const card = document.querySelector('[data-testid="leaderboard-rankings"]')!;
      return {
        rankX: rank.x, userX: user.x, totalX: total.x, totalRight: total.right, otherLeft: other.left,
        outerOverflow: [root, main, card].some((el) => el.scrollWidth > el.clientWidth + 1),
      };
    });
    expect(Math.abs(afterBoxes.rankX - beforeBoxes.rankX)).toBeLessThanOrEqual(1);
    expect(Math.abs(afterBoxes.userX - beforeBoxes.userX)).toBeLessThanOrEqual(1);
    expect(Math.abs(afterBoxes.totalX - beforeBoxes.totalX)).toBeLessThanOrEqual(1);
    expect(afterBoxes.otherLeft).toBeGreaterThanOrEqual(afterBoxes.totalRight - 1);
    expect(afterBoxes.outerOverflow).toBe(false);

    const endScroll = await scroller.evaluate((el) => el.scrollLeft);
    await page.keyboard.press("ArrowLeft");
    await expect.poll(() => scroller.evaluate((el) => el.scrollLeft)).toBeLessThan(endScroll);
    await page.keyboard.press("ArrowRight");
    await expect.poll(() => scroller.evaluate((el) => el.scrollWidth - el.clientWidth - el.scrollLeft)).toBeLessThanOrEqual(2);
    await page.keyboard.press("Home");
    await expect.poll(() => scroller.evaluate((el) => el.scrollLeft)).toBeLessThanOrEqual(1);
    await expect(leftBtn).toBeDisabled();
  }
});

test("English leaderboard renders tool columns, scroll controls, and sharing toggle without CJK leakage", async ({ page }) => {
  await freezeClock(page);
  await page.setViewportSize({ width: 900, height: 800 });
  await page.addInitScript(() => {
    localStorage.setItem("tokenlens.settings.v1", JSON.stringify({ direction: "editorial", theme: "light", language: "en", refreshSeconds: 0 }));
    localStorage.setItem("tokenlens.page.v1", JSON.stringify("leaderboard"));
  });
  await page.goto("/?server");
  await expect(page.locator("header h1")).toHaveText("Leaderboard");
  await expect(page.getByRole("navigation").getByRole("button", { name: "Leaderboard", exact: true })).toHaveAttribute("aria-current", "page");
  await expect(page.locator("thead th")).toHaveCount(12);
  const headers = await page.locator("thead th").evaluateAll((list) => list.map((el) => el.textContent?.trim() ?? ""));
  expect(headers.slice(3)).toEqual([
    "Claude Code", "Codex", "Antigravity", "DSH", "ZCode", "Qoder", "OpenCode", "Cursor", "Other",
  ]);
  await button(page, "Join leaderboard").click();
  const dialog = page.getByRole("dialog");
  await expect(dialog.getByRole("switch", { name: "Share per-tool usage" })).toHaveAttribute("aria-checked", "false");
  const hasCjk = await page.evaluate(() => /[\p{Script=Han}]/u.test(document.body.innerText));
  expect(hasCjk).toBe(false);
  await button(page, "Confirm and join").click();
  await expect(page.getByTestId("leaderboard-tool-sharing")).toContainText("Private to you");
  await expect(button(page, "Privacy settings")).toBeVisible();
  await expect(button(page, "Identity settings")).toHaveCount(0);
  await expect(button(page, "Sharing settings")).toHaveCount(0);
  await button(page, "Privacy settings").click();
  await expect(dialog).toContainText("Current settings are unchanged.");
  await expect(button(page, "Save")).toBeDisabled();
  expect(await page.evaluate(() => /[\p{Script=Han}]/u.test(document.body.innerText))).toBe(false);
  await button(page, "Cancel").click();
  const outerOverflow = await page.evaluate(() =>
    [document.documentElement, document.querySelector("main")!, document.querySelector('[data-testid="leaderboard-status"]')!]
      .some((el) => el.scrollWidth > el.clientWidth + 1),
  );
  expect(outerOverflow).toBe(false);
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
    scores.add(await me.locator('td[data-col="total"]').innerText());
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
      for (const width of [900, 1200, 1440]) {
        await page.setViewportSize({ width, height: 600 });
        const layout = await page.evaluate(() => {
          const nav = document.querySelector("nav")!;
          const outer = [
            document.documentElement,
            document.querySelector("main")!,
            document.querySelector('[data-testid="leaderboard-status"]')!,
            document.querySelector('[data-testid="leaderboard-rankings"]')!,
          ];
          const scroller = document.querySelector<HTMLElement>('[data-testid="leaderboard-table-scroll"]')!;
          const firstRow = document.querySelector<HTMLElement>("tbody tr")!;
          const rank = firstRow.querySelector<HTMLElement>('td[data-col="rank"]')!.getBoundingClientRect();
          const user = firstRow.querySelector<HTMLElement>('td[data-col="participant"]')!.getBoundingClientRect();
          const total = firstRow.querySelector<HTMLElement>('td[data-col="total"]')!.getBoundingClientRect();
          return {
            outerHorizontal: outer.some((el) => el.scrollWidth > el.clientWidth + 1),
            sidebar: nav.scrollHeight > nav.clientHeight + 1,
            tableScrollable: scroller.scrollWidth > scroller.clientWidth,
            stickyOverlap: rank.right > user.left + 1 || user.right > total.left + 1,
          };
        });
        expect(layout).toEqual({
          outerHorizontal: false,
          sidebar: false,
          tableScrollable: true,
          stickyOverlap: false,
        });
      }
      if (process.env.T105_REVIEW_DIR) {
        await page.mouse.move(0, 0);
        for (const width of [900, 1440]) {
          await page.setViewportSize({ width, height: 900 });
          const scroller = page.getByTestId("leaderboard-table-scroll");
          await scroller.evaluate((el) => { el.scrollLeft = 0; });
          await page.evaluate(() => document.fonts.ready);
          await page.screenshot({
            path: `${process.env.T105_REVIEW_DIR}/${direction}-${theme}-${width}-before.png`,
            animations: "disabled",
          });
          await scroller.evaluate((el) => { el.scrollLeft = el.scrollWidth - el.clientWidth; });
          await page.evaluate(() => new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
          await page.screenshot({
            path: `${process.env.T105_REVIEW_DIR}/${direction}-${theme}-${width}-after.png`,
            animations: "disabled",
          });
        }
      }
    });
  }
}

for (const direction of ["editorial", "graphite", "paper"]) {
  for (const theme of ["light", "dark"]) {
    test(`privacy settings dialog fits 900x640 and 1440x900 without overflow · ${direction} ${theme}`, async ({ page }) => {
      await openBoard(page, "?server&email-board", direction, theme);
      await button(page, "加入排行榜").click();
      await visibility(page, /公开/).click();
      const dialog = page.getByRole("dialog");
      await dialog.getByRole("textbox").fill("Green Tea");
      await button(page, "确认加入").click();
      await expect(page.locator("tr[data-me]")).toContainText("Green Tea");

      await button(page, "隐私设置").click();
      await expect(dialog.getByTestId("leaderboard-profile-current")).toContainText("Green Tea");
      await button(page, "更新资料").click();
      await expect(dialog.getByRole("textbox")).toHaveValue("Green Tea");
      await expect(dialog.getByTestId("leaderboard-share-tools-control")).toBeVisible();

      for (const size of [{ width: 900, height: 640 }, { width: 1440, height: 900 }]) {
        await page.setViewportSize(size);
        const geom = await page.evaluate(() => {
          const dlg = document.querySelector<HTMLElement>('[role="dialog"]')!;
          const scroller = dlg.querySelector<HTMLElement>("form .overflow-y-auto")!;
          const status = document.querySelector<HTMLElement>('[data-testid="leaderboard-status"]')!;
          const saveBtn = Array.from(dlg.querySelectorAll("button")).find((btn) => btn.textContent?.trim() === "保存")!;
          const cancelBtn = Array.from(dlg.querySelectorAll("button")).find((btn) => btn.textContent?.trim() === "取消")!;
          const d = dlg.getBoundingClientRect();
          const footer = [saveBtn, cancelBtn];
          const before = footer.map(btn => btn.getBoundingClientRect().top);
          scroller.scrollTop = scroller.scrollHeight;
          const fits = (btn: HTMLElement, box: DOMRect) => {
            const r = btn.getBoundingClientRect();
            return r.left >= box.left - 1 && r.right <= box.right + 1 &&
              r.top >= box.top - 1 && r.bottom <= box.bottom + 1 && r.bottom <= innerHeight + 1;
          };
          const actions = Array.from(status.querySelectorAll("header button")) as HTMLButtonElement[];
          return {
            inViewport: d.top >= -1 && d.left >= -1 && d.bottom <= window.innerHeight + 1 && d.right <= window.innerWidth + 1,
            noHorizOverflow: [dlg, scroller, status].every(el => el.scrollWidth <= el.clientWidth + 1),
            actionsVisible: actions.length === 2 && actions.every(btn => fits(btn, status.getBoundingClientRect())),
            footerVisible: footer.every((btn, i) => fits(btn, d) && Math.abs(btn.getBoundingClientRect().top - before[i]!) <= 1),
          };
        });
        expect(geom, `${direction} ${theme} ${size.width}x${size.height}`).toEqual({
          inViewport: true,
          noHorizOverflow: true,
          actionsVisible: true,
          footerVisible: true,
        });
      }
      await button(page, "取消").click();
    });
  }
}
