import { describe, expect, it, vi } from "vitest";
import { app } from "./api";
import { summarizeSessionSpeed } from "./speed";
import { todayIn } from "./range";
import type { AppStatus, Breakdown, Devices, FilterOptions, SessionDetail, SessionPage, Summary, Timeseries } from "./types";

vi.hoisted(() => {
  history.replaceState(null, "", "/?server");
});

const mockMod = await import("./mock");
const { command } = mockMod;

const get = <T,>(path: string, query: Record<string, string> = {}) => command("dashboard_get", { path, query }) as Promise<T>;

const parts = (b: Breakdown) => b.inputTokens + b.outputTokens + b.cacheReadTokens + b.cacheWriteTokens + b.reasoningTokens;

describe("mock backend keeps the API invariants", () => {
  it("preview is private, tool totals match entry totals, and shareTools updates independently", async () => {
    const source = { server: "https://dash.example.com", email: "mock@example.com" };
    const read = () => app.leaderboard(source, "week");
    const initial = await read();
    expect(initial.joined).toBe(false);
    expect(initial.supportsToolUsage).toBe(true);
    expect(initial.shareTools).toBe(false);
    expect(initial.entries.some((entry) => entry.toolTokens === undefined)).toBe(true);
    expect(initial.entries.some((entry) => entry.toolTokens != null && Object.values(entry.toolTokens).includes(0))).toBe(true);
    for (const entry of initial.entries) {
      if (!entry.toolTokens) continue;
      const values = Object.values(entry.toolTokens);
      expect(values).toHaveLength(9);
      expect(values.every((v) => Number.isInteger(v) && v >= 0)).toBe(true);
      expect(values.reduce((sum, v) => sum + v, 0)).toBe(entry.totalTokens);
    }

    const profile = await app.leaderboardPreview(source);
    expect(profile.provider).toBe("github");
    expect(JSON.stringify(profile)).not.toContain(source.email);
    expect((await read()).joined).toBe(false);

    // Join public with default shareTools = false: own row still sees tool breakdown.
    await app.setLeaderboardJoined(source, true, { profile, shareTools: false });
    await app.setLeaderboardJoined(source, true);
    const published = await read();
    expect(published.profile).toEqual(profile);
    expect(published.shareTools).toBe(false);
    expect(published.me?.toolTokens).toBeDefined();
    expect(Object.values(published.me!.toolTokens!).reduce((sum, v) => sum + v, 0)).toBe(published.me!.totalTokens);

    // Toggle only shareTools omits `profile` from IPC identity and preserves the published profile but rotates the alias.
    const spy = vi.spyOn(mockMod, "command");
    await app.setLeaderboardJoined(source, true, { expectedAlias: published.alias!, shareTools: true });
    const shareOnlyCall = spy.mock.calls.find(([cmd]) => cmd === "set_leaderboard_joined");
    expect(shareOnlyCall?.[1]).toEqual({
      source,
      joined: true,
      identity: { expectedAlias: published.alias!, shareTools: true },
    });
    expect("profile" in ((shareOnlyCall?.[1] as { identity: Record<string, unknown> }).identity)).toBe(false);
    spy.mockRestore();

    const sharedPublic = await read();
    expect(sharedPublic.shareTools).toBe(true);
    expect(sharedPublic.alias).not.toBe(published.alias);
    expect(sharedPublic.profile).toEqual(profile);
    // A stale dialog and a second unconfirmed join cannot undo consent.
    await expect(app.setLeaderboardJoined(source, true, { expectedAlias: published.alias!, shareTools: false }))
      .rejects.toMatchObject({ status: 412 });
    await expect(app.setLeaderboardJoined(source, true, { profile: null, shareTools: false }))
      .rejects.toMatchObject({ status: 412 });
    expect(await read()).toEqual(sharedPublic);

    // Switching sign-in method to email changes preview to custom, while shareTools-only update preserves the GitHub profile.
    await command("logout_account", {});
    await command("login_account", {
      server: source.server, email: source.email, code: "123456",
      formFactor: "laptop", name: "MacBook Pro", autostart: true,
    });
    const emailPreview = await app.leaderboardPreview(source);
    expect(emailPreview).toEqual({ provider: "custom", displayName: "", publicId: profile.publicId, avatar: null });
    await app.setLeaderboardJoined(source, true, { expectedAlias: sharedPublic.alias!, shareTools: false });
    const afterMethodSwitch = await read();
    expect(afterMethodSwitch.shareTools).toBe(false);
    expect(afterMethodSwitch.alias).not.toBe(sharedPublic.alias);
    expect(afterMethodSwitch.profile).toEqual(profile);
    await app.setLeaderboardJoined(source, true, { expectedAlias: afterMethodSwitch.alias!, shareTools: true });
    const sharedAgain = await read();

    await expect(app.setLeaderboardJoined({ ...source, email: "other@example.test" }, true, { profile: null }))
      .rejects.toMatchObject({ kind: "account_mismatch" });

    // Switching to anonymous preserves shareTools when shareTools is omitted, and rotates alias.
    await app.setLeaderboardJoined(source, true, { profile: null, expectedAlias: sharedAgain.alias! });
    const anonymous = await read();
    expect(anonymous.joined).toBe(true);
    expect(anonymous.shareTools).toBe(true);
    expect(anonymous.alias).not.toBe(sharedAgain.alias);
    expect(JSON.stringify(anonymous)).not.toContain(profile.publicId);
    expect(anonymous.me?.toolTokens).toBeDefined();

    // Toggle only shareTools while staying anonymous omits profile and rotates the current alias.
    await app.setLeaderboardJoined(source, true, { expectedAlias: anonymous.alias!, shareTools: false });
    const anonymousPrivate = await read();
    expect(anonymousPrivate.alias).not.toBe(anonymous.alias);
    expect(anonymousPrivate.shareTools).toBe(false);
    expect(anonymousPrivate.profile).toBeNull();

    // Leaving resets membership and shareTools.
    await app.setLeaderboardJoined(source, false);
    const left = await read();
    expect(left.joined).toBe(false);
    expect(left.shareTools).toBe(false);
  });

  it("summary total equals its parts and every slice dimension", async () => {
    const summary = await get<Summary>("summary", {});
    expect(summary.totalTokens).toBeGreaterThan(0);
    expect(parts(summary)).toBe(summary.totalTokens);
    for (const slices of [summary.byClient, summary.byModel, summary.byDevice, summary.byProject]) {
      expect(slices.reduce((sum, s) => sum + s.totalTokens, 0)).toBe(summary.totalTokens);
    }
  });

  it("timeseries buckets add up to the summary for the same range", async () => {
    const range = { from: "2026-10-01", to: "2026-11-30" };
    const summary = await get<Summary>("summary", range);
    const series = await get<Timeseries>("timeseries", { ...range, bucket: "day", groupBy: "client" });
    const total = series.series.reduce((sum, s) => sum + s.points.reduce((acc, p) => acc + p.totalTokens, 0), 0);
    expect(total).toBe(summary.totalTokens);
  });

  it("sessions never show a part larger than the total", async () => {
    const page = await get<SessionPage>("sessions", { limit: "200" });
    expect(page.sessions.length).toBeGreaterThan(0);
    for (const s of page.sessions) {
      expect(parts(s)).toBe(s.totalTokens);
      expect(s.cacheReadTokens).toBeLessThanOrEqual(s.totalTokens);
      expect(s.startedAt <= s.lastUsedAt).toBe(true);
    }
    const dsh = page.sessions.find((s) => s.client === "dsh");
    expect(dsh).toBeDefined();
    const detail = await get<SessionDetail>(`sessions/${dsh!.sessionKey}`);
    expect(detail.turns.length).toBeGreaterThan(0);
    expect(detail.turns.every((t) => typeof t.durationComplete === "boolean")).toBe(true);
    expect(detail.turns.some((t) => !t.isSubagent && (t.decodeMs ?? 0) > 0 && t.decodeTokens !== undefined)).toBe(true);
    const detailSummary = summarizeSessionSpeed(detail);
    expect(detailSummary.outputTps).not.toBeNull();
    expect(detailSummary.avgTtftMs).not.toBeNull();
    expect(dsh!.decodeTps).toBeCloseTo(detailSummary.outputTps!, 10);
    expect(detail.session.decodeTps).toBeCloseTo(detailSummary.outputTps!, 10);

    const dshWithSubagents = page.sessions.find((s) => s.client === "dsh" && s.subagentCount > 0);
    expect(dshWithSubagents).toBeDefined();
    const subDetail = await get<SessionDetail>(`sessions/${dshWithSubagents!.sessionKey}`);
    const subSpeed = summarizeSessionSpeed(subDetail).outputTps;
    expect(subSpeed).not.toBeNull();
    expect(dshWithSubagents!.decodeTps).toBeCloseTo(subSpeed!, 10);

    // Unsupported sources (Claude Code, Codex) and estimated sources (Qoder) omit decodeTps.
    const claude = page.sessions.find((s) => s.client === "claude");
    expect(claude).toBeDefined();
    expect(claude!.decodeTps).toBeUndefined();
    const claudeDetail = await get<SessionDetail>(`sessions/${claude!.sessionKey}`);
    expect(summarizeSessionSpeed(claudeDetail).outputTps).toBeNull();
    expect(summarizeSessionSpeed(claudeDetail).unavailableReason).toBe("unsupported_source");

    const estimated = page.sessions.find((s) => s.precision === "estimated");
    expect(estimated).toBeDefined();
    expect(estimated!.decodeTps).toBeUndefined();
    const estDetail = await get<SessionDetail>(`sessions/${estimated!.sessionKey}`);
    expect(summarizeSessionSpeed(estDetail).outputTps).toBeNull();
    expect(estDetail.session.decodeTps).toBeUndefined();

    // Overview byModel provides decodeTps for DSH models (including subagents) and omits it for unsupported models.
    const summary = await get<Summary>("summary", {});
    const dshModel = summary.byModel.find((m) => m.key === "deepseek-v3.2");
    expect(dshModel?.decodeTps).toBeGreaterThan(0);
    const claudeModel = summary.byModel.find((m) => m.key === "claude-sonnet-4-5-20250929");
    expect(claudeModel?.decodeTps).toBeUndefined();

    // Filtering by date range must not cut off timing for session list decodeTps.
    const day = todayIn(page.range.timeZone, new Date(dsh!.lastUsedAt));
    const filteredPage = await get<SessionPage>("sessions", { from: day, to: day, limit: "200" });
    const filteredMatch = filteredPage.sessions.find((s) => s.sessionKey === dsh!.sessionKey);
    expect(filteredMatch?.decodeTps).toBeCloseTo(detailSummary.outputTps!, 10);
  });

  it("device scopes include, exclude and combine with other filters", async () => {
    const range = { from: "2026-06-01", to: "2026-11-30" };
    const all = await get<Summary>("summary", { ...range, deviceScope: "all" });
    const current = await get<Summary>("summary", { ...range, deviceScope: "current" });
    const other = await get<Summary>("summary", { ...range, deviceScope: "other" });
    expect(current.totalTokens).toBeGreaterThan(0);
    expect(other.totalTokens).toBeGreaterThan(0);
    expect(current.totalTokens + other.totalTokens).toBe(all.totalTokens);
    expect(current.byDevice.every((device) => device.key === "dev_mock_mbp")).toBe(true);
    expect(other.byDevice.every((device) => device.key !== "dev_mock_mbp")).toBe(true);
    const combined = await get<Summary>("summary", { ...range, deviceScope: "other", clients: "codex" });
    expect(combined.byClient.map((client) => client.key)).toEqual(["codex"]);
    expect(combined.byDevice.every((device) => device.key !== "dev_mock_mbp")).toBe(true);
    const devices = await get<Devices>("devices", { deviceScope: "other" });
    expect(devices.devices.length).toBeGreaterThan(0);
    expect(devices.devices.every((device) => !device.isCurrent)).toBe(true);
  });

  it("pagination walks every session exactly once", async () => {
    const seen = new Set<string>();
    let cursor: string | undefined;
    let total = 0;
    do {
      const page: SessionPage = await get<SessionPage>("sessions", { limit: "40", ...(cursor ? { cursor } : {}) });
      total = page.total;
      for (const s of page.sessions) {
        expect(seen.has(s.sessionKey)).toBe(false);
        seen.add(s.sessionKey);
      }
      cursor = page.nextCursor;
    } while (cursor);
    expect(seen.size).toBe(total);
  });

  it("syncs device renames into summary and filters, rejects oversized timeseries, and clears account on unpair", async () => {
    await command("rename_device", { deviceId: "dev_mock_mbp", displayName: "工作主力 Mac" });
    const summary = await get<Summary>("summary", {});
    const filters = await get<FilterOptions>("filters", {});
    expect(summary.byDevice.find((d) => d.key === "dev_mock_mbp")?.label).toBe("工作主力 Mac");
    expect(filters.devices.find((d) => d.key === "dev_mock_mbp")?.label).toBe("工作主力 Mac");
    await command("rename_device", { deviceId: "dev_mock_mbp", displayName: "MacBook Pro" });

    await expect(
      get<Timeseries>("timeseries", { from: "2000-01-01", to: "2020-01-01", bucket: "day" }),
    ).rejects.toMatchObject({ kind: "bad_request" });

    const unpaired = await command("unpair_device", {}) as AppStatus;
    expect(unpaired.mode).toBe("local");
    expect(unpaired.server).toBeNull();
    expect(unpaired.accountEmail).toBeNull();
    expect(unpaired.accountProvider).toBeNull();
    expect(unpaired.accountDisplayName).toBeNull();
    expect(unpaired.accountSpace).toBeNull();
    expect(unpaired.accountExpired).toBe(false);
  });

  it("simulates real expiry switching to local and clears accountExpired on re-login, logout, and pairing", async () => {
    vi.resetModules();
    history.replaceState(null, "", "/?server&expired-account");
    const expiredMock = await import("./mock");
    const before = await expiredMock.command("app_status", {}) as AppStatus;
    expect(before.mode).toBe("server");
    expect(before.accountEmail).toBe("mock@example.com");
    expect(before.accountExpired).toBe(false);

    expect(await expiredMock.command("refresh_account", {})).toBeNull();
    const after = await expiredMock.command("app_status", {}) as AppStatus;
    expect(after.mode).toBe("local");
    expect(after.server).toBeNull();
    expect(after.accountEmail).toBeNull();
    expect(after.accountExpired).toBe(true);

    const relogged = await expiredMock.command("login_account", {
      server: "https://tokenlens.online",
      email: "relogged@example.test",
      code: "123456",
      formFactor: "laptop",
      name: "MacBook Pro",
      autostart: true,
    }) as AppStatus;
    expect(relogged.mode).toBe("server");
    expect(relogged.accountEmail).toBe("relogged@example.test");
    expect(relogged.accountExpired).toBe(false);
    expect(await expiredMock.command("refresh_account", {})).toBe("relogged@example.test");

    const loggedOut = await expiredMock.command("logout_account", {}) as AppStatus;
    expect(loggedOut.mode).toBe("local");
    expect(loggedOut.accountEmail).toBeNull();
    expect(loggedOut.accountExpired).toBe(false);

    // Leaderboard 401 with expire-on-board mirrors Rust switching to local and marking expiry.
    vi.resetModules();
    history.replaceState(null, "", "/?server&expire-on-board");
    const boardMock = await import("./mock");
    expect(await boardMock.command("refresh_account", {})).toBe("mock@example.com");
    await expect(
      boardMock.command("leaderboard", { source: { server: "https://dash.example.com", email: "mock@example.com" }, period: "week" }),
    ).rejects.toMatchObject({ kind: "unauthorized" });
    const afterBoard = await boardMock.command("app_status", {}) as AppStatus;
    expect(afterBoard.mode).toBe("local");
    expect(afterBoard.server).toBeNull();
    expect(afterBoard.accountEmail).toBeNull();
    expect(afterBoard.accountExpired).toBe(true);

    // Plain device pairing clears accountExpired as well.
    const paired = await boardMock.command("pair_device", {
      server: "https://own.example.test",
      code: "ABCD-EFGH-1234",
      formFactor: "laptop",
      name: "MacBook Pro",
      autostart: false,
    }) as AppStatus;
    expect(paired.mode).toBe("server");
    expect(paired.accountEmail).toBeNull();
    expect(paired.accountExpired).toBe(false);

    history.replaceState(null, "", "/?server");
  });
});
