import { expect, test, type Page } from "@playwright/test";
import { snapshotFromQuery } from "../src/pet/previewSnapshot";

interface PetDebugWindow extends Window {
  __petApplySnapshot?: (snapshot: ReturnType<typeof snapshotFromQuery>) => void;
  __petCalls?: { openDashboard: number; contextMenu: number; startDragging: number };
  __petSchedulerStats?: () => { animating: boolean; pendingTimers: number; row: number; col: number };
}

const ALL_STATES = [
  { state: "idle", expectedRow: "0" },
  { state: "working", expectedRow: "7" },
  { state: "thinking", expectedRow: "8" },
  { state: "sleeping", expectedRow: "11" },
  { state: "celebrating", expectedRow: "4" },
  { state: "exhausted", expectedRow: "5" },
  { state: "attention", expectedRow: "6" },
  { state: "paused", expectedRow: "0" },
] as const;

async function openDashboardPet(
  page: Page,
  {
    theme = "light",
    direction = "editorial",
    query = "?server",
  }: { theme?: "light" | "dark"; direction?: "editorial" | "graphite" | "paper"; query?: string } = {},
) {
  await page.addInitScript(
    ([settings]) => {
      if (sessionStorage.getItem("pet-e2e-seeded")) return;
      localStorage.clear();
      localStorage.setItem("tokenlens.settings.v1", settings);
      localStorage.setItem("tokenlens.page.v1", JSON.stringify("pet"));
      sessionStorage.setItem("pet-e2e-seeded", "1");
    },
    [JSON.stringify({ theme, direction, refreshSeconds: 0, exactNumbers: false })] as const,
  );
  const errors: string[] = [];
  page.on("console", (message) => {
    if (message.type() === "error") errors.push(message.text());
  });
  page.on("pageerror", (error) => errors.push(error.message));
  await page.goto(`/${query}`);
  await expect(page.locator("header h1")).toHaveText("宠物");
  await expect(page.locator(".skeleton")).toHaveCount(0);
  return errors;
}

function overflow(page: Page) {
  return page.evaluate(() => {
    const limit = window.innerWidth + 1;
    const offenders: string[] = [];
    for (const element of document.querySelectorAll("body *")) {
      const rect = element.getBoundingClientRect();
      if (rect.width === 0 || rect.right <= limit) continue;
      let clipped = false;
      for (let parent = element.parentElement; parent; parent = parent.parentElement) {
        const style = getComputedStyle(parent);
        if (["auto", "scroll", "hidden"].includes(style.overflowX) && parent.getBoundingClientRect().right <= limit) {
          clipped = true;
          break;
        }
      }
      if (!clipped) offenders.push(`${element.tagName.toLowerCase()} right=${Math.round(rect.right)}`);
    }
    const root = document.documentElement;
    const main = document.querySelector("main");
    return {
      document: root.scrollWidth > root.clientWidth,
      main: main ? main.scrollWidth > main.clientWidth + 1 : false,
      offenders: offenders.slice(0, 5),
    };
  });
}

test("pet.html renders every state, overlays, levels and transparent canvas with zero credentials", async ({ page }) => {
  await page.setViewportSize({ width: 220, height: 240 });
  const errors: string[] = [];
  page.on("console", (m) => { if (m.type() === "error") errors.push(m.text()); });
  page.on("pageerror", (e) => errors.push(e.message));

  for (const { state, expectedRow } of ALL_STATES) {
    await page.goto(`/pet.html?state=${state}&level=3&character=clawd`);
    const root = page.locator("#pet-root");
    await expect(root).toHaveAttribute("data-state", state);
    await expect(root).toHaveAttribute("data-row", expectedRow);
    await expect(root).toHaveAttribute("data-character", "clawd");
    // Canvas must actually paint opaque pixels.
    await expect.poll(() =>
      page.evaluate(() => {
        const c = document.getElementById("pet-canvas") as HTMLCanvasElement;
        const ctx = c.getContext("2d")!;
        const data = ctx.getImageData(0, 0, c.width, c.height).data;
        let opaque = 0;
        for (let i = 3; i < data.length; i += 16) if (data[i]! > 20) opaque += 1;
        return opaque;
      }),
    ).toBeGreaterThan(20);
  }

  // Overlays, Lv.1..5, clickThrough opacity and fallback for unknown character id.
  await page.goto("/pet.html?state=idle&level=5&quotaWarn=1&offline=1&oneShot=levelUp&clickThrough=1&character=unknown_pet");
  const root = page.locator("#pet-root");
  await expect(root).toHaveAttribute("data-character", "lensy");
  await expect(root).toHaveAttribute("data-level", "5");
  await expect(root).toHaveAttribute("data-quota-warn", "true");
  await expect(root).toHaveAttribute("data-offline", "true");
  await expect(root).toHaveAttribute("data-click-through", "true");
  await expect(root).toHaveCSS("opacity", "0.8");
  await expect(page.locator("#pet-bubble")).toBeVisible();
  await expect(page.locator("#pet-bubble")).toContainText("升级啦！Lv.5");

  // Solid background (no backdrop-filter) and transparent page body.
  const styles = await page.evaluate(() => {
    const bubble = document.getElementById("pet-bubble")!;
    const bodyBg = getComputedStyle(document.body).backgroundColor;
    const bs = getComputedStyle(bubble);
    return {
      bodyBg,
      backdrop: bs.backdropFilter || (bs as unknown as { webkitBackdropFilter?: string }).webkitBackdropFilter || "none",
      bubbleBg: bs.backgroundColor,
      domText: document.body.innerText,
      cookies: document.cookie,
    };
  });
  expect(styles.bodyBg).toMatch(/rgba\(0,\s*0,\s*0,\s*0\)|transparent/);
  expect(styles.backdrop).toBe("none");
  expect(styles.bubbleBg).not.toMatch(/rgba\(0,\s*0,\s*0,\s*0\)/);
  expect(styles.domText).not.toMatch(/tls_|bearer|secret|tdi_|tdr_|计费/i);
  expect(styles.cookies).toBe("");
  expect(errors).toEqual([]);
});

