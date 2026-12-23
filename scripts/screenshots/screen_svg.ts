/**
 * A blessed screen as an SVG picture of a terminal window: what the screen
 * holds, cell by cell, with its colours. Box-drawing characters are drawn as
 * lines, so borders join whatever font the reader has; every run of text is
 * given its width, so columns stay aligned.
 */
import blessed from "blessed";
import { isDark, mix, parseHex, toHex } from "../../lib/theme/color.js";
import { backgroundOf, painterOf } from "../../lib/theme/painter.js";

const CELL_WIDTH = 8.4;
const CELL_HEIGHT = 18;
const FONT_SIZE = 14;
const PADDING = 14;
const TITLE_BAR = 34;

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

/** what a screen holds, as SVG elements placed in the window, and the window's size */
interface Drawing {
  width: number;
  height: number;
  elements: string[];
  /** the background of the theme */
  background: string;
}

function drawScreen(screen: blessed.Widgets.Screen): Drawing {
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
  const painter = painterOf(screen);
  const background = backgroundOf(painter.theme) ?? "#000000";
  // the window already has the background of the theme
  const styleOf = (attr: number) => {
    const { fg, bg, ...rest } = painter.styleOf(attr);
    return { ...rest, fg: fg ?? "#ffffff", bg: bg === background ? undefined : bg };
  };

  lines.forEach((line, row) => {
    const top = y0 + row * CELL_HEIGHT;
    const baseline = top + CELL_HEIGHT * 0.74;
    let col = 0;
    while (col < columns) {
      const style = styleOf(line[col][0]);
      // runs of the same background
      let end = col + 1;
      while (end < columns && styleOf(line[end][0]).bg === style.bg) end++;
      if (style.bg) {
        backgrounds.push(`<rect x="${(x0 + col * CELL_WIDTH).toFixed(1)}" y="${top}" width="${((end - col) * CELL_WIDTH).toFixed(1)}" height="${CELL_HEIGHT}" fill="${style.bg}"/>`);
      }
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
  return {
    width,
    height,
    background,
    elements: [
      `<g font-family="'SF Mono', Menlo, Consolas, 'DejaVu Sans Mono', 'Liberation Mono', monospace" font-size="${FONT_SIZE}">`,
      ...backgrounds,
      ...paths,
      ...texts,
      `</g>`,
    ],
  };
}

const TITLE_FONT = `font-family="-apple-system, 'Segoe UI', Helvetica, Arial, sans-serif"`;

const ink = (background: string, strength: number) => toHex(mix(parseHex(background), isDark(parseHex(background)) ? [255, 255, 255] : [0, 0, 0], strength));
const titleBar = (background: string) => ink(background, 0.07);

/** a terminal window: the frame, its three dots, then what goes in it */
function windowSvg(width: number, height: number, background: string, label: string, inside: string[]): string {
  const bar = titleBar(background);
  return [
    `<svg xmlns="http://www.w3.org/2000/svg" width="${width.toFixed(0)}" height="${height.toFixed(0)}" viewBox="0 0 ${width.toFixed(0)} ${height.toFixed(0)}" role="img" aria-label="${escapeXml(label)}">`,
    `<rect width="100%" height="100%" rx="10" fill="${background}"/>`,
    `<rect width="100%" height="${TITLE_BAR}" rx="10" fill="${bar}"/><rect y="${TITLE_BAR - 10}" width="100%" height="10" fill="${bar}"/>`,
    `<circle cx="20" cy="17" r="6" fill="#ff5f57"/><circle cx="40" cy="17" r="6" fill="#febc2e"/><circle cx="60" cy="17" r="6" fill="#28c840"/>`,
    ...inside,
    `</svg>`,
    "",
  ].join("\n");
}

const titleText = (width: number, title: string, fill: string) =>
  `<text x="${(width / 2).toFixed(0)}" y="22" text-anchor="middle" fill="${fill}" ${TITLE_FONT} font-size="13">${escapeXml(title)}</text>`;

export function screenToSvg(screen: blessed.Widgets.Screen, options: SvgOptions): string {
  const drawing = drawScreen(screen);
  return windowSvg(drawing.width, drawing.height, drawing.background, options.title, [titleText(drawing.width, options.title, ink(drawing.background, 0.6)), ...drawing.elements]);
}

/** one screen of the tour, and what the window title says while it shows */
export interface TourScene {
  screen: string[];
  caption: string;
  width: number;
  height: number;
  background: string;
}

/** a screen kept for the tour: drawn now, shown later */
export function tourScene(screen: blessed.Widgets.Screen, caption: string): TourScene {
  const drawing = drawScreen(screen);
  return { screen: drawing.elements, caption, width: drawing.width, height: drawing.height, background: drawing.background };
}

/**
 * The screens one after the other, `seconds` each, for ever: one SVG with a CSS
 * animation, which GitHub plays in a README image. Dots on the title bar say
 * which screen of how many shows. With reduced motion asked for, the first screen stays.
 */
export function tourSvg(scenes: TourScene[], label: string, seconds = 4.5): string {
  const { width, height, background } = scenes[0];
  const count = scenes.length;
  const cycle = seconds * count;
  // a scene's share of the cycle, in %: fade in, stay, fade out
  const share = 100 / count;
  const fade = (0.35 / cycle) * 100;
  const pct = (n: number) => `${n.toFixed(3)}%`;
  const style = [
    `<style>`,
    `.scene{opacity:0;animation:tour ${cycle}s linear infinite}`,
    `@keyframes tour{0%{opacity:0}${pct(fade)}{opacity:1}${pct(share - fade)}{opacity:1}${pct(share)}{opacity:0}100%{opacity:0}}`,
    ...scenes.map((_, i) => `.s${i}{animation-delay:${(i * seconds).toFixed(2)}s}`),
    `@media (prefers-reduced-motion: reduce){.scene{animation:none}.s0{opacity:1}}`,
    `</style>`,
  ];
  const dotX = (i: number) => width - 20 - (count - 1 - i) * 16;
  const dots = scenes.map((_, i) => `<circle cx="${dotX(i)}" cy="17" r="4" fill="${ink(background, 0.2)}"/>`);
  const groups = scenes.map((scene, i) =>
    [
      `<g class="scene s${i}">`,
      titleText(width, `opcua-commander — ${scene.caption}`, ink(background, 0.8)),
      `<circle cx="${dotX(i)}" cy="17" r="4" fill="#61afef"/>`,
      ...scene.screen,
      `</g>`,
    ].join("\n")
  );
  return windowSvg(width, height, background, label, [...style, ...dots, ...groups]);
}

/** the screen as plain text, to wait until it shows something */
export function screenText(screen: blessed.Widgets.Screen): string {
  return ((screen as any).lines as [number, string][][]).map((line) => line.map((cell) => (cell[1] === "\x03" ? "" : cell[1])).join("")).join("\n");
}
