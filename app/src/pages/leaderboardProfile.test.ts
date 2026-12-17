import { describe, expect, it } from "vitest";
import type { Leaderboard, LeaderboardProfile } from "@/lib/types";
import { pendingChangeNotice, validateCustomDisplayName } from "./leaderboardProfile";

const profile: LeaderboardProfile = {
  publicId: "TLID-0123456789AB", provider: "custom", displayName: "Sample",
  avatar: "data:image/jpeg;base64,AAAA",
};
const board: Leaderboard = {
  period: "today", from: "2026-12-16", to: "2026-12-16", timeZone: "UTC",
  joined: true, alias: "TL-0123456789", participantCount: 1, entries: [], me: null,
  supportsProfiles: true, profile,
};

describe("leaderboard identity", () => {
  it("asks for visual confirmation only when a custom avatar could have been re-encoded", () => {
    const target = { joined: true, mode: "public", profile } as const;
    const reencoded = { ...profile, avatar: "data:image/jpeg;base64,BBBB" };
    expect(pendingChangeNotice(board, target)).toBeNull();
    expect(pendingChangeNotice({ ...board, profile: reencoded }, target)).toBe("checkAvatar");
    for (const other of [
      { ...reencoded, displayName: "Changed" }, { ...profile, avatar: null },
      { ...reencoded, publicId: "TLID-0123456789AC" }, null,
    ]) {
      expect(pendingChangeNotice({ ...board, profile: other }, target)).toBe("notApplied");
    }
    expect(pendingChangeNotice({ ...board, profile: { ...reencoded, provider: "google" } },
      { ...target, profile: { ...profile, provider: "google" } })).toBe("notApplied");
  });

  it("rejects address separators and control characters before trimming", () => {
    for (const ch of ["@", "\uFF20", "\uFE6B", "\u2028", "\u2029", "\u206F", "\n"]) {
      expect(validateCustomDisplayName("Sample" + ch).ok).toBe(false);
    }
    expect(validateCustomDisplayName("  Sample  ")).toEqual({ ok: true, value: "Sample" });
  });
});