test("the Lv.5 crown is part of Clawd's sleep, jump and breakdance frames", async ({ page }) => {
  await page.setViewportSize({ width: 220, height: 240 });
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.goto("/pet.html?state=sleeping&level=5&character=clawd&bubbles=0&hoverCard=0");
  const root = page.locator("#pet-root");
  const canvas = page.locator("#pet-canvas");
  await expect(root).toHaveAttribute("data-row", "11");
  await expect(root).toHaveAttribute("data-crowned", "true");

  async function colors() {
    return canvas.evaluate((element: HTMLCanvasElement) => {
      const { width, height } = element;
      const data = element.getContext("2d")!.getImageData(0, 0, width, height).data;
      let goldCount = 0;
      let goldX = 0;
      let goldY = 0;
      let goldInGutter = 0;
      let bodyTop = height;
      for (let y = 0; y < height; y++) {
        for (let x = 0; x < width; x++) {
          const pixel = (y * width + x) * 4;
          if (data[pixel + 3]! < 220) continue;
          const r = data[pixel]!, g = data[pixel + 1]!, b = data[pixel + 2]!;
          if (r >= 237 && g >= 166 && g <= 207 && b >= 42 && b <= 106) {
            if (x < width * 0.17 || x >= width * 0.83) goldInGutter++;
            goldCount++;
            goldX += x;
            goldY += y;
          }
          if (r > 205 && r < 230 && g > 105 && g < 135 && b > 70 && b < 110) {
            bodyTop = Math.min(bodyTop, y);
          }
        }
      }
      return {
        goldCount, goldInGutter,
        crownX: goldX * element.clientWidth / width / Math.max(1, goldCount),
        crownY: goldY * element.clientHeight / height / Math.max(1, goldCount),
        bodyTop: bodyTop * element.clientHeight / height,
      };
    });
  }

  const sleeping = await colors();
  expect(sleeping.goldCount).toBeGreaterThan(10);
  expect(sleeping.goldInGutter).toBe(0);
  expect(sleeping.crownY).toBeLessThan(sleeping.bodyTop);

  const awake = snapshotFromQuery("?state=idle&level=5&character=clawd&bubbles=0&hoverCard=0");
  await page.evaluate((s) => (window as PetDebugWindow).__petApplySnapshot?.(s), awake);
  await expect(root).toHaveAttribute("data-row", "0");
  const idle = await colors();
  const tap = async () => canvas.click({ position: { x: 68, y: 115 } });
  for (const row of [12, 15, 20]) {
    await tap();
    await expect(root).toHaveAttribute("data-row", String(row));
  }
  await expect.poll(async () => {
    const frame = await colors();
    return frame.bodyTop < idle.bodyTop - 6 && frame.crownY < idle.crownY - 6 &&
      frame.goldCount > 10 && frame.goldInGutter === 0;
  }, { intervals: [15, 20, 25], timeout: 3000 }).toBe(true);

  for (const row of [23, 28, 32]) {
    await tap();
    await expect(root).toHaveAttribute("data-row", String(row));
  }
  await expect.poll(async () => {
    const frame = await colors();
    return frame.crownX > idle.crownX + 12 && frame.goldCount > 10 && frame.goldInGutter === 0;
  }, { intervals: [15, 20, 25], timeout: 3000 }).toBe(true);
  expect(errors).toEqual([]);
});

test("each bundled pet loads crowned art only at Lv.5 and falls back if the image is unavailable", async ({ page, browser, baseURL }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto("/pet.html?level=4&character=clawd");
  const root = page.locator("#pet-root");
  await expect(root).toHaveAttribute("data-level", "4");
  const apply = async (id: string, level: number) => {
    const snap = snapshotFromQuery("?state=idle&level=" + level + "&character=" + id);
    await page.evaluate((s) => (window as PetDebugWindow).__petApplySnapshot?.(s), snap);
    await expect(root).toHaveAttribute("data-character", id);
    await expect(root).toHaveAttribute("data-level", String(level));
  };
  for (const id of ["clawd", "lensy", "deepseek-whale", "codex", "gugu-gaga"]) {
    await apply(id, 5);
    await expect(root).toHaveAttribute("data-crowned", "true");
    await apply(id, 4);
    await expect(root).toHaveAttribute("data-crowned", "false");
  }
  // A fresh context prevents an already decoded image from satisfying
  // the load even when the HTTP request is blocked.
  const offline = await browser.newContext({ reducedMotion: "reduce" });
  try {
    let rejected = 0;
    await offline.route((url) => url.pathname.endsWith("/clawd/crown.png"), (route) => {
      // The Vite import module uses the same path as the image request.
      if (route.request().resourceType() !== "image") return route.continue();
      rejected++;
      return route.abort();
    });
    const fallback = await offline.newPage();
    await fallback.goto(new URL("/pet.html?level=5&character=clawd", baseURL).href);
    await expect(fallback.locator("#pet-root")).toHaveAttribute("data-level", "5");
    await expect.poll(() => rejected).toBeGreaterThan(0);
    await expect(fallback.locator("#pet-root")).toHaveAttribute("data-crowned", "false");
    await expect.poll(() => fallback.locator("#pet-canvas").evaluate((element: HTMLCanvasElement) => {
      const data = element.getContext("2d")!.getImageData(0, 0, element.width, element.height).data;
      return data.some((a, i) => i % 4 === 3 && a === 255 &&
        data[i-3]! === 217 && data[i-2]! === 119 && data[i-1]! === 87);
    })).toBe(true);
  } finally {
    await offline.close();
  }
});

