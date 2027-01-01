/**
 * Gives the screen its colours. blessed draws with numbers (roles, namespace
 * colours, a few terminal colours); on the way to the terminal each colour
 * escape is rewritten with the theme's colours, so changing the theme only needs a redraw.
 *
 * Every pair of text and background is checked here, when it is drawn: a text
 * too close to its background gets a readable shade, whatever the theme says.
 */
import blessed from "blessed";
import { mix, nearestXterm, readableOn, Rgb, toHex, xtermRgb } from "./color.js";
import { DEFAULT_COLOR, FIRST_SERIES, Role, roleAt, SERIES_LENGTH } from "./roles.js";
import { DARK_THEME, TERMINAL_THEME, Theme } from "./themes.js";

/** bits per colour: 4 (16 colours), 8 (256) or 24 */
export type ColorDepth = 4 | 8 | 24;

/** the contrast text must have with its background (WCAG AA) */
export const TEXT_CONTRAST = 4.5;
/** lines and scrollbars only have to be seen */
const LINE_CONTRAST = 1.5;
const LINES: ReadonlySet<Role | undefined> = new Set<Role>(["border", "track", "thumb"]);

/** the terminal's 16 colours, as texts of chalk or of older code use them, by meaning */
const ANSI_ROLES: Role[] = ["text", "error", "ok", "warn", "rsa", "ecc", "accent", "text", "muted", "error", "ok", "warn", "rsa", "ecc", "accent", "text"];

/** the roles in the terminal's own 16 colours; undefined: its default colour */
const TERMINAL_ROLES: Partial<Record<Role, number>> = {
  title: 6, accent: 6, key: 3, muted: 8, border: 8, focus: 3, popup: 6, selection: 4, selectionText: 15, selectionDim: 8,
  ok: 2, warn: 3, alert: 3, error: 1, rsa: 4, ecc: 5, track: 8, thumb: 7,
};
const TERMINAL_SERIES = [undefined, 6, 2, 3, 5, 4, 1];

/** how a cell looks: its colours in hex, or undefined for the terminal's own */
export interface CellStyle {
  fg?: string;
  bg?: string;
  bold: boolean;
  underline: boolean;
  invisible: boolean;
}

interface Cell {
  flags: number;
  fg: number;
  bg: number;
}

const FLAG_CODES: [bit: number, code: number][] = [[1, 1], [2, 4], [4, 5], [16, 8]];
const INVERSE = 8;

export class Painter {
  private sequences = new Map<string, string>();

  constructor(public readonly theme: Theme, public readonly depth: ColorDepth = 24) {
    if (depth === 4) this.theme = TERMINAL_THEME;
  }

  private show = (color: Rgb): Rgb => (this.depth === 8 ? xtermRgb(nearestXterm(color)) : color);

  private popup?: Rgb;

  /** the background of popups; 256 colours may not have that shade: then the next one that is not the main background */
  private popupShown(): Rgb {
    const { popupBackground, selection } = this.theme.roles!;
    const main = this.theme.background!;
    const taken = [main, selection].map((c) => toHex(this.show(c)));
    for (let step = 1; step < 4; step += 0.1) {
      const shade = mix(main, popupBackground, step).map((n) => Math.min(255, Math.max(0, n))) as unknown as Rgb;
      if (!taken.includes(toHex(this.show(shade)))) return shade;
    }
    return popupBackground;
  }

  private color(index: number, ground: "fg" | "bg"): Rgb {
    const { roles, background, series } = this.theme;
    if (index === DEFAULT_COLOR) return ground === "fg" ? roles!.text : background!;
    const role = roleAt(index);
    if (role === "popupBackground") return (this.popup ??= this.popupShown());
    if (role) return roles![role];
    if (index >= FIRST_SERIES && index < FIRST_SERIES + SERIES_LENGTH) return series![index - FIRST_SERIES];
    if (index < 16) return ground === "bg" && index === 0 ? background! : roles![ANSI_ROLES[index]];
    return index < 256 ? xtermRgb(index) : roles!.text;
  }

  /** the colours of a cell, readable */
  private colors({ flags, fg, bg }: Cell): { fg: Rgb; bg: Rgb } {
    let front = this.color(fg, "fg");
    let back = this.color(bg, "bg");
    if (flags & INVERSE) [front, back] = [back, front];
    back = this.show(back);
    const minimum = LINES.has(roleAt(fg)) ? LINE_CONTRAST : TEXT_CONTRAST;
    return { fg: readableOn(front, back, minimum, this.show), bg: back };
  }

  private static terminalColor(index: number): number | undefined {
    if (index === DEFAULT_COLOR) return undefined;
    const role = roleAt(index);
    if (role) return TERMINAL_ROLES[role];
    if (index >= FIRST_SERIES) return TERMINAL_SERIES[(index - FIRST_SERIES) % TERMINAL_SERIES.length];
    return index;
  }

