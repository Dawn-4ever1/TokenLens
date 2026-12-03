import { addDays, daysBetween, weekStart } from "./range";
import type { Direction } from "./settings";
import { cnCompact, type ShareModel, truncateUnits } from "./shareModel";
import { monthEnd } from "./subscriptions";

export interface CardStyle {
  direction: Direction;
  dark: boolean;
}
interface Ink {
  bg: string;
  panel: string;
  text: string;
  sub: string;
  line: string;
  accent: string;
  heat: string[];
}
const inks: Record<Direction, [Ink, Ink]> = {
  editorial: [
    {
      bg: "#F9F6EF",
      panel: "#FFFDF8",
      text: "#242D37",
      sub: "#555F69",
      line: "#DBD9D0",
      accent: "#A54B30",
      heat: ["#E9E4D9", "#EEC9AB", "#E19A73", "#C66A48", "#99472F"],
    },
    {
      bg: "#222321",
      panel: "#2D2D29",
      text: "#F6F2E9",
      sub: "#C5BEB4",
      line: "#4E4C46",
      accent: "#FFB090",
      heat: ["#373630", "#60473D", "#925E49", "#CE8360", "#FFB090"],
    },
  ],
  graphite: [
    {
      bg: "#EFF3F5",
      panel: "#F9FBFC",
      text: "#152B38",
      sub: "#45606C",
      line: "#C4D2D8",
      accent: "#006B60",
      heat: ["#DCE5E8", "#ACD5C9", "#70B4A4", "#338C7C", "#00695E"],
    },
    {
      bg: "#131A21",
      panel: "#1B252D",
      text: "#E9F5F6",
      sub: "#ABC1C8",
      line: "#384852",
      accent: "#78DFC4",
      heat: ["#29363F", "#284E48", "#337D69", "#56AB91", "#84E4C8"],
    },
  ],
  paper: [
    {
      bg: "#F4F0E5",
      panel: "#F9F6EC",
      text: "#292B27",
      sub: "#666251",
      line: "#CDC6B5",
      accent: "#82532E",
      heat: ["#E4DFD0", "#D2BFA1", "#B39C79", "#947651", "#725535"],
    },
    {
      bg: "#24231F",
      panel: "#302E28",
      text: "#F0ECDD",
      sub: "#CEC6B1",
      line: "#504C42",
      accent: "#E5C59B",
      heat: ["#39372E", "#5F5542", "#8B795A", "#BEA47F", "#E5C59B"],
    },
  ],
};
const sans =
  "-apple-system, BlinkMacSystemFont, 'PingFang SC', 'Segoe UI', 'Microsoft YaHei UI', 'Helvetica Neue', Arial, sans-serif";
const serif = "'Songti SC', STSong, 'Noto Serif CJK SC', 'Source Han Serif SC', SimSun, serif";
const mono = "'SF Mono', ui-monospace, 'Cascadia Mono', Menlo, Consolas, monospace";
const escape = (s: string) => s.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");

