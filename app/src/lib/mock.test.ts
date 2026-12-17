import { describe, expect, it, vi } from "vitest";
import { app } from "./api";
import { summarizeSessionSpeed } from "./speed";
import { todayIn } from "./range";
import type { AppStatus, Breakdown, Devices, FilterOptions, SessionDetail, SessionPage, Summary, Timeseries } from "./types";

vi.hoisted(() => {
  history.replaceState(null, "", "/?server");
});

const { command } = await import("./mock");

const get = <T,>(path: string, query: Record<string, string> = {}) => command("dashboard_get", { path, query }) as Promise<T>;

const parts = (b: Breakdown) => b.inputTokens + b.outputTokens + b.cacheReadTokens + b.cacheWriteTokens + b.reasoningTokens;

describe("mock backend keeps the API invariants", () => {
  it("preview is private and membership-only updates preserve the public choice", async () => {
    const source = { server: "https://dash.example.com", email: "mock@example.com" };
    const read = () => app.leaderboard(source, "week");
    const profile = await app.leaderboardPreview(source);
    expect(profile.provider).toBe("github");
    expect(JSON.stringify(profile)).not.toContain(source.email);
    expect((await read()).joined).toBe(false);
    await app.setLeaderboardJoined(source, true, profile);
    await app.setLeaderboardJoined(source, true);
    const published = await read();
    expect(published.profile).toEqual(profile);
    await expect(app.setLeaderboardJoined({ ...source, email: "other@example.test" }, true, null))
      .rejects.toMatchObject({ kind: "account_mismatch" });
    await app.setLeaderboardJoined(source, true, null);
    const anonymous = await read();
    expect(anonymous.joined).toBe(true);
    expect(anonymous.alias).not.toBe(published.alias);
    expect(JSON.stringify(anonymous)).not.toContain(profile.publicId);
    await app.setLeaderboardJoined(source, false);
    expect((await read()).joined).toBe(false);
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
    const measured = page.sessions.find((s) => s.precision === "measured");
    expect(measured).toBeDefined();
    const detail = await get<SessionDetail>(`sessions/${measured!.sessionKey}`);
    expect(detail.turns.length).toBeGreaterThan(0);
    expect(detail.turns.every((t) => typeof t.durationComplete === "boolean")).toBe(true);
    expect(detail.turns.some((t) => !t.isSubagent && t.durationComplete === true && (t.durationMs ?? 0) > 0)).toBe(true);
    const detailSpeed = summarizeSessionSpeed(detail).outputTps;
    expect(detailSpeed).not.toBeNull();
    expect(measured!.outputTps).toBeCloseTo(detailSpeed!, 10);
    expect(detail.session.outputTps).toBeCloseTo(detailSpeed!, 10);

    const withSubagents = page.sessions.find((s) => s.precision === "measured" && s.subagentCount > 0);
    expect(withSubagents).toBeDefined();
    const subDetail = await get<SessionDetail>(`sessions/${withSubagents!.sessionKey}`);
    const subSpeed = summarizeSessionSpeed(subDetail).outputTps;
    expect(subSpeed).not.toBeNull();
    expect(withSubagents!.outputTps).toBeCloseTo(subSpeed!, 10);

    const estimated = page.sessions.find((s) => s.precision === "estimated");
    expect(estimated).toBeDefined();
    expect(estimated!.outputTps).toBeUndefined();
    const estDetail = await get<SessionDetail>(`sessions/${estimated!.sessionKey}`);
    expect(summarizeSessionSpeed(estDetail).outputTps).toBeNull();
    expect(estDetail.session.outputTps).toBeUndefined();

    // Filtering by date range must not cut off timing for session list outputTps.
    const day = todayIn(page.range.timeZone, new Date(measured!.lastUsedAt));
    const filteredPage = await get<SessionPage>("sessions", { from: day, to: day, limit: "200" });
    const filteredMatch = filteredPage.sessions.find((s) => s.sessionKey === measured!.sessionKey);
    expect(filteredMatch?.outputTps).toBeCloseTo(detailSpeed!, 10);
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
  });
});
