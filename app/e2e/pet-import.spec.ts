import { readFileSync } from "node:fs";
import { expect, test } from "@playwright/test";

test("ZIP preview failure, explicit import, gallery persistence and webview waving", async ({ page }) => {
  const key = `custom-${"a".repeat(56)}`;
  const title = "  雪糕 <玩家>\n 第 2 行  ";
  const prompt = readFileSync(new URL("../src/i18n/zh-CN/import-prompt.txt", import.meta.url), "utf8");
  await page.addInitScript(({ key, title }) => {
    localStorage.setItem("tokenlens.page.v1", JSON.stringify("pet"));
    const pack = {
      key,
      id: "clawd",
      displayName: title,
      description: "",
      spriteVersionNumber: 2,
      frames: [7, 8, 8, 4, 5, 8, 6, 6, 6, 8, 8],
      thumbnailUrl: "",
    };
    const art = (atlas = false) => {
      const canvas = document.createElement("canvas");
      canvas.width = atlas ? 1536 : 72;
      canvas.height = atlas ? 2288 : 78;
      const ctx = canvas.getContext("2d")!;
      ctx.fillStyle = "#008f10";
      if (atlas) {
        for (const [row, count] of pack.frames.entries()) {
          for (let col = 0; col < count; col += 1) {
            ctx.fillRect(col * 192 + 70, row * 208 + 80, 60, 55);
          }
        }
      } else {
        ctx.fillRect(18, 18, 36, 36);
      }
      return canvas.toDataURL();
    };
    const makePack = () => ({ ...pack, thumbnailUrl: art() });
    const browser = window as unknown as Record<string, unknown>;
    browser.__TAURI_INTERNALS__ = {
      transformCallback: () => 0,
      invoke: async (command: string, args: Record<string, unknown> = {}) => {
        if (command.startsWith("plugin:event|")) return 0;
        if (command === "plugin:clipboard-manager|write_text") {
          sessionStorage.setItem("pet-import-e2e-clipboard", String(args.text));
          return;
        }
        if (command === "pet_import_archive_preview") {
          if (args.archive !== btoa("valid ZIP fixture")) throw { kind: "pet_zip_invalid" };
          return { pack: makePack(), waveUrls: Array.from({ length: 4 }, () => art()) };
        }
        if (command === "pet_import_catalog") return localStorage.getItem("e2e-imported-pet") ? [makePack()] : [];
        if (command === "pet_import_sprite" || command === "pet_selected_imported_sprite") {
          if (!localStorage.getItem("e2e-imported-pet")) throw { kind: "pet_pack_missing" };
          return { key, frames: pack.frames, spriteVersionNumber: 2, spriteUrl: art(true) };
        }
        // Reuse the app's normal fake dashboard for everything outside this feature.
        const mockPath = new URL("/src/lib/mock.ts", location.href).href;
        const mock = await import(mockPath);
        if (command === "pet_import_archive_commit") {
          if (args.key !== key || args.archive !== btoa("valid ZIP fixture")) throw { kind: "pet_preview_missing" };
          localStorage.setItem("e2e-imported-pet", key);
          return mock.command("set_pet_settings", { settings: { character: key } });
        }
        return mock.command(command, args);
      },
    };
    browser.__TAURI_EVENT_PLUGIN_INTERNALS__ = { unregisterListener: () => undefined };
  }, { key, title });

  await page.goto("/?server");
  const gallery = page.getByTestId("pet-gallery");
  const importButton = page.getByRole("button", { name: "导入 ZIP", exact: true });
  await expect(gallery.locator('[role="radio"][aria-checked="true"]')).toHaveCount(1);
  const original = await gallery.locator('[role="radio"][aria-checked="true"]').getAttribute("data-pet-character");
  await importButton.click();

  const dialog = page.getByRole("dialog", { name: "导入 ZIP" });
  const file = dialog.getByLabel("宠物 ZIP 文件");
  const confirm = dialog.getByRole("button", { name: "导入并使用" });
  await expect(confirm).toBeDisabled();
  await dialog.getByRole("button", { name: "复制生成提示词" }).click();
  await expect(dialog.getByRole("status")).toHaveText("已复制");
  expect(await page.evaluate(() => sessionStorage.getItem("pet-import-e2e-clipboard"))).toBe(prompt);

  await file.setInputFiles({ name: "broken.zip", mimeType: "application/zip", buffer: Buffer.from("broken") });
  await expect(dialog.getByRole("alert")).toHaveText("无法读取宠物 ZIP。请确认压缩包完整，且没有加密。");
  await expect(confirm).toBeDisabled();
  await file.setInputFiles({ name: "pet.zip", mimeType: "application/zip", buffer: Buffer.from("valid ZIP fixture") });
  await expect(confirm).toBeEnabled();
  expect(await dialog.getByTestId("import-pet-title").textContent()).toBe(title);
  expect(await dialog.getByTestId("import-pet-description").textContent()).toBe("");
  await expect(dialog.getByText("待机", { exact: true })).toBeVisible();
  await dialog.getByRole("button", { name: "播放挥手" }).click();
  await dialog.getByRole("button", { name: "取消" }).click();
  await expect(dialog).toHaveCount(0);
  expect(await page.evaluate(() => localStorage.getItem("e2e-imported-pet"))).toBeNull();
  await expect(gallery.locator('[role="radio"][aria-checked="true"]')).toHaveAttribute("data-pet-character", original!);

  await importButton.click();
  await expect(confirm).toBeDisabled();
  await file.setInputFiles({ name: "pet.zip", mimeType: "application/zip", buffer: Buffer.from("valid ZIP fixture") });
  await expect(confirm).toBeEnabled();
  await confirm.click();
  await expect(dialog).toHaveCount(0);
  const custom = gallery.getByRole("radio", { name: "雪糕 <玩家> 第 2 行" });
  await expect(custom).toHaveText(/自定义/);
  await expect(custom).toHaveAttribute("aria-checked", "true");
  const cardTitle = custom.locator(`span[title]`);
  expect(await cardTitle.textContent()).toBe(title);
  expect((await cardTitle.boundingBox())!.height).toBeLessThanOrEqual(21);

  await page.reload();
  await expect(custom).toHaveAttribute("aria-checked", "true");
  await expect(page.locator('canvas[data-preview-loaded="true"]')).toBeVisible();

  for (const [name, prop] of Object.entries({办公:"work", 专注办公:"focus", 坐下:"sit", 吃饭:"eat", 喝水:"drink", 躺下:"lie", 盖被睡觉:"sleep", 伸懒腰:"stretch", 打哈欠:"yawn"})) {
    await page.getByRole("button", { name, exact:true }).click();
    await expect(page.getByTestId("pet-preview-canvas")).toHaveAttribute("data-preview-prop", prop);
  }
  await page.goto("/pet.html");
  const root = page.locator("#pet-root");
  await expect(root).toHaveAttribute("data-character", key);
  const canvas = page.locator("#pet-canvas");
  const greenPixels = () => canvas.evaluate((element: HTMLCanvasElement) => {
    const { width, height } = element;
    const pixels = element.getContext("2d")!.getImageData(0, 0, width, height).data;
    for (let i = 0; i < pixels.length; i += 4) {
      if (pixels[i]! < 15 && pixels[i + 1]! > 100 && pixels[i + 2]! < 30 && pixels[i + 3]! > 200) return true;
    }
    return false;
  });
  await expect.poll(greenPixels).toBe(true);
  await page.clock.install();
  await canvas.dispatchEvent("pointerdown", { button: 0, buttons: 1, clientX: 10, clientY: 10 });
  await canvas.dispatchEvent("pointerup", { button: 0, clientX: 10, clientY: 10 });
  await expect(root).toHaveAttribute("data-row", "3");
  await page.clock.runFor(333);
  await expect(root).toHaveAttribute("data-col", "3");
  expect(await greenPixels()).toBe(true);
  await page.clock.runFor(111);
  await expect(root).toHaveAttribute("data-row", "0");
});

