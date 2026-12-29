import { expect, test, type Page } from "@playwright/test";
import type { PetSnapshot } from "../src/lib/types";
import { snapshotFromQuery } from "../src/pet/previewSnapshot";

type PetWindow = typeof window & {
  __petApplySnapshot: (snapshot: PetSnapshot) => void;
  __petCalls: { cardPointer: string[]; startDragging: number };
};

const start = Date.parse("2026-12-29T12:00:00Z");
const done = (offset = 0): PetSnapshot["notice"] => ({
  kind: "agentDone", shownAt: new Date(start + offset).toISOString(), text: "Done",
});
const push = (page: Page, query = "", notice?: PetSnapshot["notice"]) => page.evaluate((s) => {
  (window as PetWindow).__petApplySnapshot({ ...s, generatedAt: new Date().toISOString() });
}, { ...snapshotFromQuery("?character=lensy&bubbles=0&" + query), notice });
const calls = (page: Page) => page.evaluate(() => (window as PetWindow).__petCalls);
const pointer = (page: Page, type: string, buttons: number, clientX = 60) =>
  page.locator("#pet-canvas").dispatchEvent(type, { button: 0, buttons, clientX, clientY: 90 });

test.beforeEach(async ({ page }) => {
  await page.clock.install({ time: new Date(start - 60_000) });
  await page.clock.pauseAt(new Date(start));
  await page.goto("/pet.html?character=lensy&bubbles=0");
  await expect(page.locator("#pet-root")).toHaveAttribute("data-loaded", "true");
});

test("clearing an error restores only the remaining completion bubble and wave", async ({ page }) => {
  const root = page.locator("#pet-root"), bubble = page.locator("#pet-bubble");
  await push(page, "", done());
  await expect(root).toHaveAttribute("data-row", "3");
  await page.clock.runFor(1_000);
  await push(page, "livePose=error", done());
  await expect(bubble).toContainText("Qoder");
  await page.clock.runFor(1_000);
  await push(page, "", done());
  expect(await bubble.textContent()).toBe("Done");
  expect(await root.getAttribute("data-row")).toBe("3");
  await page.clock.runFor(999);
  expect(await root.getAttribute("data-row")).toBe("3");
  await page.clock.runFor(1);
  expect(await root.getAttribute("data-row")).toBe("0");
  await page.clock.runFor(4_999);
  expect(await bubble.textContent()).toBe("Done");
  await page.clock.runFor(1);
  await expect(bubble).toBeHidden();
  await push(page, "livePose=error", done());
  await push(page, "", done());
  await expect(bubble).toBeHidden();
});

test("an error owns all ten seconds and suppresses completion while the pose persists", async ({ page }) => {
  const bubble = page.locator("#pet-bubble");
  await push(page, "livePose=error");
  await page.clock.runFor(5_000);
  await push(page, "livePose=error", done(5_000));
  await page.clock.runFor(4_999);
  expect(await bubble.textContent()).toContain("Qoder");
  await page.clock.runFor(1);
  await push(page, "livePose=error", done(5_000));
  await expect(bubble).toBeHidden();
  await push(page, "", done(5_000));
  expect(await bubble.textContent()).toBe("Done");
  await page.clock.runFor(3_000);
  await expect(bubble).toBeHidden();
});

test("waiting heartbeats preserve the 12s and 24s waves", async ({ page }) => {
  const root = page.locator("#pet-root");
  await push(page, "livePose=waiting");
  for (let cycle = 0; cycle < 2; ++cycle) {
    await page.clock.runFor(11_999);
    await push(page, "livePose=waiting");
    expect(await root.getAttribute("data-row")).toBe("6");
    await page.clock.runFor(1);
    expect(await root.getAttribute("data-row")).toBe("3");
  }
});

test("held re-entry after blur defers card enter on the first live snapshot", async ({ page }) => {
  await pointer(page, "pointerenter", 0);
  await pointer(page, "pointerdown", 1);
  await pointer(page, "pointerleave", 1);
  await page.evaluate(() => window.dispatchEvent(new Event("blur")));
  await pointer(page, "pointerenter", 1);
  await push(page, "liveRunning=1");
  expect((await calls(page)).cardPointer).toEqual([]);
  await pointer(page, "pointermove", 0);
  await push(page, "liveRunning=1");
  expect((await calls(page)).cardPointer).toEqual(["enter"]);
});

test("a swallowed pointerup restores hover without restarting the run or pinning", async ({ page }) => {
  const root = page.locator("#pet-root");
  await pointer(page, "pointerenter", 0);
  await push(page, "liveRunning=1");
  await pointer(page, "pointerdown", 1);
  await pointer(page, "pointermove", 1, 25);
  expect((await calls(page)).cardPointer).toEqual(["enter", "leave"]);
  await page.clock.runFor(1_200);
  await pointer(page, "pointermove", 0, 20);
  expect(await root.getAttribute("data-dragging")).toBe("false");
  await pointer(page, "pointermove", 0, 15);
  await page.clock.runFor(1_500);
  expect((await calls(page)).cardPointer).toEqual(["enter", "leave", "enter"]);
  await pointer(page, "pointerdown", 1);
  await pointer(page, "pointerup", 0);
  expect((await calls(page)).cardPointer).toEqual(["enter", "leave", "enter", "pin"]);
});

test("each held drag move renews the 1200ms stop and a window release restores hover", async ({ page }) => {
  const root = page.locator("#pet-root");
  await pointer(page, "pointerenter", 0);
  await push(page, "liveRunning=1");
  await pointer(page, "pointerdown", 1);
  await pointer(page, "pointermove", 1, 30);
  await page.clock.runFor(900);
  await pointer(page, "pointermove", 1, 15);
  await page.clock.runFor(1_199);
  expect(await root.getAttribute("data-dragging")).toBe("true");
  await page.clock.runFor(1);
  expect(await root.getAttribute("data-dragging")).toBe("false");
  await push(page, "liveRunning=1");
  expect((await calls(page)).cardPointer).toEqual(["enter", "leave"]);
  await page.evaluate(() => window.dispatchEvent(new PointerEvent("pointermove", { buttons: 0 })));
  expect((await calls(page)).cardPointer).toEqual(["enter", "leave", "enter"]);
});

test("losing a press before the drag threshold never turns a released move into a tap or drag", async ({ page }) => {
  await pointer(page, "pointerenter", 0);
  await push(page, "liveRunning=1");
  await pointer(page, "pointerdown", 1);
  await pointer(page, "pointermove", 0, 15);
  await pointer(page, "pointerup", 0);
  expect(await calls(page)).toMatchObject({ startDragging: 0, cardPointer: ["enter"] });
});

test("legacy hover recovers after a lost release without leaving the canvas", async ({ page }) => {
  await pointer(page, "pointerenter", 0);
  await pointer(page, "pointerdown", 1);
  await pointer(page, "pointermove", 1, 20);
  await pointer(page, "pointermove", 0, 25);
  await page.clock.runFor(300);
  expect(await page.locator("#pet-hover-card").isVisible()).toBe(true);
});
