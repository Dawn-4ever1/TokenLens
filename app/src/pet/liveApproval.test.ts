import { createElement } from "react";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { app } from "@/lib/api";
import * as petSettings from "@/lib/petSettings";
import type { PetLiveStatus, PetSettings } from "@/lib/types";
import { Pet } from "@/pages/Pet";
import { snapshotFromQuery } from "./previewSnapshot";

vi.mock("@/lib/status", () => ({ useStatus: () => ({ status: null }) }));

const settings: PetSettings = {
  enabled: true, character: "lensy", size: "medium", bubbles: true, agentDoneReminder: true,
  t3LiveEnabled: false, hookClaudeEnabled: true, hookQoderEnabled: true, hookCodexEnabled: false,
  inlineApprovalEnabled: true, doneMinDurationSecs: 60, soundEnabled: false, systemNotificationMode: "off",
  idleLife: "normal", growthDecorations: true, hoverCard: true, clickThrough: false, macAllSpaces: true,
};
const live: PetLiveStatus = {
  hooks: { claude: "connected", qoder: "connected", codex: "notInstalled", inlineApprovalEnabled: true },
  t3: { kind: "notFound" },
  liveCounts: { waiting: 1, error: 0, running: 0, total: 1 },
  liveTasks: [{
    id: "q1", channel: "hook", tool: "qoder", toolLabel: "Qoder", title: "Build", project: "demo",
    subagents: 0, phase: "waitingApproval", elapsedSecs: 1,
    approval: { requestId: "r1", actionLabel: "Build", canInlineAllow: true, canInlineDeny: true, highRisk: false, armed: true },
  }],
};

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => { resolve = done; });
  return { promise, resolve: (value: T) => act(async () => resolve(value)) };
}

const tick = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
const tasks = () => within(screen.getByTestId("pet-live-tasks"));
const allow = () => tasks().getByRole<HTMLButtonElement>("button", { name: /^(允许|稍候…)$/ });
const hook = (client: string, name: string) =>
  within(screen.getByTestId("pet-hook-row-" + client)).getByRole("button", { name });
const refresh = () => fireEvent.click(screen.getByRole("button", { name: "刷新状态" }));
const terminalOnly = () => expect(tasks().getAllByRole("button").map((b) => b.textContent)).toEqual(["回终端核对"]);

async function open(status = live) {
  vi.useFakeTimers();
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(null);
  const snapshot = snapshotFromQuery("?character=lensy");
  vi.spyOn(app, "petGrowth").mockResolvedValue(snapshot.growth);
  vi.spyOn(app, "petSnapshot").mockResolvedValue(snapshot);
  vi.spyOn(app, "petSettings").mockResolvedValue(settings);
  vi.spyOn(app, "petNotificationStatus").mockResolvedValue({ state: "supported", bundleReady: true });
  const read = vi.spyOn(app, "petLiveStatus").mockResolvedValue(status);
  await act(async () => { render(createElement(Pet)); });
  await tick(500);
  expect(allow().disabled).toBe(false);
  return read.mockClear();
}

afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.useRealTimers(); });

async function expectFreshCooldown() {
  await tick(399);
  expect(allow().disabled).toBe(true);
  await tick(1);
  expect(allow().disabled).toBe(false);
}

async function setHidden(hidden: boolean) {
  vi.spyOn(document, "hidden", "get").mockReturnValue(hidden);
  await act(async () => { document.dispatchEvent(new Event("visibilitychange")); });
}

it("two pending saves hold Allow until both settle", async () => {
  await open();
  const size = deferred<PetSettings>(), idle = deferred<PetSettings>();
  const save = vi.spyOn(app, "setPetSettings").mockReturnValueOnce(size.promise).mockReturnValueOnce(idle.promise);
  fireEvent.click(screen.getByRole("radio", { name: "大" }));
  fireEvent.click(screen.getByRole("radio", { name: "安静" }));
  expect(save).toHaveBeenCalledTimes(2);
  await tick(1_500);
  await size.resolve({ ...settings, size: "large" });
  await tick(509);
  expect(allow().disabled).toBe(true); // t=2009: second save is still outstanding.
  await tick(410);
  await idle.resolve({ ...settings, size: "large", idleLife: "quiet" });
  await expectFreshCooldown();
});

it("a pending settings save outlives Hook removal", async () => {
  await open();
  const remove = deferred<PetSettings>(), size = deferred<PetSettings>();
  vi.spyOn(app, "petHookUninstall").mockReturnValue(remove.promise);
  vi.spyOn(app, "setPetSettings").mockReturnValue(size.promise);
  fireEvent.click(hook("claude", "一键撤回"));
  fireEvent.click(screen.getByRole("radio", { name: "大" }));
  await remove.resolve({ ...settings, hookClaudeEnabled: false });
  await tick(500);
  expect(allow().disabled).toBe(true);
  await size.resolve({ ...settings, hookClaudeEnabled: false, size: "large" });
  await expectFreshCooldown();
});