declare global {
  interface Window {
    __petImportTest: {
      select(character: string, revision: number): void;
      requests(): number;
      finish(index: number, key?: string): void;
    };
  }
}

test("rapid pet switching ignores stale requests and re-import refreshes the same selection", async ({ page }) => {
  const custom = `custom-${"b".repeat(56)}`;
  await page.addInitScript(() => {
    let snapshot = {
      character: "clawd",
      appearanceRevision: 0,
      generatedAt: "0",
      size: "medium",
      clickThrough: false,
      bubbles: false,
      state: "idle",
      oneShot: null,
      badges: {},
      growth: { level: 1 },
    };
    let onSnapshot: (event: { payload: typeof snapshot }) => void;
    const requests: Array<(key?: string) => void> = [];
    const browser = window as unknown as Record<string, unknown>;
    browser.__TAURI_INTERNALS__ = {
      transformCallback: (callback: typeof onSnapshot) => { onSnapshot = callback; return 1; },
      invoke: (command: string) => {
        if (command === "plugin:event|listen") return Promise.resolve(1);
        if (command === "pet_snapshot") return Promise.resolve(snapshot);
        if (command === "pet_selected_imported_sprite") {
          return new Promise((resolve, reject) => {
            requests.push((key) => {
              if (!key) { reject({ kind: "pet_pack_missing" }); return; }
              const canvas = document.createElement("canvas");
              canvas.width = 1536;
              canvas.height = 2288;
              const context = canvas.getContext("2d")!;
              context.fillStyle = "green";
              context.fillRect(70, 80, 50, 50);
              resolve({ key, spriteUrl: canvas.toDataURL(), frames: Array(11).fill(1), spriteVersionNumber: 2 });
            });
          });
        }
        return Promise.resolve();
      },
    };
    window.__petImportTest = {
      select(character, appearanceRevision) {
        snapshot = { ...snapshot, character, appearanceRevision, generatedAt: String(performance.now()) };
        onSnapshot({ payload: snapshot });
      },
      requests: () => requests.length,
      finish: (index, key) => requests[index]!(key),
    };
  });
  await page.goto("/pet.html");
  const root = page.locator("#pet-root");
  await expect(root).toHaveAttribute("data-character", "clawd");
  const count = () => page.evaluate(() => window.__petImportTest.requests());

  await page.evaluate((key) => window.__petImportTest.select(key, 1), custom);
  await expect.poll(count).toBe(1);
  await page.evaluate((key) => {
    const pet = window.__petImportTest;
    pet.select("clawd", 2);
    pet.select(key, 3);
    pet.finish(0);
  }, custom);
  await expect.poll(count).toBe(2);
  await page.evaluate((key) => window.__petImportTest.select(key, 3), custom);
  expect(await count()).toBe(2);

  await page.evaluate(() => window.__petImportTest.finish(1));
  await expect.poll(count).toBe(3);
  await page.evaluate(() => window.__petImportTest.finish(2));
  await expect(root).toHaveAttribute("data-character", "lensy");
  expect(await count()).toBe(3);

  await page.evaluate((key) => window.__petImportTest.select(key, 4), custom);
  await expect.poll(count).toBe(4);
  await page.evaluate((key) => window.__petImportTest.finish(3, key), custom);
  await expect(root).toHaveAttribute("data-character", custom);
  await page.evaluate((key) => window.__petImportTest.select(key, 5), custom);
  await expect.poll(count).toBe(5);
  await page.evaluate((key) => window.__petImportTest.finish(4, key), custom);
  await expect(root).toHaveAttribute("data-character", custom);
});

