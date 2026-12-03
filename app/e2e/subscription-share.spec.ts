import { expect, type Page, test } from "@playwright/test";
import { mkdirSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { freezeClock } from "./clock";
import { money, roiLabel } from "../src/lib/subscriptions";

const DEC = "2026-12-12T23:50:00+08:00";
const SUBS = "tokenlens.subscriptions.v1";
const example = {
  id: "example",
  preset: "claude-max-20x",
  name: "Claude Max 20x",
  price: 200,
  currency: "USD",
  cycle: "month",
  startMonth: "2026-06",
  clients: ["claude"],
  vendors: ["Anthropic"],
  quotaClient: "claude",
};
const exampleStore = {
  version: 1,
  cnyPerUsd: 7.2,
  items: [example, {
    ...example,
    id: "plus",
    preset: "chatgpt-plus",
    name: "ChatGPT Plus",
    price: 20,
    clients: ["codex"],
    vendors: ["OpenAI"],
    quotaClient: "codex",
  }],
};
async function open(
  page: Page,
  view: "overview" | "quota",
  storage = "",
  query = "?server",
  stamp = DEC,
  direction = "editorial",
  theme = "light",
) {
  await freezeClock(page, stamp);
  await page.addInitScript(({ view, storage, direction, theme, key }) => {
    if (sessionStorage.getItem("t86-seed")) return;
    localStorage.setItem("tokenlens.page.v1", JSON.stringify(view));
    localStorage.setItem("tokenlens.settings.v1", JSON.stringify({ direction, theme, refreshSeconds: 0 }));
    if (storage) localStorage.setItem(key, storage);
    sessionStorage.setItem("t86-seed", "1");
  }, { view, storage, direction, theme, key: SUBS });
  await page.goto("/" + query);
  await expect(page.locator("header h1")).toHaveText(view === "overview" ? "总览" : "订阅");
}
const dialog = (p: Page) => p.getByRole("dialog");
const cards = (p: Page) => p.getByTestId("subscription-card");
async function noOverflow(page: Page) {
  expect(
    await page.evaluate(() =>
      [document.documentElement, ...document.querySelectorAll("main, [role=dialog]")].every(
        (el) => el.scrollWidth <= el.clientWidth + 1,
      )
    ),
  ).toBeTruthy();
}

test("register, reconcile a vendor-filtered summary, attach quota, edit, persist and delete", async ({ page }) => {
  await open(page, "quota", "{broken");
  const nav = page.getByRole("navigation").getByRole("button", { name: "订阅", exact: true });
  await expect(nav).toHaveAttribute("aria-current", "page");
  await expect(page.getByText("还没有登记订阅")).toBeVisible();
  await page.getByRole("button", { name: "Claude Max 20x", exact: true }).click();
  await expect(dialog(page).getByLabel("价格", { exact: true })).toHaveValue("200");
  await dialog(page).getByRole("button", { name: "保存", exact: true }).click();
  const card = cards(page).first();
  const expected = await page.evaluate(async () => {
    const path = "/src/lib/mock.ts";
    const { command } = await import(path);
    const get = (path: string, query = {}) => command("dashboard_get", { path, query });
    const all = await get("filters");
    const models = all.models.map((m: { key: string }) => m.key).filter((id: string) => id.includes("claude")).join(",");
    return (await get("summary", { clients: "claude", models, from: "2026-12-01", to: "2026-12-12", deviceScope: "all" }))
      .costUsd as number;
  });
  await expect(card.getByText("按 API 价 " + money(expected) + " / 订阅 $200")).toBeVisible();
  await expect(card.getByText(roiLabel(expected / 200), { exact: true })).toBeVisible();
  await expect(card.getByText(/按目前速度/)).toBeVisible();
  await expect(card.getByTestId("quota-claude")).toBeVisible();
  await expect(page.getByTestId("quota-claude")).toHaveCount(1);
  await page.getByRole("radio", { name: "上月", exact: true }).click();
  await expect(card.getByText("这段时间没有订阅")).toBeVisible();
  await page.getByRole("radio", { name: "全部", exact: true }).click();
  await expect(card.getByText(/按 API 价/)).toBeVisible();
  await expect(card.getByText(/按目前速度/)).toHaveCount(0);
  await page.getByRole("button", { name: "Claude Max 20x 操作" }).click();
  await page.getByRole("button", { name: "编辑", exact: true }).click();
  await dialog(page).getByLabel("名称", { exact: true }).fill("工作订阅");
  await dialog(page).getByRole("radio", { name: "人民币" }).click();
  await dialog(page).getByLabel("价格", { exact: true }).fill("720");
  await dialog(page).getByRole("button", { name: "保存", exact: true }).click();
  await expect(card).toContainText("订阅 $100");
  await page.getByLabel("人民币汇率", { exact: true }).fill("8");
  await page.getByLabel("人民币汇率", { exact: true }).press("Tab");
  await expect(card).toContainText("订阅 $90.00");
  await expect(page.getByTestId("subscription-total")).toContainText("订阅 $90.00");
  await page.reload();
  await expect(card).toContainText("工作订阅");
  await expect(card).toContainText("订阅 $90.00");
  await page.getByRole("button", { name: "工作订阅 操作" }).click();
  await page.getByRole("button", { name: "删除", exact: true }).click();
  await dialog(page).getByRole("button", { name: "取消" }).click();
  await expect(card).toHaveCount(1);
  // The menu may remain open under a controlled confirmation dialog.
  if (!await page.getByRole("button", { name: "删除", exact: true }).isVisible()) {
    await page.getByRole("button", { name: "工作订阅 操作" }).click();
  }
  await page.getByRole("button", { name: "删除", exact: true }).click();
  await dialog(page).getByRole("button", { name: "确认删除" }).click();
  await expect(cards(page)).toHaveCount(0);
  await expect(page.getByTestId("quota-claude")).toBeVisible();
});

test("requires a domestic price, excludes unpriced subscriptions and warns about overlap", async ({ page }) => {
  await open(page, "quota");
  await page.getByRole("button", { name: "智谱 GLM Coding Plan" }).click();
  await dialog(page).getByRole("button", { name: "保存", exact: true }).click();
  await expect(dialog(page).getByRole("alert")).toContainText("价格");
  await dialog(page).getByLabel("价格", { exact: true }).fill("49");
  await dialog(page).getByRole("button", { name: "保存", exact: true }).click();
  await expect(cards(page).first()).toContainText("这些模型暂无公开价格，算不出 API 价值");
  await expect(page.getByTestId("subscription-total")).toContainText("没有可计算 API 价值");
  await page.getByRole("button", { name: "添加订阅" }).click();
  await dialog(page).getByLabel("名称", { exact: true }).fill("全部用量");
  await dialog(page).getByLabel("价格", { exact: true }).fill("20");
  await dialog(page).getByRole("button", { name: "保存", exact: true }).click();
  await expect(cards(page).last()).toContainText("tokens 暂无公开价格，未计入");
  await expect(page.getByTestId("subscription-total")).toContainText("订阅 $20.00");
  await expect(page.getByTestId("subscription-total")).toContainText("合计可能重复计算");
});

test("December banner opens annual report, dismisses per year; Overview button and switches still work", async ({ page }) => {
  await open(page, "overview", JSON.stringify(exampleStore));
  await page.getByRole("button", { name: "生成", exact: true }).click();
  await expect(dialog(page).getByRole("radio", { name: "年度" })).toHaveAttribute("aria-checked", "true");
  await expect(dialog(page).getByAltText("分享图预览")).toBeVisible();
  await dialog(page).getByRole("button", { name: "关闭对话框" }).click();
  await page.getByRole("button", { name: "关闭年度报告横幅" }).click();
  await page.reload();
  await expect(page.getByRole("heading", { name: "TOKENS", exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "生成", exact: true })).toHaveCount(0);
  await page.getByRole("button", { name: "生成分享图" }).click();
  const img = dialog(page).getByAltText("分享图预览");
  await expect(img).toBeVisible();
  const before = await img.getAttribute("src");
  await dialog(page).getByRole("switch", { name: "显示金额" }).click();
  await expect.poll(async () => (await img.getAttribute("src")) !== before).toBe(true);
  const hidden = await img.getAttribute("src");
  await dialog(page).getByRole("switch", { name: "显示订阅回本" }).click();
  await expect.poll(async () => (await img.getAttribute("src")) !== hidden).toBe(true);
  await dialog(page).getByRole("button", { name: "复制图片" }).click();
  await expect(dialog(page).getByText(/已复制/)).toBeVisible();
  const last = () =>
    page.evaluate(() => {
      const receipt = (window as Window & { __tokenLensMockShare?: { command: string; signature: string; fileName?: string } })
        .__tokenLensMockShare;
      return [receipt?.command, receipt?.signature, receipt?.fileName];
    });
  expect((await last()).slice(0, 2)).toEqual(["copy_share_image", "iVBORw0KGgo"]);
  await dialog(page).getByRole("button", { name: "保存到下载" }).click();
  await expect(dialog(page).getByText("已保存：TokenLens-2026-年度报告.png")).toBeVisible();
  expect(await last()).toEqual(["save_share_image", "iVBORw0KGgo", "TokenLens-2026-年度报告.png"]);
});

test("empty report has no image or export, outside the banner season", async ({ page }) => {
  await open(page, "overview", "", "?server&share-empty", "2026-11-24T18:30:00+08:00");
  await expect(page.getByRole("button", { name: "关闭年度报告横幅" })).toHaveCount(0);
  await page.getByRole("button", { name: "生成分享图" }).click();
  await expect(dialog(page).getByText("这段时间还没有用量")).toBeVisible();
  await expect(dialog(page).getByRole("switch", { name: "显示订阅回本" })).toBeDisabled();
  for (const name of ["复制图片", "保存到下载"]) await expect(dialog(page).getByRole("button", { name })).toBeDisabled();
});

test("all 18 previews rasterize and respect the card dimensions in each browser", async ({ page }, info) => {
  test.setTimeout(90000);
  const target = process.env.SHARE_SHOTS_DIR;
  const shots = target && info.project.name === "chrome" ? resolve(target) : null;
  if (shots) mkdirSync(shots, { recursive: true });
  await page.setViewportSize({ width: 900, height: 940 });
  await open(page, "quota", JSON.stringify(exampleStore));
  await page.getByRole("button", { name: "生成分享图" }).click();
  const box = dialog(page), img = box.getByAltText("分享图预览");
  const hashes = new Set<string>();
  for (const [period, key] of [["本周", "week"], ["本月", "month"], ["年度", "year"]] as const) {
    await box.getByRole("radio", { name: period, exact: true }).click();
    for (const [style, dir] of [["舒适", "editorial"], ["终端", "graphite"], ["书卷", "paper"]] as const) {
      await box.getByRole("radio", { name: style }).click();
      for (const [tone, theme] of [["浅色", "light"], ["深色", "dark"]] as const) {
        await box.getByRole("radio", { name: tone }).click();
        await expect(img).toBeVisible();
        await expect.poll(() => img.evaluate((el) => (el as HTMLImageElement).naturalWidth)).toBe(1080);
        const png = await img.getAttribute("src");
        expect(png).toMatch(/^data:image\/png;base64,/);
        const data = Buffer.from(png!.split(",")[1]!, "base64");
        expect([data.readUInt32BE(16), data.readUInt32BE(20)]).toEqual([1080, 1440]);
        const { createHash } = await import("node:crypto");
        hashes.add(createHash("sha256").update(data).digest("hex"));
        if (shots) writeFileSync(resolve(shots, `${key}-${dir}-${theme}.png`), data);
      }
    }
  }
  expect(hashes.size).toBe(18);
  await noOverflow(page);
});

for (const direction of ["editorial", "graphite", "paper"]) {
  for (const theme of ["light", "dark"]) {
    test(`subscription page and export dialog fit widths in ${direction} ${theme}`, async ({ page }, info) => {
      await open(page, "quota", JSON.stringify(exampleStore), "?server", DEC, direction, theme);
      const shots = process.env.SHARE_SHOTS_DIR;
      for (const width of [1440, 1100, 900]) {
        await page.setViewportSize({ width, height: 1100 });
        await expect(cards(page).first().getByText(/按 API 价/)).toBeVisible();
        const [left, right] = await Promise.all([cards(page).first().boundingBox(), cards(page).last().boundingBox()]);
        expect(Math.abs(left!.y - right!.y) < 1).toBe(width >= 1100);
        await noOverflow(page);
        if (shots && info.project.name === "chrome" && width !== 1100) {
          mkdirSync(resolve(shots), { recursive: true });
          await page.screenshot({ path: resolve(shots, `subscriptions-${direction}-${theme}-${width}.png`) });
        }
        await page.getByRole("button", { name: "生成分享图" }).click();
        await expect(dialog(page).getByAltText("分享图预览")).toBeVisible();
        await noOverflow(page);
        await dialog(page).getByRole("button", { name: "关闭对话框" }).click();
      }
    });
  }
}

test("long mixed-width names and large values stay within the share card text columns", async ({ page }) => {
  await open(page, "quota");
  const geometry = await page.evaluate(async () => {
    const renderer = "/src/lib/shareCard.ts", modelPath = "/src/lib/shareModel.ts";
    const { buildShareCardSvg } = await import(renderer);
    const { buildShareCardModel } = await import(modelPath);
    const range = { from: "2026-12-01", to: "2026-12-12" };
    const tokenCount = 123_600_000_000;
    const summary = {
      totalTokens: tokenCount,
      costUsd: 123456,
      cacheHitRate: 0.94,
      messageCount: 1250,
      activeDays: 12,
      sessionCount: 199999,
      byClient: [{ key: "W".repeat(128), totalTokens: tokenCount }],
      byModel: [{ key: "模型码".repeat(40), totalTokens: tokenCount }],
    };
    const rows = Array.from(
      { length: 3 },
      (_, i) => ({
        value: 123456,
        fee: 200,
        span: range,
        item: { name: i ? "订阅".repeat(20) : "W".repeat(40), clients: [], vendors: [] },
      }),
    );
    const model = buildShareCardModel({
      period: "month",
      range,
      summary,
      days: [],
      cells: [],
      rows,
      deviceCount: 20,
      showMoney: true,
      showRoi: true,
    });
    const host = document.createElement("div");
    document.body.appendChild(host);
    const problems: string[] = [];
    try {
      for (const direction of ["editorial", "graphite", "paper"]) {
        host.innerHTML = buildShareCardSvg(model, { direction, dark: false });
        const rightByY = new Map<number, number>();
        const text = [...host.querySelectorAll("text")].map((el) => ({
          s: el.textContent,
          box: el.getBBox(),
          y: +el.getAttribute("y")!,
        }))
          .sort((a, b) => a.box.x - b.box.x);
        for (const { s, box, y } of text) {
          const end = box.x + box.width;
          if (end > 1010 || box.x < 65 || box.x < (rightByY.get(y) ?? 0)) problems.push(s ?? "text");
          rightByY.set(y, end);
        }
      }
    } finally {
      host.remove();
    }
    return problems;
  });
  expect(geometry).toEqual([]);
});

test("January uses last year's activity and dismissal; inactive accounts have no banner", async ({ page }) => {
  await open(page, "overview", "", "?server", "2027-01-02T12:00:00+08:00");
  await expect(page.getByText("2026 年度 AI 编程报告可以生成了")).toBeVisible();
  await page.getByRole("button", { name: "关闭年度报告横幅" }).click();
  expect(await page.evaluate(() => JSON.parse(localStorage.getItem("tokenlens.yearReport.dismissed.v1")!))).toEqual([2026]);
  await page.evaluate(() => localStorage.removeItem("tokenlens.yearReport.dismissed.v1"));
  await page.goto("/?server&share-empty");
  await expect(page.getByRole("heading", { name: "TOKENS", exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "关闭年度报告横幅" })).toHaveCount(0);
});