/** Self-contained SVG. Coordinates are print pixels, independent of WebView zoom and CSS. */
export function buildShareCardSvg(m: ShareModel, style: CardStyle): string {
  const p = inks[style.direction][style.dark ? 1 : 0];
  const terminal = style.direction === "graphite", paper = style.direction === "paper";
  const corner = terminal ? 0 : paper ? 2 : 22;
  const titleFont = paper ? serif : sans, numFont = terminal ? mono : titleFont;
  const out = [
    `<svg xmlns="http://www.w3.org/2000/svg" width="1080" height="1440" viewBox="0 0 1080 1440" font-family="${sans}">`,
  ];
  const rect = (x: number, y: number, w: number, h: number, fill: string, r = 0) =>
    out.push(`<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="${r}" fill="${fill}"/>`);
  const circle = (x: number, y: number, r: number, color: string) =>
    out.push(`<circle cx="${x}" cy="${y}" r="${r}" fill="${color}"/>`);
  const text = (x: number, y: number, s: string, size: number, color = p.text, weight = 400, font = sans, end = false) =>
    out.push(
      `<text x="${x}" y="${y}" fill="${color}" font-size="${size}" font-weight="${weight}" font-family="${font}"${
        end ? ' text-anchor="end"' : ""
      }>${escape(s)}</text>`,
    );
  const rule = (y: number, color = p.line, h = 2) => rect(72, y, 936, h, color);
  rect(0, 0, 1080, 1440, p.bg);
  rect(72, 72, 46, 46, p.accent, terminal ? 2 : 12);
  circle(95, 95, 14, p.bg);
  circle(95, 95, 8, p.accent);
  text(132, 106, "TokenLens", 32, p.text, 700);
  text(1008, 104, m.periodLabel, 24, p.sub, 500, numFont, true);
  rule(142, paper ? p.text : p.line, paper ? 4 : 2);
  text(72, 222, m.title, 54, p.text, 700, titleFont);
  text(72, 277, "总 tokens", 24, p.sub, 500);
  text(68, 378, m.tokens, m.tokens.length > 13 ? 78 : 104, p.accent, 700, numFont);
  text(72, 430, m.detail, 30, p.text, 500);

  let y = 460;
  if (m.roi) {
    const roi = m.roi, h = 136 + Math.max(1, roi.items.length) * 30;
    rect(72, y, 936, h, p.panel, corner);
    rect(72, y + 22, 5, h - 44, p.accent, 2);
    text(103, y + 43, roi.cost ?? "订阅回本", 25, p.sub);
    text(100, y + 108, roi.label, 52, p.accent, 700, numFont);
    roi.items.forEach((item, i) => {
      text(104, y + 144 + i * 30, truncateUnits(item.name, 30), 23, p.text);
      text(973, y + 144 + i * 30, item.label, 23, p.text, 600, numFont, true);
    });
    y += h + 30;
  } else y += 28;
  const metrics: [string, number][] = [["活跃天数", m.active], ["最长连续天数", m.streak], ["会话数", m.sessions], [
    "用过的工具",
    m.toolCount,
  ]];
  metrics.forEach(([label, n], i) => {
    const x = 72 + i * 234;
    if (i) rect(x - 12, y + 4, 2, 71, p.line);
    text(x + 4, y + 25, label, 23, p.sub);
    const v = cnCompact(n);
    text(x + 4, y + 78, v, v.length > 7 ? 33 : 44, p.text, 650, numFont);
  });
  y += m.roi ? 103 : 160;
  rule(y);
  y += 51;
  const ranking = (x: number, label: string, rows: ShareModel["tools"]) => {
    text(x, y, label, 29, p.text, 650, titleFont);
    rows.forEach((r, i) => {
      const line = y + 49 + i * 48;
      circle(x + 7, line - 9, 6, r.color);
      text(x + 25, line, truncateUnits(r.name, 16), 23);
      text(x + 431, line, Math.round(100 * r.fraction) + "%", 22, p.sub, 500, numFont, true);
      rect(x + 25, line + 9, 406, 4, p.line, 2);
      rect(x + 25, line + 9, 406 * Math.min(1, r.fraction), 4, r.color, 2);
    });
  };
  ranking(72, "常用工具", m.tools);
  ranking(572, "常用模型", m.models);
  y += m.roi ? 256 : 296;
  text(72, y, "活跃记录", 29, p.text, 650, titleFont);
  const activity = new Map(m.activity.map((d) => [d.date, d.totalTokens]));
  const max = Math.max(1, ...activity.values());
  const level = (date: string) => Math.ceil(Math.min(1, (activity.get(date) ?? 0) / max) * 4);
  const weekday = ["一", "二", "三", "四", "五", "六", "日"];
  if (m.period === "week") {
    weekday.forEach((w, i) => {
      const date = addDays(m.from, i), h = Math.max(3, ((activity.get(date) ?? 0) / max) * 74);
      const x = 83 + i * 134;
      rect(x, y + 94 - h, 94, h, p.heat[level(date)]!, terminal ? 0 : 4);
      text(x + 24, y + 124, "周" + w, 20, p.sub);
    });
  } else if (m.period === "year") {
    const end = m.from.slice(0, 4) + "-12-31";
    const monday = weekStart(m.from);
    // A leap year starting Sunday spans 54 ISO weeks. Shift just that grid's
    // first column by a day so December 31 still fits in the 53-column card.
    const first = daysBetween(monday, end) >= 53 * 7 ? addDays(monday, 1) : monday;
    const step = 936 / 53;
    for (let i = 0; i < 53 * 7; i++) {
      const date = addDays(first, i);
      const color = date < m.from || date > end ? p.bg : p.heat[level(date)]!;
      rect(72 + Math.floor(i / 7) * step, y + 17 + i % 7 * 15, step - 3, 12, color, 2);
    }
  } else {
    const start = weekStart(m.from);
    const end = Number(monthEnd(m.from).slice(8));
    const offset = daysBetween(start, m.from);
    weekday.forEach((w, i) => text(74 + i * 134, y + 24, w, 17, p.sub));
    for (let i = 0; i < end; i++) {
      const date = addDays(m.from, i), index = i + offset;
      const x = 72 + index % 7 * 134, top = y + 30 + Math.floor(index / 7) * 19;
      rect(x, top, 128, 16, p.heat[level(date)]!, 2);
    }
  }
  if (m.rhythm) text(72, 1308, m.rhythm, 25, p.accent, 600, titleFont);
  rule(1332);
  text(72, 1368, "tokenlens.online", 24, p.text, 650);
  text(
    1008,
    1368,
    (m.deviceCount >= 2 ? `跨 ${m.deviceCount} 台电脑 · ` : "") + `统计 ${m.toolCount} 款 AI 编程工具 · 只读本机记录`,
    21,
    p.sub,
    400,
    sans,
    true,
  );
  return out.join("") + "</svg>";
}

/** Use data: URLs throughout: the desktop CSP permits data: images, not blob: images. */
export async function rasterizeShareCard(svg: string): Promise<string> {
  const img = new Image();
  await new Promise<void>((resolve, reject) => {
    img.onload = () => resolve();
    img.onerror = () => reject(new Error("svg"));
    img.src = "data:image/svg+xml;charset=utf-8," + encodeURIComponent(svg);
  });
  const canvas = document.createElement("canvas");
  canvas.width = 1080;
  canvas.height = 1440;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("canvas");
  ctx.drawImage(img, 0, 0);
  const blob = await new Promise<Blob>((resolve, reject) =>
    canvas.toBlob((b) => b ? resolve(b) : reject(new Error("png")), "image/png")
  );
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(new Error("png"));
    reader.readAsDataURL(blob);
  });
}