test("pet.html handles tap bubble rotation, hover 300ms card + v2 gaze, drag, dblclick and right-click", async ({ page }) => {
  await page.setViewportSize({ width: 200, height: 220 });
  const errors: string[] = [];
  page.on("console", (m) => { if (m.type() === "error") errors.push(m.text()); });
  page.on("pageerror", (e) => errors.push(e.message));

  await page.goto("/pet.html?state=idle&level=3&character=lensy&today=18420000&streak=6&quotaUsed=64");
  const root = page.locator("#pet-root");
  const canvas = page.locator("#pet-canvas");
  const bubble = page.locator("#pet-bubble");
  const hoverCard = page.locator("#pet-hover-card");
  await expect(root).toHaveAttribute("data-state", "idle");

  // Idle stops at 0 fps.
  const idleStats = await page.evaluate(() => (window as PetDebugWindow).__petSchedulerStats?.());
  expect(idleStats?.animating).toBe(false);

  // Hover for 300 ms shows two-line card and moves v2 gaze to rows 9-10.
  const box = (await canvas.boundingBox())!;
  await page.mouse.move(box.x + box.width - 10, box.y + box.height * 0.65);
  await expect(hoverCard).toBeHidden();
  await expect(hoverCard).toBeVisible({ timeout: 1500 });
  await expect(hoverCard.locator(".pet-hover-line")).toHaveCount(2);
  await expect(hoverCard).toContainText("18.4M");
  await expect(hoverCard).toContainText("连续 6 天");
  await expect(hoverCard).toContainText("Lv.3");
  await expect(hoverCard).toContainText("64%");
  const lookRow = await root.getAttribute("data-row");
  expect(["9", "10"]).toContain(lookRow);

  // Leave hides hover card and returns to idle row.
  await page.mouse.move(box.x + box.width + 25, box.y + box.height + 25);
  await expect(hoverCard).toBeHidden();
  await expect(root).toHaveAttribute("data-row", "0");

  // Tap reactions and messages rotate together.
  await canvas.click({ position: { x: 68, y: 115 } });
  await expect(root).toHaveAttribute("data-row", "3");
  await expect(bubble).toBeVisible();
  await expect(bubble).toContainText("18.4M");
  await expect(bubble).toContainText("含缓存");

  await canvas.click({ position: { x: 68, y: 115 } });
  await expect(root).toHaveAttribute("data-row", "20");
  await expect(bubble).toContainText("Lv.3");
  await expect(bubble).toContainText("6 天");

  await canvas.click({ position: { x: 68, y: 115 } });
  await expect(root).toHaveAttribute("data-row", "4");
  await expect(bubble).toContainText("Claude");
  await expect(bubble).toContainText("64%");
  await expect(root).toHaveAttribute("data-row", "0");
  await canvas.click({ position: { x: 68, y: 115 } });
  await expect(root).toHaveAttribute("data-row", "21");
  await expect(bubble).toContainText("18.4M");

  // Drag > 4 px left triggers running-left (row 2) and startDragging call.
  await page.mouse.move(box.x + 70, box.y + 115);
  await page.mouse.down();
  await page.mouse.move(box.x + 54, box.y + 115, { steps: 4 });
  await expect(root).toHaveAttribute("data-row", "2");
  await page.mouse.up();

  // Double-click and right-click trigger dashboard and context menu commands.
  await canvas.dblclick({ position: { x: 68, y: 115 } });
  await canvas.click({ button: "right", position: { x: 68, y: 115 } });
  const calls = await page.evaluate(() => (window as PetDebugWindow).__petCalls);
  expect(calls?.startDragging).toBeGreaterThanOrEqual(1);
  expect(calls?.openDashboard).toBe(1);
  expect(calls?.contextMenu).toBe(1);
  expect(errors).toEqual([]);
});

test("pet.html respects prefers-reduced-motion with zero pending timers", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto("/pet.html?state=working&level=4&character=lensy");
  const root = page.locator("#pet-root");
  const canvas = page.locator("#pet-canvas");
  await expect(root).toHaveAttribute("data-state", "working");
  await canvas.hover();
  const settledRow = await root.getAttribute("data-row");
  await canvas.click();
  await expect(page.locator("#pet-bubble")).toBeVisible();
  await expect(root).toHaveAttribute("data-row", settledRow!);
  const stats = await page.evaluate(() => (window as PetDebugWindow).__petSchedulerStats?.());
  expect(stats?.animating).toBe(false);
  expect(stats?.pendingTimers).toBe(0);
});

test("pet.html cycles all nine Lensy reactions with bubbles disabled", async ({ page }) => {
  await page.goto("/pet.html?state=idle&bubbles=0&hoverCard=0&character=lensy");
  const root = page.locator("#pet-root");
  const canvas = page.locator("#pet-canvas");
  for (const row of ["3", "20", "4", "21", "22", "23", "24", "25", "26", "3"]) {
    await canvas.click({ position: { x: 68, y: 115 } });
    await expect(root).toHaveAttribute("data-row", row);
    await expect(page.locator("#pet-bubble")).toBeHidden();
  }
  await expect(root).toHaveAttribute("data-row", "0");
});

