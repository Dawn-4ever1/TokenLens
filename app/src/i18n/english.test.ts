import { afterEach, describe, expect, it } from "vitest";
import { dateTime, duration, relativeTime } from "../lib/format";
import { projectName, spaceName } from "../lib/labels";
import { windowLabel } from "../lib/quota";
import { setLocale } from "./locale";
import { sessionDrawerText } from "./zh-CN/sessionDrawer";
import { calendarText } from "./zh-CN/calendar";
import { PET_CATALOG } from "../pet/catalog";
import type { PetManifestRaw } from "../pet/manifest";

afterEach(() => setLocale("zh-CN"));
describe("English display values", () => {
  it("uses American dates, 24-hour time, and Monday-first calendar labels", () => {
    setLocale("en");
    const at = Date.UTC(2026,11,11,14,5);
    expect(dateTime(at,"UTC")).toBe("Dec 11, 14:05");
    expect(dateTime(at,"UTC",false,true)).toBe("Dec 11, 2026");
    expect(calendarText().monthTitle({year:2026,month:12})).toBe("December 2026");
    expect(relativeTime(null)).toBe("never");
    expect(relativeTime(at,at + 2*86400000)).toBe("2 days ago");
    expect(duration(185000)).toBe("3 min 5 s");
    expect(windowLabel({minutes:300,scope:null})).toBe("5-hour");
  });
  it("punctuates complete and truncated turn counts", () => {
    setLocale("en");
    expect(sessionDrawerText().visibleTurns({ count: 1, truncated: false })).toBe("(1 turn)");
    expect(sessionDrawerText().visibleTurns({ count: 2, truncated: true })).toBe("(2 turns, truncated)");
    setLocale("zh-CN");
    expect(sessionDrawerText().visibleTurns({ count: 2, truncated: true })).toBe("（2 轮，已截断）");
  });
  it("changes only generated names, preserving real user input", () => {
    setLocale("en");
    expect(projectName("abcdef0123456","项目 abcdef01")).toBe("Project abcdef01");
    expect(projectName("abcdef0123456","项目 abcdef02")).toBe("项目 abcdef02");
    expect(spaceName("我的空间")).toBe("My space");
    expect(spaceName("我的空间 2")).toBe("我的空间 2");
  });
  it("provides an English name and each original tap index for every bundled character", () => {
    const meta = import.meta.glob<PetManifestRaw>("../assets/pets/{own,official}/*/pet.json", { eager:true, import:"default" });
    for (const raw of Object.values(meta)) {
      expect(raw.locales?.en?.displayName).toBeTruthy();
      if (raw.subtitle) expect(raw.locales?.en?.subtitle).toBeTruthy();
      if (raw.description) expect(raw.locales?.en?.description).toBeTruthy();
      const before = raw.tokenlens?.tapClips ?? [];
      const en = raw.locales?.en?.tapLabels ?? [];
      expect(en).toHaveLength(before.length);
      expect(en.every(v => v.trim().length > 0)).toBe(true);
      setLocale("en");
      const character = PET_CATALOG.find(c => c.id === raw.id)!;
      expect(character.name).toBe(raw.locales?.en?.displayName);
      expect(character.tapClips?.map(c => c.label) ?? []).toEqual(en);
      expect(character.tapClips?.map(c => c.row) ?? []).toEqual(before.map(c => c.row));
    }
  });
});
