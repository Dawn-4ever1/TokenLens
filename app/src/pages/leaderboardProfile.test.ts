import { describe, expect, it } from "vitest";
import type { Leaderboard, LeaderboardProfile } from "@/lib/types";
import { LEADERBOARD_TOOLS, pendingChangeNotice, sumToolTokens, validateCustomDisplayName } from "./leaderboardProfile";

const profile: LeaderboardProfile = {
  publicId: "TLID-0123456789AB", provider: "custom", displayName: "Sample",
  avatar: "data:image/jpeg;base64,AAAA",
};
const board: Leaderboard = {
  period: "today", from: "2026-12-16", to: "2026-12-16", timeZone: "UTC",
  joined: true, alias: "TL-0123456789", participantCount: 1, entries: [], me: null,
  supportsProfiles: true, supportsToolUsage: true, shareTools: false, profile,
};

describe("leaderboard identity", () => {
  it("keeps the nine leaderboard tool columns in the required order", () => {
    expect(LEADERBOARD_TOOLS.map((tool) => tool.key)).toEqual([
      "claude", "codex", "antigravity", "dsh", "zcode", "qoder", "opencode", "cursor", "other",
    ]);
    expect(LEADERBOARD_TOOLS.map((tool) => tool.label)).toEqual([
      "Claude Code", "Codex", "Antigravity", "DSH", "ZCode", "Qoder", "OpenCode", "Cursor", "其他",
    ]);
    expect(sumToolTokens({
      claude: 10, codex: 20, antigravity: 30, dsh: 0, zcode: 5, qoder: 0, opencode: 1, cursor: 2, other: 3,
    })).toBe(71);
  });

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

  it("checks whether a shareTools update took effect after a lost reply", () => {
    expect(pendingChangeNotice({ ...board, profile: null, shareTools: true }, { joined: true, mode: "anonymous", shareTools: true })).toBeNull();
    expect(pendingChangeNotice({ ...board, profile: null, shareTools: false }, { joined: true, mode: "anonymous", shareTools: true })).toBe("notApplied");
    expect(pendingChangeNotice({ ...board, shareTools: true }, { joined: true, mode: "public", profile, shareTools: true })).toBeNull();
    expect(pendingChangeNotice({ ...board, shareTools: false }, { joined: true, mode: "public", profile, shareTools: true })).toBe("notApplied");
    // shareTools-only updates confirm only when both shareTools and existing identity match.
    expect(pendingChangeNotice({ ...board, shareTools: true }, { joined: true, mode: "keep", profile, shareTools: true })).toBeNull();
    expect(pendingChangeNotice({ ...board, shareTools: false }, { joined: true, mode: "keep", profile, shareTools: true })).toBe("notApplied");
    expect(pendingChangeNotice({ ...board, profile: null, shareTools: true }, { joined: true, mode: "keep", profile, shareTools: true })).toBe("notApplied");
    expect(pendingChangeNotice({ ...board, profile: { ...profile, provider: "google", displayName: "G User" }, shareTools: false }, { joined: true, mode: "keep", profile, shareTools: false })).toBe("notApplied");
    expect(pendingChangeNotice({ ...board, profile: null, shareTools: true }, { joined: true, mode: "keep", profile: null, shareTools: true })).toBeNull();
    expect(pendingChangeNotice({ ...board, joined: false, profile: null, shareTools: false }, { joined: true, mode: "keep", profile, shareTools: false })).toBe("notApplied");
    // Combined privacy edits (identity + shareTools) confirm only when both changes took effect.
    const reencoded = { ...profile, avatar: "data:image/jpeg;base64,BBBB" };
    expect(pendingChangeNotice({ ...board, profile: reencoded, shareTools: true }, { joined: true, mode: "public", profile, shareTools: true })).toBe("checkAvatar");
    expect(pendingChangeNotice({ ...board, profile: reencoded, shareTools: false }, { joined: true, mode: "public", profile, shareTools: true })).toBe("notApplied");
    expect(pendingChangeNotice({ ...board, profile: null, shareTools: false }, { joined: true, mode: "anonymous", shareTools: false })).toBeNull();
    expect(pendingChangeNotice({ ...board, profile: null, shareTools: true }, { joined: true, mode: "anonymous", shareTools: false })).toBe("notApplied");
    // A legacy read can confirm an identity, but cannot confirm an explicit sharing choice.
    const legacy = { ...board, supportsToolUsage: undefined, shareTools: undefined, profile: null };
    expect(pendingChangeNotice(legacy, { joined: true, mode: "anonymous" })).toBeNull();
    expect(pendingChangeNotice(legacy, { joined: true, mode: "anonymous", shareTools: false })).toBe("unconfirmed");
    expect(pendingChangeNotice(legacy, { joined: true, mode: "keep", profile: null, shareTools: true })).toBe("unconfirmed");
  });

  it("rejects address separators and control characters before trimming", () => {
    for (const ch of ["@", "\uFF20", "\uFE6B", "\u2028", "\u2029", "\u206F", "\n"]) {
      expect(validateCustomDisplayName("Sample" + ch).ok).toBe(false);
    }
    expect(validateCustomDisplayName("  Sample  ")).toEqual({ ok: true, value: "Sample" });
  });
});