for (const direction of ["editorial", "graphite", "paper"] as const) {
  for (const theme of ["light", "dark"] as const) {
    test(`宠物 page renders cleanly in ${direction} (${theme}) across 1440 / 1200 / 900 widths`, async ({ page }) => {
      await page.setViewportSize({ width: 1200, height: 900 });
      const errors = await openDashboardPet(page, { direction, theme });
      // No date/device/filter controls on the pet page.
      await expect(page.getByRole("button", { name: "筛选", exact: true })).toHaveCount(0);
      await expect(page.getByRole("radiogroup", { name: "时间范围" })).toHaveCount(0);
      await expect(page.getByTestId("pet-page")).toBeVisible();
      await expect(page.getByTestId("pet-attribution")).toContainText("Clawd 等第三方产品角色的设计与商标归各自权利方所有");

      for (const width of [1440, 1200, 900]) {
        await page.setViewportSize({ width, height: 800 });
        expect(await overflow(page)).toEqual({ document: false, main: false, offenders: [] });
        const stage = (await page.getByTestId("pet-preview-stage").boundingBox())!;
        const canvas = (await page.getByTestId("pet-preview-canvas").boundingBox())!;
        const controls = (await page.getByRole("group", { name: "干活时", exact: true }).boundingBox())!;
        expect(Math.abs(canvas.x + canvas.width / 2 - (stage.x + stage.width / 2))).toBeLessThan(1);
        expect(Math.abs(canvas.y + canvas.height / 2 - (stage.y + stage.height / 2))).toBeLessThan(1);
        expect(controls.y).toBeGreaterThan(stage.y + stage.height);
      }
      expect(errors).toEqual([]);
    });
  }
}

test("sidebar keeps zero overlap at 600 px window height with 宠物 nav item", async ({ page }) => {
  for (const width of [900, 1200]) {
    await page.setViewportSize({ width, height: 600 });
    const errors = await openDashboardPet(page, { query: "?server" });
    const layout = await page.evaluate(() => {
      const brand = document.querySelector<HTMLElement>("[data-sidebar-brand]")!.getBoundingClientRect();
      const navButtons = ["总览", "趋势", "会话", "额度", "排行榜", "宠物", "设备", "云端"].map(
        (label) => document.querySelector<HTMLElement>(`nav button[aria-label="${label}"]`)!.getBoundingClientRect(),
      );
      const account = document.querySelector<HTMLElement>('[role="group"][aria-label*="账号"]')!.getBoundingClientRect();
      const settings = document.querySelector<HTMLElement>('nav button[aria-label="设置"]')!.getBoundingClientRect();
      return { brand, navButtons, account, settings };
    });
    expect(layout.navButtons[0]!.top).toBeGreaterThanOrEqual(layout.brand.bottom - 1);
    for (let i = 1; i < layout.navButtons.length; i++) {
      expect(layout.navButtons[i]!.top).toBeGreaterThanOrEqual(layout.navButtons[i - 1]!.bottom - 1);
    }
    expect(layout.account.top).toBeGreaterThanOrEqual(layout.navButtons.at(-1)!.bottom - 1);
    expect(layout.settings.top).toBeGreaterThanOrEqual(layout.account.bottom - 1);
    expect(layout.settings.bottom).toBeLessThanOrEqual(600);
    expect(errors).toEqual([]);
  }
});

test("dashboard centers the painted sprite and plays the tap cycle with bubbles disabled", async ({ page }) => {
  await page.setViewportSize({ width: 1200, height: 800 });
  await openDashboardPet(page);
  await page.locator('[data-pet-character="lensy"]').click();
  const canvas = page.getByTestId("pet-preview-canvas");
  const stage = page.getByTestId("pet-preview-stage");
  const tap = stage.getByRole("button", { name: "点一下试看宠物反应" });
  const growth = page.getByText(/活跃、连签和会话合计最多/);
  await expect(growth).toContainText("最多 175 XP，token 最多 175 XP，每个活跃日合计上限 350 XP");
  await expect(page.getByText(/当天 token 各档可叠加/)).toContainText("≥1 加 50 XP、≥10 万 加 50 XP、≥100 万 加 75 XP");
  // Measure Lensy, not the default pet still on the canvas while Lensy loads.
  await expect(canvas).toHaveAttribute("data-preview-character", "lensy");
  await expect(canvas).toHaveAttribute("data-preview-loaded", "true");
  const centerOffset = await canvas.evaluate((element: HTMLCanvasElement) => {
    const { width, height } = element;
    const pixels = element.getContext("2d")!.getImageData(0, 0, width, height).data;
    let left = width, right = -1, top = height, bottom = -1;
    for (let y = 0; y < height; y++) {
      // Exclude the side gutters, where independent badges can be opaque.
      for (let x = Math.ceil(width * 0.17); x < width * 0.83; x++) {
        if (pixels[(y * width + x) * 4 + 3]! < 245) continue;
        left = Math.min(left, x);
        right = Math.max(right, x);
        top = Math.min(top, y);
        bottom = Math.max(bottom, y);
      }
    }
    const scale = element.clientWidth / width;
    return {
      x: (left + right + 1 - width) * scale / 2,
      y: (top + bottom + 1 - height) * scale / 2,
      paintWidth: (right - left + 1) * scale,
      paintHeight: (bottom - top + 1) * scale,
    };
  });
  expect(centerOffset.paintWidth).toBeGreaterThan(20);
  expect(centerOffset.paintHeight).toBeGreaterThan(20);
  expect(Math.abs(centerOffset.x)).toBeLessThan(9);
  expect(Math.abs(centerOffset.y)).toBeLessThan(9);
  await page.getByRole("switch", { name: "偶尔说话", exact: true }).click();
  await tap.focus();
  await tap.press("Enter");
  await expect(canvas).toHaveAttribute("data-preview-row", "3");
  for (const row of [20, 4, 21, 22, 23, 24, 25, 26]) {
    await tap.click();
    await expect(canvas).toHaveAttribute("data-preview-row", String(row));
  }
  await expect(canvas).toHaveAttribute("data-preview-row", "14");
  await tap.click();
  await expect(canvas).toHaveAttribute("data-preview-row", "3");
  await expect(page.getByTestId("pet-stage-bubble")).toHaveCount(0);
});

