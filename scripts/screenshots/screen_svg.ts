/**
 * A blessed screen as an SVG picture of a terminal window: what the screen
 * holds, cell by cell, with its colours. Box-drawing characters are drawn as
 * lines, so borders join whatever font the reader has; every run of text is
 * given its width, so columns stay aligned.
 */
import blessed from "blessed";

const CELL_WIDTH = 8.4;
const CELL_HEIGHT = 18;
const FONT_SIZE = 14;
const PADDING = 14;
const TITLE_BAR = 34;

/** a dark theme (One Dark): the 16 base colours, then the xterm 256-colour cube and greys */
const BASE = [
  "#1e2127", "#e06c75", "#98c379", "#d19a66", "#61afef", "#c678dd", "#56b6c2", "#abb2bf",
  "#5c6370", "#ef7b84", "#a9d18e", "#e5c07b", "#74bdf7", "#d78ce8", "#6fc6d1", "#ffffff",
];
const DEFAULT_FG = "#c8ccd4";
const DEFAULT_BG = "#23272e";

function xterm(index: number): string {
  if (index < 16) return BASE[index];
  if (index < 232) {
    const i = index - 16;
    const level = (n: number) => (n === 0 ? 0 : 55 + n * 40);
    const hex = (n: number) => level(n).toString(16).padStart(2, "0");
    return `#${hex(Math.floor(i / 36))}${hex(Math.floor(i / 6) % 6)}${hex(i % 6)}`;
  }
  const grey = (8 + (index - 232) * 10).toString(16).padStart(2, "0");
  return `#${grey}${grey}${grey}`;
}

interface Style {
  fg: string;
  bg: string | undefined;
  bold: boolean;
  underline: boolean;
  invisible: boolean;
}

/** blessed packs a cell's attributes as flags << 18 | fg << 9 | bg; 0x1ff is the terminal's default colour */
function styleOf(attr: number): Style {
  const bg = attr & 0x1ff;
  const fg = (attr >> 9) & 0x1ff;
  const flags = attr >> 18;
  let fore = fg === 0x1ff ? DEFAULT_FG : xterm(fg);
  let back = bg === 0x1ff ? undefined : xterm(bg);
  if (flags & 8) {
    // inverse
    const f = fore;
    fore = back ?? DEFAULT_BG;
    back = f;
  }
  return { fg: fore, bg: back, bold: !!(flags & 1), underline: !!(flags & 2), invisible: !!(flags & 16) };
}

/** the segments of a box-drawing character: which of its four arms it has */
const BOX: Record<string, string> = {
  "─": "lr", "│": "ud", "┌": "rd", "┐": "ld", "└": "ru", "┘": "lu",
  "├": "udr", "┤": "udl", "┬": "lrd", "┴": "lru", "┼": "lrud",
};

const escapeXml = (text: string) => text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
// SVG viewers collapse runs of spaces: a non-breaking space keeps every column (the same width in a monospace font)
const keepSpaces = (text: string) => text.replace(/ /g, "\u00a0");

export interface SvgOptions {
  /** the window title */
  title: string;
}