test("custom pet cards support bottom-right deletion with confirmation, error handling, and fallback to lensy", async ({ page }) => {
  const packA = { key: `custom-${"1".repeat(56)}`, displayName: "  小狐狸\n 一号  " };
  const packB = { key: `custom-${"2".repeat(56)}`, displayName: "小企鹅 二号" };
  const errors: string[] = [];
  page.on("console", (message) => {
    if (message.type() === "error") errors.push(message.text());
  });
  page.on("pageerror", (error) => errors.push(error.message));

  await page.addInitScript(({ packA, packB }) => {
    localStorage.setItem("tokenlens.page.v1", JSON.stringify("pet"));
    const frames = [7, 8, 8, 4, 5, 8, 6, 6, 6, 8, 8];
    const art = (color: string, atlas = false) => {
      const canvas = document.createElement("canvas");
      canvas.width = atlas ? 1536 : 72;
      canvas.height = atlas ? 2288 : 78;
      const ctx = canvas.getContext("2d")!;
      ctx.fillStyle = color;
      if (atlas) {
        for (const [row, count] of frames.entries()) {
          for (let col = 0; col < count; col += 1) {
            ctx.fillRect(col * 192 + 70, row * 208 + 80, 60, 55);
          }
        }
      } else {
        ctx.fillRect(18, 18, 36, 36);
      }
      return canvas.toDataURL();
    };
    const allPacks = [
      { key: packA.key, id: "fox", displayName: packA.displayName, description: "未选中的自定义形象", spriteVersionNumber: 2, frames, color: "#cc5500" },
      { key: packB.key, id: "penguin", displayName: packB.displayName, description: "当前选中的自定义形象", spriteVersionNumber: 2, frames, color: "#0066aa" },
    ];
    if (!sessionStorage.getItem("e2e-delete-seeded")) {
      localStorage.setItem("e2e-imported-pets", JSON.stringify([packA.key, packB.key]));
      sessionStorage.setItem("tokenlens.mock.pet-settings", JSON.stringify({
        enabled: false,
        character: packB.key,
        size: "medium",
        bubbles: true,
        hoverCard: true,
        clickThrough: false,
        macAllSpaces: true,
      }));
      sessionStorage.setItem("e2e-delete-seeded", "1");
    }
    const readKeys = (): string[] => {
      try {
        return JSON.parse(localStorage.getItem("e2e-imported-pets") ?? "[]") as string[];
      } catch {
        return [];
      }
    };
    const makePack = (entry: typeof allPacks[number]) => ({
      key: entry.key,
      id: entry.id,
      displayName: entry.displayName,
      description: entry.description,
      spriteVersionNumber: entry.spriteVersionNumber,
      frames: entry.frames,
      thumbnailUrl: art(entry.color),
    });
    const browser = window as unknown as Record<string, unknown>;
    browser.__TAURI_INTERNALS__ = {
      transformCallback: () => 0,
      invoke: async (command: string, args: Record<string, unknown> = {}) => {
        if (command.startsWith("plugin:event|")) return 0;
        if (command === "pet_import_catalog") {
          const keys = readKeys();
          return allPacks.filter((entry) => keys.includes(entry.key)).map(makePack);
        }
        if (command === "pet_import_sprite" || command === "pet_selected_imported_sprite") {
          const keys = readKeys();
          const entry = allPacks.find((item) => item.key === args.key && keys.includes(item.key));
          if (!entry) throw { kind: "pet_pack_missing" };
          return { key: entry.key, frames: entry.frames, spriteVersionNumber: 2, spriteUrl: art(entry.color, true) };
        }
        const mockPath = new URL("/src/lib/mock.ts", location.href).href;
        const mock = await import(mockPath);
        if (command === "pet_import_delete") {
          const targetKey = String(args.key ?? "");
          if (sessionStorage.getItem("e2e-delete-fail-once") === "1") {
            sessionStorage.removeItem("e2e-delete-fail-once");
            throw { kind: "pet_pack_delete" };
          }
          const keys = readKeys();
          if (!keys.includes(targetKey)) throw { kind: "pet_pack_missing" };
          localStorage.setItem("e2e-imported-pets", JSON.stringify(keys.filter((k) => k !== targetKey)));
          const current = (await mock.command("pet_settings", {})) as { character: string };
          if (current.character === targetKey) {
            return mock.command("set_pet_settings", { settings: { character: "lensy" } });
          }
          return current;
        }
        return mock.command(command, args);
      },
    };
    browser.__TAURI_EVENT_PLUGIN_INTERNALS__ = { unregisterListener: () => undefined };
  }, { packA, packB });

  await page.setViewportSize({ width: 1200, height: 900 });
  await page.goto("/?server");
  const gallery = page.getByTestId("pet-gallery");
  const cardA = gallery.locator(`[data-pet-character="${packA.key}"]`);
  const cardB = gallery.locator(`[data-pet-character="${packB.key}"]`);
  const deleteA = gallery.locator(`[data-pet-delete="${packA.key}"]`);
  const deleteB = gallery.locator(`[data-pet-delete="${packB.key}"]`);

  await expect(cardA).toBeVisible();
  await expect(cardB).toHaveAttribute("aria-checked", "true");
  await expect(gallery.locator("[data-pet-delete]")).toHaveCount(2);
  for (const builtin of ["clawd", "lensy", "deepseek-whale", "codex", "gugu-gaga"]) {
    await expect(gallery.locator(`[data-pet-delete="${builtin}"]`)).toHaveCount(0);
  }

  // Verify bottom-right placement, zero badge overlap, and zero horizontal overflow across 1440 / 1200 / 900.
  for (const width of [1440, 1200, 900]) {
    await page.setViewportSize({ width, height: 800 });
    const hasOverflow = await page.evaluate(() => {
      const root = document.documentElement;
      const main = document.querySelector("main");
      return root.scrollWidth > root.clientWidth || (main ? main.scrollWidth > main.clientWidth + 1 : false);
    });
    expect(hasOverflow).toBe(false);

    for (const [card, del] of [[cardA, deleteA], [cardB, deleteB]] as const) {
      const cardBox = (await card.boundingBox())!;
      const delBox = (await del.boundingBox())!;
      const badgeBox = (await card.getByText("自定义", { exact: true }).boundingBox())!;
      expect(delBox.x).toBeGreaterThanOrEqual(cardBox.x + cardBox.width / 2);
      expect(delBox.y).toBeGreaterThanOrEqual(cardBox.y + cardBox.height / 2);
      expect(delBox.x + delBox.width).toBeLessThanOrEqual(cardBox.x + cardBox.width + 1);
      expect(delBox.y + delBox.height).toBeLessThanOrEqual(cardBox.y + cardBox.height + 1);
      const overlaps =
        badgeBox.x < delBox.x + delBox.width &&
        badgeBox.x + badgeBox.width > delBox.x &&
        badgeBox.y < delBox.y + delBox.height &&
        badgeBox.y + badgeBox.height > delBox.y;
      expect(overlaps).toBe(false);
    }
  }

  await page.setViewportSize({ width: 1200, height: 900 });

  // Deleting an unselected card opens confirmation without selecting it; cancelling keeps everything intact.
  await deleteA.click();
  const dialog = page.getByRole("dialog", { name: "删除自定义形象？" });
  await expect(dialog).toBeVisible();
  expect(await dialog.getByTestId("delete-pet-name").textContent()).toBe(packA.displayName.trim());
  await expect(dialog.getByText("这是当前正在使用的形象，删除后会自动切换回「小镜」。")).toHaveCount(0);
  await expect(cardA).toHaveAttribute("aria-checked", "false");
  await expect(cardB).toHaveAttribute("aria-checked", "true");
  await dialog.getByRole("button", { name: "取消" }).click();
  await expect(dialog).toHaveCount(0);
  await expect(cardA).toBeVisible();
  await expect(cardB).toHaveAttribute("aria-checked", "true");

  // Confirming deletion of the unselected card removes it, keeps active pet unchanged, and persists across reload.
  await deleteA.click();
  await expect(dialog).toBeVisible();
  await dialog.getByRole("button", { name: "确认删除" }).click();
  await expect(dialog).toHaveCount(0);
  await expect(cardA).toHaveCount(0);
  await expect(deleteA).toHaveCount(0);
  await expect(cardB).toHaveAttribute("aria-checked", "true");
  await expect(page.getByTestId("pet-preview-canvas")).toHaveAttribute("data-preview-character", packB.key);

  await page.reload();
  await expect(cardA).toHaveCount(0);
  await expect(cardB).toHaveAttribute("aria-checked", "true");

  // Deleting the currently selected card shows the fallback notice, handles error, and switches to lensy on retry.
  const growthBefore = await page.getByTestId("pet-growth-summary").innerText();
  expect(growthBefore).toContain("3,590");

  await page.evaluate(() => sessionStorage.setItem("e2e-delete-fail-once", "1"));
  await deleteB.click();
  await expect(dialog).toBeVisible();
  expect(await dialog.getByTestId("delete-pet-name").textContent()).toBe(packB.displayName);
  await expect(dialog.getByText("这是当前正在使用的形象，删除后会自动切换回「小镜」。")).toBeVisible();

  await dialog.getByRole("button", { name: "确认删除" }).click();
  await expect(dialog).toBeVisible();
  await expect(dialog.getByRole("alert")).toHaveText("无法删除这个自定义形象，请检查本机存储后重试。");
  await expect(cardB).toBeVisible();
  await expect(cardB).toHaveAttribute("aria-checked", "true");

  // Retry succeeds: card removed, cleanly switched to lensy, no unavailable-fallback banner, XP preserved, persists across reload.
  await dialog.getByRole("button", { name: "确认删除" }).click();
  await expect(dialog).toHaveCount(0);
  await expect(cardB).toHaveCount(0);
  await expect(gallery.locator("[data-pet-delete]")).toHaveCount(0);
  const lensy = gallery.locator('[data-pet-character="lensy"]');
  await expect(lensy).toHaveAttribute("aria-checked", "true");
  await expect(page.getByTestId("pet-preview-canvas")).toHaveAttribute("data-preview-character", "lensy");
  await expect(page.getByText(/当前不可用，已自动回退/)).toHaveCount(0);
  await expect(page.getByTestId("pet-growth-summary")).toHaveText(growthBefore, { useInnerText: true });

  await page.reload();
  await expect(cardB).toHaveCount(0);
  await expect(gallery.locator("[data-pet-delete]")).toHaveCount(0);
  await expect(lensy).toHaveAttribute("aria-checked", "true");
  await expect(page.getByTestId("pet-preview-canvas")).toHaveAttribute("data-preview-character", "lensy");
  await expect(page.getByText(/当前不可用，已自动回退/)).toHaveCount(0);
  await expect(page.getByTestId("pet-growth-summary")).toHaveText(growthBefore, { useInnerText: true });
  expect(errors).toEqual([]);
});