test("pet settings persist across reload, Mac-only toggle hides on Windows, growth resets with confirmation, and Settings shortcut works", async ({ page }) => {
  await page.setViewportSize({ width: 1200, height: 900 });
  const errors = await openDashboardPet(page, { query: "?server" });

  // Main switch defaults to off.
  const mainSwitch = page.getByRole("switch", { name: "在桌面显示悬浮宠物", exact: true });
  await expect(mainSwitch).not.toBeChecked();
  await mainSwitch.click();
  await expect(mainSwitch).toBeChecked();

  const reminder = page.getByRole("switch", { name: "AI 做完时提醒", exact: true });
  await expect(reminder).toBeChecked();
  await reminder.click();
  await expect(reminder).not.toBeChecked();

  const decorations = page.getByRole("switch", { name: "等级装饰", exact: true });
  await expect(decorations).toBeChecked();
  await decorations.click();
  await expect(decorations).not.toBeChecked();

  // Stage tryout buttons work and tap shows bubble.
  await page.getByRole("group", { name: "干活时", exact: true }).getByRole("button", { name: "办公", exact: true }).click();
  await expect(page.getByTestId("pet-preview-canvas")).toHaveAttribute("data-preview-state", "working");
  await page.getByRole("button", { name: "点一下试看宠物反应", exact: true }).click();
  await expect(page.getByTestId("pet-stage-bubble")).toBeVisible();

  // Pick character lensy, size large, toggle bubbles/hover/click-through/allWorkspaces.
  await page.locator('[data-pet-character="lensy"]').click();
  await expect(page.locator('[data-pet-character="lensy"]')).toHaveAttribute("aria-checked", "true");
  await page.getByRole("radiogroup", { name: "宠物大小" }).getByRole("radio", { name: "大", exact: true }).click();
  await page.getByRole("switch", { name: "偶尔说话", exact: true }).click();
  await page.getByRole("switch", { name: "悬停显示状态卡片", exact: true }).click();
  await page.getByRole("switch", { name: "鼠标穿透", exact: true }).click();
  await expect(page.getByText(/可从系统托盘（菜单栏）或本页面关闭/)).toBeVisible();
  const workspaces = page.getByRole("switch", { name: "在所有桌面显示", exact: true });
  await expect(workspaces).toBeVisible();
  await workspaces.click();

  // Reset position shows confirmation status.
  await page.getByRole("button", { name: "重置位置", exact: true }).click();
  await expect(page.getByRole("status").filter({ hasText: "已重置到主屏右下角" })).toBeVisible();

  // Reload and verify switches + character + size persist.
  await page.reload();
  await expect(page.locator("header h1")).toHaveText("宠物");
  await expect(page.getByRole("switch", { name: "在桌面显示悬浮宠物", exact: true })).toBeChecked();
  await expect(page.locator('[data-pet-character="lensy"]')).toHaveAttribute("aria-checked", "true");
  await expect(page.getByRole("radiogroup", { name: "宠物大小" }).getByRole("radio", { name: "大", exact: true })).toHaveAttribute("aria-checked", "true");
  await expect(page.getByRole("switch", { name: "偶尔说话", exact: true })).not.toBeChecked();
  await expect(page.getByRole("switch", { name: "悬停显示状态卡片", exact: true })).not.toBeChecked();
  await expect(page.getByRole("switch", { name: "鼠标穿透", exact: true })).toBeChecked();
  await expect(page.getByRole("switch", { name: "在所有桌面显示", exact: true })).not.toBeChecked();

  await expect(reminder).not.toBeChecked();

  await expect(decorations).not.toBeChecked();

  // Reset growth requires confirmation step and updates level from Lv.3 -> Lv.1.
  await expect(page.getByTestId("pet-growth-summary")).toContainText("3,590");
  await page.getByRole("button", { name: "重置养成", exact: true }).click();
  const dialog = page.getByRole("dialog");
  await expect(dialog.getByRole("heading", { name: "重置养成进度？" })).toBeVisible();
  await dialog.getByRole("button", { name: "确认重置", exact: true }).click();
  await expect(dialog).toBeHidden();
  await expect(page.getByTestId("pet-growth-summary")).toContainText("0 XP");
  await expect(page.getByTestId("pet-growth-summary")).toContainText("距离 Lv.2 还差 400 XP");

  // Settings page shortcut row links back to Pet page and reflects current enabled switch.
  await page.getByRole("navigation", { name: "主导航" }).getByRole("button", { name: "设置", exact: true }).click();
  await expect(page.locator("header h1")).toHaveText("设置");
  await expect(page.getByRole("switch", { name: "桌面宠物开关", exact: true })).toBeChecked();
  await page.getByRole("button", { name: "前往宠物页", exact: true }).click();
  await expect(page.locator("header h1")).toHaveText("宠物");

  // Windows hides Mac-only "在所有桌面显示".
  await page.goto("/?server&platform=windows");
  await expect(page.locator("header h1")).toHaveText("宠物");
  await expect(page.getByRole("switch", { name: "在所有桌面显示", exact: true })).toHaveCount(0);
  expect(errors).toEqual([]);
});

