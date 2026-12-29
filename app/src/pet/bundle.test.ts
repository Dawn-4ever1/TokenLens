// @vitest-environment node
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "vite";
import { describe, expect, it } from "vitest";

const PET_DIR = dirname(fileURLToPath(import.meta.url));
const APP_DIR = resolve(PET_DIR, "../..");
const PET_HTML = join(APP_DIR, "pet.html");
const PET_CARD_HTML = join(APP_DIR, "pet-card.html");
// Budget reflects bilingual dictionaries + T111 livePose badges, waiting wakeups, and hover/pin bridge (still zero React/ECharts/Radix).
const MAX_PET_JS_BYTES = 36 * 1024;
const MAX_CARD_JS_BYTES = 22 * 1024; // Lightweight zero-React companion task card (demo snapshot lazy-loaded).

describe("pet entry bundle budget and dependency isolation", () => {
  it("contains zero imports of React, ECharts or Radix anywhere under src/pet/", () => {
    const files = readdirSync(PET_DIR).filter((name) => name.endsWith(".ts") && !name.endsWith(".test.ts"));
    expect(files.length).toBeGreaterThan(0);
    for (const file of files) {
      const content = readFileSync(join(PET_DIR, file), "utf8");
      expect(content, `${file} must not import React`).not.toMatch(/from\s+["']react(-dom)?["']/);
      expect(content, `${file} must not import ECharts`).not.toMatch(/from\s+["']echarts/);
      expect(content, `${file} must not import Radix`).not.toMatch(/from\s+["']@radix-ui\//);
    }
  });

  it("builds pet.html within the initial JS budget JS with no echarts or react-dom in the bundle", async () => {
    // Run a fast in-memory Vite build of pet.html so this check passes even on a clean checkout before `npm run build`.
    const result = await build({
      configFile: false,
      root: APP_DIR,
      logLevel: "silent",
      build: {
        write: false,
        target: "safari15",
        sourcemap: false,
        rollupOptions: {
          input: { pet: PET_HTML },
        },
      },
    });

    const outputs = Array.isArray(result) ? result.flatMap((r) => r.output) : "output" in result ? result.output : [];
    const htmlAsset = outputs.find((item) => item.type === "asset" && item.fileName === "pet.html");
    expect(htmlAsset).toBeDefined();
    const html = htmlAsset && htmlAsset.type === "asset" ? String(htmlAsset.source) : "";

    const initialJsRefs = [...html.matchAll(/(?:src|href)="\/(assets\/[^"]+\.js)"/g)].map((m) => m[1]!);
    expect(initialJsRefs.length).toBeGreaterThan(0);

    let initialBytes = 0;
    for (const ref of initialJsRefs) {
      const chunk = outputs.find((item) => item.type === "chunk" && item.fileName === ref);
      expect(chunk, `missing built chunk ${ref}`).toBeDefined();
      if (chunk && chunk.type === "chunk") {
        initialBytes += Buffer.byteLength(chunk.code, "utf8");
        expect(chunk.code).not.toMatch(/echarts|react-dom|react\.production/i);
      }
    }
    expect(initialBytes).toBeLessThan(MAX_PET_JS_BYTES);

    // Also inspect all emitted JS chunks for pet.html to confirm neither echarts nor react-dom ever entered the graph.
    for (const item of outputs) {
      if (item.type === "chunk") {
        expect(item.code).not.toMatch(/echarts|react-dom|react\.production/i);
      }
    }

    // If a full multi-entry `dist/pet.html` has been built on disk, verify its exact initial JS footprint too.
    const distPetHtml = join(APP_DIR, "dist/pet.html");
    if (existsSync(distPetHtml)) {
      const diskHtml = readFileSync(distPetHtml, "utf8");
      const diskRefs = [...diskHtml.matchAll(/(?:src|href)="\/(assets\/[^"]+\.js)"/g)].map((m) => m[1]!);
      let diskBytes = 0;
      for (const ref of diskRefs) {
        const full = join(APP_DIR, "dist", ref);
        diskBytes += statSync(full).size;
        const code = readFileSync(full, "utf8");
        expect(code).not.toMatch(/echarts|react-dom|react\.production/i);
      }
      expect(diskBytes).toBeLessThan(MAX_PET_JS_BYTES);
    }
  });

  it("builds pet-card.html cleanly without React, ECharts or Radix within budget", async () => {
    const result = await build({
      configFile: false,
      root: APP_DIR,
      logLevel: "silent",
      build: {
        write: false,
        target: "safari15",
        sourcemap: false,
        rollupOptions: {
          input: { petCard: PET_CARD_HTML },
        },
      },
    });

    const outputs = Array.isArray(result) ? result.flatMap((r) => r.output) : "output" in result ? result.output : [];
    const htmlAsset = outputs.find((item) => item.type === "asset" && item.fileName === "pet-card.html");
    expect(htmlAsset).toBeDefined();
    const html = htmlAsset && htmlAsset.type === "asset" ? String(htmlAsset.source) : "";

    const initialJsRefs = [...html.matchAll(/(?:src|href)="\/(assets\/[^"]+\.js)"/g)].map((m) => m[1]!);
    expect(initialJsRefs.length).toBeGreaterThan(0);

    let initialBytes = 0;
    for (const ref of initialJsRefs) {
      const chunk = outputs.find((item) => item.type === "chunk" && item.fileName === ref);
      expect(chunk, `missing built chunk ${ref}`).toBeDefined();
      if (chunk && chunk.type === "chunk") {
        initialBytes += Buffer.byteLength(chunk.code, "utf8");
        expect(chunk.code).not.toMatch(/echarts|react-dom|react\.production/i);
      }
    }
    expect(initialBytes).toBeLessThan(MAX_CARD_JS_BYTES);

    const distCardHtml = join(APP_DIR, "dist/pet-card.html");
    if (existsSync(distCardHtml)) {
      const diskHtml = readFileSync(distCardHtml, "utf8");
      const diskRefs = [...diskHtml.matchAll(/(?:src|href)="\/(assets\/[^"]+\.js)"/g)].map((m) => m[1]!);
      let diskBytes = 0;
      for (const ref of diskRefs) {
        const full = join(APP_DIR, "dist", ref);
        diskBytes += statSync(full).size;
        const code = readFileSync(full, "utf8");
        expect(code).not.toMatch(/echarts|react-dom|react\.production/i);
      }
      expect(diskBytes).toBeLessThan(MAX_CARD_JS_BYTES);
    }
  });
});
