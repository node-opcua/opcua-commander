/**
 * Which theme to start with: --theme, else the one saved by the theme picker,
 * else "auto": dark or light, like the terminal's background.
 */
import fs from "fs";
import path from "path";
import envPaths from "env-paths";
import { isDark, Rgb } from "./color.js";
import { installedBtopThemes, loadBtopTheme } from "./btop.js";
import type { ColorDepth } from "./painter.js";
import { BUILT_IN_THEMES, builtIn, DARK_THEME, LIGHT_THEME, Theme } from "./themes.js";

export const AUTO = "auto";

/** "auto", a built-in theme, a btop theme of this computer, or the path of a .theme file */
export function findTheme(name: string, terminalIsDark: boolean): Theme {
  if (name === AUTO) return terminalIsDark ? DARK_THEME : LIGHT_THEME;
  const known = builtIn(name) ?? installedBtopThemes().find((t) => t.name === name);
  if (known) return known;
  if (name.endsWith(".theme") || name.includes("/") || name.includes("\\")) return loadBtopTheme(name);
  throw new Error(`unknown theme "${name}". Built-in themes: ${[AUTO, ...BUILT_IN_THEMES.map((t) => t.name)].join(", ")}; or a btop theme, by name or .theme file`);
}

const settingsFile = (folder: string) => path.join(folder, "settings.json");
const configFolder = () => envPaths("opcua-commander").config;

function readSettings(folder: string): Record<string, unknown> {
  try {
    const settings = JSON.parse(fs.readFileSync(settingsFile(folder), "utf8"));
    return settings && typeof settings === "object" ? settings : {};
  } catch {
    return {}; // none yet, or unreadable
  }
}

export function savedThemeName(folder = configFolder()): string | undefined {
  const { theme } = readSettings(folder);
  return typeof theme === "string" ? theme : undefined;
}

export function saveThemeName(theme: string, folder = configFolder()): void {
  fs.mkdirSync(folder, { recursive: true });
  fs.writeFileSync(settingsFile(folder), JSON.stringify({ ...readSettings(folder), theme }, null, 2) + "\n");
}

/** "rgb:ffff/ffff/ffff" or "rgb:ff/ff/ff", as terminals answer OSC 11 */
export function parseOscColor(answer: string): Rgb | undefined {
  const m = /\]11;rgba?:([0-9a-fA-F]{1,4})\/([0-9a-fA-F]{1,4})\/([0-9a-fA-F]{1,4})/.exec(answer);
  return m ? (m.slice(1, 4).map((h) => (parseInt(h, 16) / (16 ** h.length - 1)) * 255) as unknown as Rgb) : undefined;
}

/** COLORFGBG="15;0": the text and background, set by some terminals */
export function darkFromColorFgBg(value: string | undefined): boolean | undefined {
  const bg = value ? Number(value.split(";").pop()) : NaN;
  return Number.isInteger(bg) ? bg !== 7 && bg < 9 : undefined;
}

/**
 * Ask the terminal for its background colour. A second question that every
 * terminal answers follows, so that one that ignores the first costs no waiting.
 */
export async function terminalIsDark(input = process.stdin, output = process.stdout, timeout = 800): Promise<boolean> {
  const guess = darkFromColorFgBg(process.env.COLORFGBG) ?? true;
  if (!input.isTTY || !output.isTTY || !input.setRawMode) return guess;
  return await new Promise<boolean>((resolve) => {
    let answer = "";
    const wasRaw = input.isRaw;
    const done = () => {
      clearTimeout(timer);
      input.off("data", onData);
      input.setRawMode(wasRaw);
      input.pause();
      const color = parseOscColor(answer);
      resolve(color ? isDark(color) : guess);
    };
    const onData = (data: Buffer | string) => {
      answer += data.toString();
      if (/\x1b\[\?[\d;]*c/.test(answer)) done();
    };
    const timer = setTimeout(done, timeout);
    input.setRawMode(true);
    input.on("data", onData);
    input.resume();
    output.write("\x1b]11;?\x1b\\\x1b[c");
  });
}

export function terminalColorDepth(output: { getColorDepth?: () => number } = process.stdout): ColorDepth {
  const depth = output.getColorDepth?.() ?? 8;
  return depth >= 24 ? 24 : depth >= 8 ? 8 : 4;
}