test("gallery selects original, upstream and adapted artwork without changing growth", async ({ page }) => {
  await openDashboardPet(page);
  const gallery = page.getByTestId("pet-gallery");
  const canvas = page.getByTestId("pet-preview-canvas");
  const progress = await page.getByTestId("pet-growth-summary").innerText();
  for (const id of ["codex", "deepseek-whale", "clawd", "lensy", "gugu-gaga"]) {
    const option = gallery.locator('[data-pet-character="' + id + '"]');
    if (id === "gugu-gaga") {
      await expect(option).toContainText("咕咕嘎嘎");
      await expect(option).toContainText("原创形象");
    }
    if (id === "codex" || id === "clawd") await expect(option).toContainText("原版形象");
    await option.click();
    await expect(option).toHaveAttribute("aria-checked", "true");
    await expect(canvas).toHaveAttribute("data-preview-character", id);
    await expect(canvas).toHaveAttribute("data-preview-loaded", "true");
    await expect(page.getByTestId("pet-growth-summary")).toHaveText(progress, { useInnerText: true });
  }
  await page.reload();
  await expect(gallery.locator('[data-pet-character="gugu-gaga"]')).toHaveAttribute("aria-checked", "true");
});

test("咕咕嘎嘎 waves through its four populated frames", async ({ page }) => {
  await page.goto("/pet.html?state=idle&character=gugu-gaga&level=5");
  const root = page.locator("#pet-root");
  await expect(root).toHaveAttribute("data-crowned", "true");
  await page.clock.install();
  const canvas = page.locator("#pet-canvas");
  await canvas.dispatchEvent("pointerdown", { button: 0, clientX: 10, clientY: 10 });
  await canvas.dispatchEvent("pointerup", { button: 0, clientX: 10, clientY: 10 });
  for (const col of [0, 1, 2, 3]) {
    await expect(root).toHaveAttribute("data-row", "3");
    await expect(root).toHaveAttribute("data-col", String(col));
    await page.clock.runFor(111);
  }
  await expect(root).toHaveAttribute("data-row", "0");
});

test("Clawd cycles through nine real clips on desktop and previews a named move", async ({ page }) => {
  await page.goto("/pet.html?state=idle&bubbles=0&hoverCard=0&character=clawd");
  const root = page.locator("#pet-root");
  const canvas = page.locator("#pet-canvas");
  for (const row of [12, 15, 20, 23, 28, 32, 37, 43, 46, 12]) {
    await canvas.click({ position: { x: 68, y: 115 } });
    await expect(root).toHaveAttribute("data-row", String(row));
  }
  await expect(root).toHaveAttribute("data-row", "0");
  await openDashboardPet(page);
  const taps = page.getByRole("group", { name: "点一点", exact: true });
  await expect(taps.getByRole("button")).toHaveCount(9);
  await taps.getByRole("button", { name: "霹雳舞" }).click();
  await expect(page.getByTestId("pet-preview-canvas")).toHaveAttribute("data-preview-row", "32");
  await expect(page.getByTestId("pet-preview-canvas")).toHaveAttribute("data-preview-row", "33");
  await page.locator('[data-pet-character="lensy"]').click();
  await expect(taps.getByRole("button")).toHaveText(lensyTapLabels);
  await page.getByRole("button", { name: "点一下试看宠物反应" }).click();
  await expect(page.getByTestId("pet-preview-canvas")).toHaveAttribute("data-preview-row", "3");
});

test("when official/ characters are absent, gallery keeps both originals and preserves settings/level", async ({ page }) => {
  await page.setViewportSize({ width: 1200, height: 900 });
  const errors = await openDashboardPet(page, { query: "?server&pet-own-only" });
  const cards = page.getByTestId("pet-gallery").locator('[role="radio"]');
  await expect(cards).toHaveCount(2);
  await expect(cards.filter({ hasText: "咕咕嘎嘎" })).toContainText("原创形象");
  await expect(cards.first()).toHaveAttribute("data-pet-character", "lensy");
  await expect(cards.first()).toHaveAttribute("aria-checked", "true");
  await expect(page.getByText(/已自动回退为「小镜」/)).toBeVisible();
  // Growth level and XP are preserved despite missing official character.
  await expect(page.getByTestId("pet-growth-summary")).toContainText("3,590");
  expect(errors).toEqual([]);
});

test("a completion waves for three seconds and shows an eight-second bubble with chatter off", async ({ page }) => {
  await page.goto("/pet.html?state=idle&bubbles=0&character=lensy");
  const root = page.locator("#pet-root");
  await expect(root).toHaveAttribute("data-character", "lensy");
  await page.clock.install();
  const snap = snapshotFromQuery("?state=sleeping&bubbles=0&character=lensy");
  await page.evaluate((s) => {
    s.notice = { kind: "agentDone", text: "Codex 做完了 · Fixture", shownAt: new Date().toISOString() };
    (window as PetDebugWindow).__petApplySnapshot?.(s);
    (window as PetDebugWindow).__petApplySnapshot?.({ ...s, generatedAt: "another-update" });
  }, snap);
  await expect(root).toHaveAttribute("data-row", "3");
  await expect(page.locator("#pet-bubble")).toHaveText("Codex 做完了 · Fixture");
  await page.clock.runFor(3_300);
  await expect(root).toHaveAttribute("data-row", "11");
  await expect(page.locator("#pet-bubble")).toBeVisible();
  await page.clock.runFor(4_800);
  await expect(page.locator("#pet-bubble")).toBeHidden();
});