  private sgr(cell: Cell): string {
    const codes: (number | string)[] = [0];
    for (const [bit, code] of FLAG_CODES) if (cell.flags & bit) codes.push(code);
    if (this.theme.roles) {
      const { fg, bg } = this.colors(cell);
      const code = (c: Rgb) => (this.depth === 8 ? `5;${nearestXterm(c)}` : `2;${c.map(Math.round).join(";")}`);
      codes.push(`38;${code(fg)}`, `48;${code(bg)}`);
    } else {
      if (cell.flags & INVERSE) codes.push(7);
      const bg = Painter.terminalColor(cell.bg);
      let fg = Painter.terminalColor(cell.fg);
      // the terminal's palette is unknown: on a coloured background, only white is safe
      if (bg !== undefined && bg !== 0) fg = 15;
      const basic = (n: number, base: number) => (n < 8 ? base + n : n < 16 ? base + 60 + n - 8 : `${base + 8};5;${n}`);
      if (fg !== undefined) codes.push(basic(fg, 30));
      if (bg !== undefined) codes.push(basic(bg, 40));
    }
    return `\x1b[${codes.join(";")}m`;
  }

  /** rewrite what blessed is about to send: every colour escape says the whole style of the next cells */
  translate(output: string): string {
    const translated = output.replace(/\x1b\[([\d;]*)m/g, (_, params: string) => {
      let sequence = this.sequences.get(params);
      if (sequence === undefined) this.sequences.set(params, (sequence = this.sgr(parseSgr(params))));
      return sequence;
    });
    // start from the theme's normal text; leave the terminal as it was for whoever writes next
    return this.sgr({ flags: 0, fg: DEFAULT_COLOR, bg: DEFAULT_COLOR }) + translated + "\x1b[m";
  }

  /** the style of a cell of the screen buffer (flags << 18 | fg << 9 | bg), for pictures and tests */
  styleOf(attr: number): CellStyle {
    const cell: Cell = { flags: attr >> 18, fg: (attr >> 9) & 0x1ff, bg: attr & 0x1ff };
    const { fg, bg } = this.theme.roles ? this.colors(cell) : { fg: undefined, bg: undefined };
    return {
      fg: fg && toHex(fg),
      bg: bg && toHex(bg),
      bold: !!(cell.flags & 1),
      underline: !!(cell.flags & 2),
      invisible: !!(cell.flags & 16),
    };
  }
}

function parseSgr(params: string): Cell {
  const cell: Cell = { flags: 0, fg: DEFAULT_COLOR, bg: DEFAULT_COLOR };
  const codes = params.split(";").map(Number);
  for (let i = 0; i < codes.length; i++) {
    const code = codes[i];
    const flag = FLAG_CODES.find(([, c]) => c === code);
    if (flag) cell.flags |= flag[0];
    else if (code === 7) cell.flags |= INVERSE;
    else if (code === 38 || code === 48) {
      if (codes[i + 1] === 5) cell[code === 38 ? "fg" : "bg"] = codes[i + 2];
      i += 2;
    } else if (code >= 30 && code <= 37) cell.fg = code - 30;
    else if (code >= 90 && code <= 97) cell.fg = code - 90 + 8;
    else if (code >= 40 && code <= 47) cell.bg = code - 40;
    else if (code >= 100 && code <= 107) cell.bg = code - 100 + 8;
  }
  return cell;
}

const painters = new WeakMap<object, Painter>();

export function painterOf(screen: blessed.Widgets.Screen): Painter {
  return painters.get(screen) ?? new Painter(DARK_THEME);
}

export const themeOf = (screen: blessed.Widgets.Screen): Theme => painterOf(screen).theme;

/** forget what the terminal shows, so that the next render draws every cell */
function repaintAll(screen: any): void {
  for (const line of screen.olines ?? []) for (const cell of line) cell[0] = cell[1] = undefined;
  for (const line of screen.lines ?? []) line.dirty = true;
}

/** give the screen a theme, now or while it runs; the caller renders */
export function applyTheme(screen: blessed.Widgets.Screen, theme: Theme, depth: ColorDepth = painters.get(screen)?.depth ?? 24): void {
  const s = screen as any;
  const first = !painters.has(screen);
  painters.set(screen, new Painter(theme, depth));
  if (first) {
    // without this, lines that scroll in keep the terminal's background
    if (!s.tput?.bools?.back_color_erase) s.options.smartCSR = false;
    const { draw, alloc } = s;
    s.draw = function (start: number, end: number) {
      const program = this.program;
      const write = program._write;
      program._write = (text: string) => write.call(program, painterOf(screen).translate(text));
      try {
        draw.call(this, start, end);
      } finally {
        program._write = write;
      }
    };
    // after a resize the terminal is blank, but not in the theme's background
    s.alloc = function (dirty: boolean) {
      alloc.call(this, dirty);
      repaintAll(this);
    };
  }
  repaintAll(s);
}

/** the background of the theme, or undefined for the terminal's own */
export const backgroundOf = (theme: Theme): string | undefined => theme.background && toHex(theme.background);