export function screenToSvg(screen: blessed.Widgets.Screen, options: SvgOptions): string {
  const lines = (screen as any).lines as [number, string][][];
  const rows = lines.length;
  const columns = lines[0]?.length ?? 0;
  const width = PADDING * 2 + columns * CELL_WIDTH;
  const height = TITLE_BAR + PADDING * 2 + rows * CELL_HEIGHT;
  const x0 = PADDING;
  const y0 = TITLE_BAR + PADDING;
  const backgrounds: string[] = [];
  const texts: string[] = [];
  const strokes = new Map<string, string[]>();

  lines.forEach((line, row) => {
    const top = y0 + row * CELL_HEIGHT;
    const baseline = top + CELL_HEIGHT * 0.74;
    let col = 0;
    while (col < columns) {
      const [attr, ch] = line[col];
      const style = styleOf(attr);
      // runs of the same background
      let end = col + 1;
      while (end < columns && styleOf(line[end][0]).bg === style.bg) end++;
      if (style.bg) {
        backgrounds.push(`<rect x="${(x0 + col * CELL_WIDTH).toFixed(1)}" y="${top}" width="${((end - col) * CELL_WIDTH).toFixed(1)}" height="${CELL_HEIGHT}" fill="${style.bg}"/>`);
      }
      void ch;
      col = end;
    }
    // text and box drawing
    col = 0;
    while (col < columns) {
      const [attr, ch] = line[col];
      const style = styleOf(attr);
      if (style.invisible || ch === "\x03") {
        col++;
        continue;
      }
      const arms = BOX[ch];
      if (arms) {
        const cx = x0 + col * CELL_WIDTH + CELL_WIDTH / 2;
        const cy = top + CELL_HEIGHT / 2;
        const segments: string[] = [];
        if (arms.includes("l")) segments.push(`M${(cx - CELL_WIDTH / 2).toFixed(1)} ${cy}H${cx.toFixed(1)}`);
        if (arms.includes("r")) segments.push(`M${cx.toFixed(1)} ${cy}H${(cx + CELL_WIDTH / 2).toFixed(1)}`);
        if (arms.includes("u")) segments.push(`M${cx.toFixed(1)} ${top}V${cy}`);
        if (arms.includes("d")) segments.push(`M${cx.toFixed(1)} ${cy}V${top + CELL_HEIGHT}`);
        const list = strokes.get(style.fg) ?? [];
        list.push(...segments);
        strokes.set(style.fg, list);
        col++;
        continue;
      }
      // a run of text in the same style, without box drawing
      let end = col;
      let text = "";
      while (end < columns) {
        const [a, c] = line[end];
        if (a !== attr || BOX[c] || c === "\x03") break;
        text += c;
        end++;
      }
      const trimmed = text.replace(/\s+$/, "");
      if (trimmed) {
        const lead = text.length - text.trimStart().length;
        const visible = trimmed.slice(lead);
        const x = x0 + (col + lead) * CELL_WIDTH;
        const attrs = [`x="${x.toFixed(1)}"`, `y="${baseline.toFixed(1)}"`, `fill="${style.fg}"`];
        if ([...visible].length > 1) attrs.push(`textLength="${([...visible].length * CELL_WIDTH).toFixed(1)}"`, `lengthAdjust="spacingAndGlyphs"`);
        if (style.bold) attrs.push(`font-weight="700"`);
        if (style.underline) attrs.push(`text-decoration="underline"`);
        texts.push(`<text ${attrs.join(" ")}>${keepSpaces(escapeXml(visible))}</text>`);
      }
      col = end;
    }
  });

  const paths = [...strokes.entries()].map(([color, d]) => `<path d="${d.join("")}" stroke="${color}" stroke-width="1.2" fill="none"/>`);
  return [
    `<svg xmlns="http://www.w3.org/2000/svg" width="${width.toFixed(0)}" height="${height.toFixed(0)}" viewBox="0 0 ${width.toFixed(0)} ${height.toFixed(0)}" role="img" aria-label="${escapeXml(options.title)}">`,
    `<rect width="100%" height="100%" rx="10" fill="${DEFAULT_BG}"/>`,
    `<rect width="100%" height="${TITLE_BAR}" rx="10" fill="#1b1e23"/><rect y="${TITLE_BAR - 10}" width="100%" height="10" fill="#1b1e23"/>`,
    `<circle cx="20" cy="17" r="6" fill="#ff5f57"/><circle cx="40" cy="17" r="6" fill="#febc2e"/><circle cx="60" cy="17" r="6" fill="#28c840"/>`,
    `<text x="${(width / 2).toFixed(0)}" y="22" text-anchor="middle" fill="#8b929e" font-family="-apple-system, 'Segoe UI', Helvetica, Arial, sans-serif" font-size="13">${escapeXml(options.title)}</text>`,
    `<g font-family="'SF Mono', Menlo, Consolas, 'DejaVu Sans Mono', 'Liberation Mono', monospace" font-size="${FONT_SIZE}">`,
    ...backgrounds,
    ...paths,
    ...texts,
    `</g>`,
    `</svg>`,
    "",
  ].join("\n");
}

/** the screen as plain text, to wait until it shows something */
export function screenText(screen: blessed.Widgets.Screen): string {
  return ((screen as any).lines as [number, string][][]).map((line) => line.map((cell) => (cell[1] === "\x03" ? "" : cell[1])).join("")).join("\n");
}