test("idle life persists and preview plays authored art and imported-style fallbacks in place", async ({ page }) => {
  await openDashboardPet(page);
  const mode = page.getByRole("radiogroup", {name: "挂机小动作"});
  await expect(mode.getByRole("radio", {name:"正常"})).toBeChecked();
  for (const label of ["活泼","安静"]) {
    await mode.getByRole("radio", {name:label}).click();
    await expect(mode.getByRole("radio", {name:label})).toBeChecked();
    await page.reload();
    await expect(mode.getByRole("radio", {name:label})).toBeChecked();
  }
  const preview = page.getByTestId("pet-preview-canvas");
  const previewCard = page.locator("section.card").filter({ has: preview });
  const controls = previewCard.getByRole("group", { name: "动作预览", exact: true });
  const gallery = page.locator("section.card").filter({ has: page.getByTestId("pet-gallery") });
  await expect(gallery.getByRole("button", { name: "盖被睡觉", exact: true })).toHaveCount(0);
  const work = controls.getByRole("button", { name: "办公", exact: true });
  await work.evaluate((button) => button.scrollIntoView({ block: "center" }));
  const scrollTop = () => page.getByRole("main").evaluate((main) => main.scrollTop);
  const before = await scrollTop();
  await work.click();
  await expect(preview).toHaveAttribute("data-preview-row","52");
  expect(Math.abs((await scrollTop()) - before)).toBeLessThanOrEqual(1);
  await expect(controls.getByRole("button", { pressed: true })).toHaveText("办公");
  await controls.getByRole("button", { name: "需处理", exact: true }).click();
  await expect(preview).toHaveAttribute("data-preview-state", "attention");
  await expect(work).toHaveAttribute("aria-pressed", "false");
  await page.locator('[data-pet-character="codex"]').click();
  const actions = {办公:"work",专注办公:"focus",坐下:"sit",吃饭:"eat",喝水:"drink",躺下:"lie",盖被睡觉:"sleep",伸懒腰:"stretch",打哈欠:"yawn"};
  for (const [label, key] of Object.entries(actions)) {
    await controls.getByRole("button", {name:label,exact:true}).click();
    await expect(preview).toHaveAttribute("data-preview-prop",key);
  }
});

const previewHints: Record<string, string> = {
  "坐下": "闲着时最常坐下休息。正常档每次坐 2–5 分钟，活泼档减半，安静档会一直坐到犯困。",
  "办公": "最近 90 秒内有新用量时敲键盘。如果今天的用量已达到平时的日均水平，就转为专注办公。",
  "专注办公": "最近 90 秒内有新用量，而且今天的用量达到此前 30 天的日均水平时，会盯着屏幕。此前没有用量时只会办公。",
  "伸懒腰": "办公或专注办公后，超过 90 秒没有新用量时伸 3–4 秒。安静档会跳过这个动作。",
  "东张西望": "闲着时偶尔抬头张望。正常档看 5–15 秒，活泼档时长减半。",
  "喝水": "闲着时偶尔喝水，早上 8–10 点更常见。正常档喝 20–40 秒，活泼档时长减半。",
  "吃饭": "闲着时偶尔吃饭，11:30–13:30 和 17:30–19:30 更常见。正常档吃 40–90 秒，活泼档时长减半。",
  "玩一会儿": "闲着时偶尔玩一会儿。正常档玩 5–10 秒，活泼档更常玩，每次时长减半。",
  "躺下": "闲着满 30 分钟就躺下，晚上 11 点到早上 6 点只需 15 分钟。点醒后会重新计时。",
  "盖被睡觉": "躺下 2–5 分钟后入睡。今天还没用过，或超过 2 小时没有新用量时，也会直接睡。",
  "打哈欠": "睡着时被点一下或来了新用量，先打 2–3 秒哈欠再醒来。",
  "AI 跑完": "开启「AI 做完时提醒」后，Claude Code 或 Codex 跑完一轮至少 1 分钟的任务时，宠物会挥手提醒。",
  "庆祝": "宠物升级、看到当天第一笔用量，或今天的用量首次超过以往单日纪录时，会跳起来庆祝。",
  "额度用完": "任一订阅额度用到 100% 且还没重置时，会显示额度提醒。",
  "需处理": "上传被拒、需要重新配对、登录失效或需要升级应用时，会提醒你处理。",
  "暂停": "后台采集暂停时，会显示暂停标记。",
};

const lensyTapLabels = ["招手", "咔嚓拍照", "小跳", "害羞捂眼", "对焦", "开心摇摆", "左右张望", "转个圈", "晕头转向"];

