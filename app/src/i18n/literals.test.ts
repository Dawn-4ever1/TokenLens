// @vitest-environment node
import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { parseSync } from "rolldown/utils";
import { describe, expect, it } from "vitest";

const app = fileURLToPath(new URL("../../", import.meta.url));
const cjk = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}\p{Script=Bopomofo}\u3000-\u303f\uff01-\uff60\uff61-\uff9f]/u;
const blank = (text: string) => text.replace(/[^\n]/g, " ");

function stripTsComments(file: string, text: string) {
  const parsed = parseSync(file, text);
  expect(parsed.errors, file).toEqual([]);
  for (const { start, end } of parsed.comments.toReversed()) {
    text = text.slice(0, start) + blank(text.slice(start, end)) + text.slice(end);
  }
  return text;
}

/** Tokenise literals before comments/braces so URLs, raw strings and nested comments stay intact. */
function rustProduction(text: string) {
  const token = /(?:br|r)(#*)"(?:[\s\S]*?)"\1|"(?:\\[\s\S]|[^"\\])*"|'(?:\\(?:u\{[\da-fA-F]+\}|x[\da-fA-F]{2}|.)|[^'\\\n])'|\/\/[^\n]*|\/\*|#\s*\[\s*cfg\s*\(\s*test\s*\)\s*\]|[{};]|[a-zA-Z_]\w*|\s+|[\s\S]/gy;
  let depth = 0, testItem = false, result = "";
  for (let match; (match = token.exec(text));) {
    let raw = match[0];
    if (raw === "/*") {
      const delimiter = /\/\*|\*\//g;
      delimiter.lastIndex = token.lastIndex;
      let nesting = 1;
      while (nesting) {
        const next = delimiter.exec(text);
        if (!next) throw Error("unterminated Rust comment");
        nesting += next[0] === "/*" ? 1 : -1;
      }
      token.lastIndex = delimiter.lastIndex;
      raw = text.slice(match.index, token.lastIndex);
      result += blank(raw);
    } else if (raw.startsWith("//")) {
      result += blank(raw);
    } else if (testItem) {
      result += blank(raw);
      if (raw === "{") depth++;
      if ((raw === "}" && --depth === 0) || (raw === ";" && depth === 0)) testItem = false;
    } else if (/^#\s*\[/.test(raw)) {
      testItem = true;
      result += blank(raw);
    } else {
      result += raw;
    }
  }
  return result;
}

function* files(dir: string): Generator<string> {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) yield* files(path);
    else if (entry.isFile()) yield path;
  }
}

// These fields are the built-in character packs' shared Chinese dictionary.
// Imported ZIPs have their own user-provided metadata and never enter this scanner.
function manifestStructure(text: string) {
  const manifest = JSON.parse(text);
  for (const key of ["displayName", "subtitle", "description"]) delete manifest[key];
  for (const clip of manifest.tokenlens?.tapClips ?? []) delete clip.label;
  return JSON.stringify(manifest, null, 2);
}

function scanFile(file: string, text: string) {
  if (/\.[cm]?[jt]sx?$/.test(file)) return stripTsComments(file, text);
  if (file.endsWith(".rs")) return rustProduction(text);
  if (file.endsWith(".css")) {
    // Quotes can contain comment delimiters in a CSS content property.
    return text.replace(/"(?:\\[\s\S]|[^"\\])*"|'(?:\\[\s\S]|[^'\\])*'|\/\*[\s\S]*?\*\//g,
      part => part.startsWith("/*") ? blank(part) : part);
  }
  if (/^src\/assets\/pets\/(own|official)\/[^/]+\/pet\.json$/.test(file)) return manifestStructure(text);
  if (file.endsWith(".svg") || file.endsWith(".html")) {
    text = text.replace(/<!--[\s\S]*?-->/g, blank);
    // Layer IDs in an upstream logo, invisible to users.
    if (file === "src/assets/brands/zai.svg") text = text.replace(/id="图层_[12]"/g, blank);
  }
  return text;
}

describe("UI copy stays in dictionaries", () => {
  it("checks both application source trees", () => {
    const issues: string[] = [];
    for (const path of [...files(join(app, "src")), ...files(join(app, "src-tauri/src")), join(app, "pet.html"), join(app, "pet-card.html"), join(app, "index.html")]) {
      const file = relative(app, path).replaceAll("\\", "/");
      if (file.startsWith("src/i18n/zh-CN/") || file === "src-tauri/src/i18n.rs" ||
          file === "src/lib/mock.ts" || /\.(spec|test)\.[jt]sx?$/.test(file)) continue;
      // Artwork bytes, credits and licensing documents never render as UI copy.
      if (/\.(png|webp|md)$/.test(file)) continue;
      const code = scanFile(file, readFileSync(path, "utf8"));
      code.split("\n").forEach((line, i) => { if (cjk.test(line)) issues.push(file + ":" + (i + 1)); });
    }
    expect(issues).toEqual([]);
  });

  it("preserves literals and production code following a Rust test block", () => {
    const source = '// 注释\n#[cfg(test)] mod tests { fn t() { let _ = r#"}测试"#; } }\n/* 外 /* 内 */ 层 */ fn live() { let _ = "https://例"; }';
    const result = rustProduction(source);
    expect(result).toContain("https://例");
    expect(result).not.toMatch(/[测试注释外内层]/u);
    expect(stripTsComments("demo.tsx", '/* 注释 */ const x = <b>残留</b>;')).toContain("残留");
    expect(cjk.test(scanFile("a.css", 'a { content: "/* 日本語 */"; }'))).toBe(true);
    expect(cjk.test(scanFile("src/assets/pets/own/demo/pet.json", '{"debug":"한국어"}'))).toBe(true);
  });
});