it("successful five-second polls keep Allow armed", async () => {
  const read = await open();
  const button = allow();
  read.mockResolvedValue(structuredClone(live));
  await tick(4_500);
  expect(read).toHaveBeenCalledTimes(1);
  expect(allow()).toBe(button);
  expect(button.disabled).toBe(false);
});

it("a failed poll hides both decisions and recovery restarts the 400ms cooldown", async () => {
  const read = await open();
  read.mockRejectedValueOnce(new Error("offline"));
  await tick(4_500);
  terminalOnly();
  await tick(5_000);
  await expectFreshCooldown();
});

it("returning after ten minutes hidden reads immediately and waits for a fresh approval", async () => {
  const read = await open();
  const fresh = deferred<PetLiveStatus>();
  read.mockReturnValueOnce(fresh.promise);
  await setHidden(true);
  await tick(10 * 60_000);
  expect(read).not.toHaveBeenCalled();
  await setHidden(false);
  expect.soft(read).toHaveBeenCalledTimes(1);
  await tick(450);
  terminalOnly();
  await fresh.resolve(live);
  await expectFreshCooldown();
});

it("a pre-hide reply arriving after a failed foreground refresh cannot restore approval", async () => {
  const read = await open();
  const old = deferred<PetLiveStatus>();
  read.mockReturnValueOnce(old.promise).mockRejectedValueOnce(new Error("offline"));
  refresh();
  await setHidden(true);
  await setHidden(false);
  await old.resolve(live);
  await tick(450);
  terminalOnly();
  expect(read).toHaveBeenCalledTimes(2);
});

it("neither a pending read nor a Hook change while hidden can replace the foreground read", async () => {
  const read = await open();
  const old = deferred<PetLiveStatus>(), remove = deferred<PetSettings>();
  read.mockReturnValueOnce(old.promise);
  refresh();
  vi.spyOn(app, "petHookUninstall").mockReturnValue(remove.promise);
  fireEvent.click(hook("claude", "一键撤回"));
  await setHidden(true);
  await old.resolve(live);
  terminalOnly();
  await remove.resolve({ ...settings, hookClaudeEnabled: false });
  terminalOnly();
  read.mockClear();
  await setHidden(false);
  expect(read).toHaveBeenCalledTimes(1);
  await expectFreshCooldown();
});

it("reinstalling Qoder cannot revive a terminal-completed approval while reads fail", async () => {
  const read = await open();
  const old = deferred<PetLiveStatus>();
  read.mockReturnValueOnce(old.promise).mockRejectedValue(new Error("offline"));
  refresh();
  // Claude stays installed, so the inline setting is still on after Qoder is reinstalled.
  vi.spyOn(app, "petHookUninstall").mockResolvedValue({ ...settings, hookQoderEnabled: false });
  vi.spyOn(app, "petHookInstall").mockResolvedValue(settings);
  await act(async () => { fireEvent.click(hook("qoder", "一键撤回")); });
  expect(screen.queryByTestId("pet-live-tasks")).toBeNull();
  await act(async () => { fireEvent.click(hook("qoder", "开启")); });
  await old.resolve(live);
  await tick(500);
  terminalOnly();
  read.mockResolvedValue({ ...live, liveTasks: [], liveCounts: { waiting: 0, error: 0, running: 0, total: 0 } });
  await act(async () => { refresh(); });
  expect(screen.queryByTestId("pet-live-tasks")).toBeNull();
});

it("external settings changes invalidate earlier reads even when another channel stays on", async () => {
  const useSettings = petSettings.usePetSettings;
  let accept!: (next: PetSettings) => void;
  vi.spyOn(petSettings, "usePetSettings").mockImplementation(() => {
    const state = useSettings();
    accept = state.accept; // Same entry point as the tray's pet://settings event.
    return state;
  });
  const read = await open();
  const old = deferred<PetLiveStatus>(), next = deferred<PetLiveStatus>();
  read.mockReturnValueOnce(old.promise).mockReturnValueOnce(next.promise);
  refresh();
  await act(async () => accept({ ...settings, t3LiveEnabled: true }));
  await old.resolve(live);
  terminalOnly();
  await next.resolve(live);
  await expectFreshCooldown();
});

it("a successful Hook repair invalidates approvals even with identical settings", async () => {
  const read = await open({ ...live, hooks: { ...live.hooks, claude: "stalePath" } });
  vi.spyOn(app, "petHookRepair").mockResolvedValue({ ...settings });
  const updated = deferred<PetLiveStatus>();
  read.mockReturnValue(updated.promise);
  await act(async () => { fireEvent.click(hook("claude", "修复路径")); });
  terminalOnly();
  await updated.resolve(live);
  await expectFreshCooldown();
});