for (const character of ["clawd", "lensy"] as const) {
  test(`dashboard previews each trigger, notice and tap for ${character}`, async ({ page }) => {
    await openDashboardPet(page);
    await page.locator(`[data-pet-character="${character}"]`).click();
    const controls = page.getByRole("group", { name: "动作预览", exact: true });
    const canvas = page.getByTestId("pet-preview-canvas");
    const hint = page.getByTestId("pet-preview-hint");
    const bubble = page.getByTestId("pet-stage-bubble");
    await expect(canvas).toHaveAttribute("data-preview-loaded", "true");
    await expect(controls.getByRole("button", { pressed: true })).toHaveText("坐下");

    const tapLabels = character === "clawd"
      ? ["挥手", "开心摇摆", "小跳", "捂脸", "四处张望", "霹雳舞", "晕头转向", "欢呼", "盘腿冥想"]
      : lensyTapLabels;
    const groups = [
      ["干活时", ["办公", "专注办公"]],
      ["闲下来", ["伸懒腰", "坐下", "东张西望", "喝水", "吃饭", "玩一会儿"]],
      ["犯困了", ["躺下", "盖被睡觉", "打哈欠"]],
      ["有提醒", ["AI 跑完", "庆祝", "额度用完", "需处理", "暂停"]],
      ["点一点", tapLabels],
    ] as const;
    for (const old of ["平时", "干活", "专注", "睡觉"]) {
      await expect(controls.getByText(old, { exact: true })).toHaveCount(0);
    }
    await expect(controls.getByRole("combobox")).toHaveCount(0);
    const visibleGroups = controls.getByRole("group");
    await expect(visibleGroups).toHaveCount(5);
    for (const [i, [label, labels]] of groups.entries()) {
      const group = visibleGroups.nth(i);
      await expect(group).toHaveAccessibleName(label);
      await expect(group.getByRole("button")).toHaveText([...labels]);
      if (label === "点一点") continue;
      for (const name of labels) {
        await group.getByRole("button", { name, exact: true }).click();
        await expect(controls.getByRole("button", { pressed: true })).toHaveText(name);
        await expect(hint.locator("strong")).toHaveText(name);
        await expect(hint).toHaveText(name + previewHints[name]);
      }
    }

    const chatter = page.getByRole("switch", { name: "偶尔说话", exact: true });
    await chatter.click();
    await expect(chatter).not.toBeChecked();
    await page.clock.install();
    await page.clock.pauseAt(new Date(Date.now() + 60_000));
    const click = (name: string) => controls.getByRole("button", { name, exact: true }).click();
    await click("AI 跑完");
    await expect(canvas).toHaveAttribute("data-preview-row", "3");
    await expect(bubble).toHaveText("Claude Code 做完了");
    await page.clock.runFor(1900);
    await click("AI 跑完");
    await page.clock.runFor(2000);
    await expect(canvas).toHaveAttribute("data-preview-row", "3");
    await page.clock.runFor(1200);
    // Clawd’s 28 seated frames span rows 47–50. Lensy’s six share row 14.
    await expect(canvas).toHaveAttribute("data-preview-row", character === "clawd" ? /^(4[789]|50)$/ : "14");
    await expect(bubble).toBeVisible();
    await page.clock.runFor(5000);
    await expect(bubble).toBeHidden();

    for (const name of ["伸懒腰", "打哈欠", "庆祝"]) {
      await click(name);
      await page.clock.runFor(600);
      await expect(canvas).not.toHaveAttribute("data-preview-col", "0");
      await click(name);
      await expect(canvas).toHaveAttribute("data-preview-col", "0");
    }
    // Named tryouts can interrupt a celebration, but never become a selection.
    const rows = character === "clawd" ? [12, 15, 20, 23, 28, 32, 37, 43, 46] : [3, 20, 4, 21, 22, 23, 24, 25, 26];
    for (const [i, name] of tapLabels.entries()) {
      await click(name);
      await expect(canvas).toHaveAttribute("data-preview-row", String(rows[i]));
      await expect(controls.getByRole("button", { pressed: true })).toHaveText("庆祝");
      await expect(hint.locator("strong")).toHaveText("庆祝");
    }
    await click("AI 跑完");
    await click("办公");
    await expect(canvas).toHaveAttribute("data-preview-row", character === "clawd" ? "52" : "12");
    await expect(bubble).toBeHidden();
  });
}

test("growth decorations toggle live at levels 2–5, leaving the base sprite and clear gutters", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto("/pet.html?state=idle&character=clawd&level=2&growthDecorations=0");
  const root = page.locator("#pet-root");
  const pixels = () => page.locator("#pet-canvas").evaluate((c: HTMLCanvasElement) => {
    // Include the whole head and halo. The independent elliptical ground shadow
    // antialiases slightly differently after Chrome changes canvas backends.
    const ctx = c.getContext("2d")!;
    const data = ctx.getImageData(0, 0, c.width, Math.floor(c.height * .90)).data;
    let hash = 2166136261;
    for (const byte of data) hash = Math.imul(hash ^ byte, 16777619);
    return hash >>> 0;
  });
  await expect(root).toHaveAttribute("data-loaded", "true");
  const bare = await pixels();
  const looks = new Set<number>();
  for (const level of [2, 3, 4, 5]) {
    const snap = snapshotFromQuery("?state=idle&character=clawd&level=" + level);
    await page.evaluate(s => (window as PetDebugWindow).__petApplySnapshot?.(s), snap);
    await expect(root).toHaveAttribute("data-loaded", "true");
    await expect.poll(pixels).not.toBe(bare);
    looks.add(await pixels());
    const gutter = await page.locator("#pet-canvas").evaluate((c: HTMLCanvasElement) => {
      const data = c.getContext("2d")!.getImageData(0, c.height * .7, c.width * .17, c.height * .3).data;
      return data.some((a,i) => i % 4 === 3 && a > 128);
    });
    expect(gutter).toBe(false);
    await page.evaluate(s => (window as PetDebugWindow).__petApplySnapshot?.(s), { ...snap, growthDecorations: false });
    await expect(root).toHaveAttribute("data-level", String(level));
    await expect.poll(pixels).toBe(bare);
  }
  expect(looks.size).toBe(4);
});

for (const [id, labels, rows] of [
  ["deepseek-whale", ["招手", "喷水花", "小跳", "吐泡泡", "摆尾拍水", "开心摇摆", "左右张望", "翻个跟头", "害羞"], [3,20,4,21,22,23,24,25,26]],
  ["gugu-gaga", ["招手", "拍手", "小跳", "躲猫猫", "要抱抱", "扭屁股跳舞", "左右张望", "飞吻", "摔个屁股墩"], [3,20,4,21,22,23,24,25,26]],
  ["codex", ["招手", "小跳", "眯眼笑"], [3,4,8]],
] as const) {
  test(`dashboard taps show and play the named actions for ${id}`, async ({ page }) => {
    await openDashboardPet(page);
    await page.locator(`[data-pet-character="${id}"]`).click();
    const taps = page.getByRole("group", { name: "点一点", exact: true });
    await expect(taps.getByRole("button")).toHaveText([...labels]);
    for (const [i, label] of labels.entries()) {
      await taps.getByRole("button", { name: label, exact: true }).click();
      await expect(page.getByTestId("pet-preview-canvas")).toHaveAttribute("data-preview-row", String(rows[i]));
    }
  });
}
