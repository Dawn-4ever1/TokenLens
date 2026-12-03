import { describe, expect, it, vi } from "vitest";
import { drawHead } from "./headArt";

describe("head sticker coordinates in a single sprite cell", () => {
  const art = {
    sheet: { naturalWidth: 60, naturalHeight: 240 } as HTMLImageElement,
    rows: [[[25, 55, .3, 24, 14], [42, 51, -.4, 20, 12], null]] as import("./headArt").HeadAnchors,
    pixel: false,
  };
  function context() {
    const calls = { translate: vi.fn(), rotate: vi.fn(), drawImage: vi.fn() };
    return { calls, ctx: calls as unknown as CanvasRenderingContext2D };
  }
  it("plants the band on each contact, bounds the moving stalks and freezes repeated frames", () => {
    const { calls, ctx } = context();
    drawHead(ctx, art, 0, 0, 3, false);
    drawHead(ctx, art, 0, 1, 3, false);
    expect(calls.translate.mock.calls).toEqual([[25,55],[42,51]]);
    expect(calls.rotate.mock.calls[2]).toEqual([-.4]);
    expect(calls.rotate.mock.lastCall?.[0]).toBeCloseTo(-8 * Math.PI / 180);
    drawHead(ctx, art, 0, 1, 3, false);
    expect(calls.rotate.mock.lastCall?.[0]).toBeCloseTo(-8 * Math.PI / 180);
    drawHead(ctx, art, 0, 1, 3, true);
    expect(calls.rotate.mock.lastCall).toEqual([0]);
  });
  it("uses the silver and gold layers independently and omits an unlocatable frame", () => {
    const { calls, ctx } = context();
    for (const level of [2, 4, 5] as const) drawHead(ctx, art, 0, 1, level, false);
    expect(calls.drawImage.mock.calls.map(args => args[2])).toEqual([0,144,192]);
    drawHead(ctx, art, 0, 2, 5, false);
    expect(calls.drawImage).toHaveBeenCalledTimes(3);
  });
  it("snaps upright pixel stickers to whole cells but keeps rotated ones exact", () => {
    const { calls, ctx } = context();
    const pixel = { ...art, pixel: true, rows: [[[18, 20.5, 0, 12, 8], [29.9, 23.85, 1.38, 10.8, 5]]] as import("./headArt").HeadAnchors };
    drawHead(ctx, pixel, 0, 0, 2, false);
    drawHead(ctx, pixel, 0, 1, 2, false);
    expect(calls.translate.mock.calls).toEqual([[18, 21], [29.9, 23.85]]);
  });
});
