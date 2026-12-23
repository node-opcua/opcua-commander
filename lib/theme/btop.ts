/**
 * btop's .theme files as opcua-commander themes: their colours, by the closest
 * meaning. (https://github.com/aristocratos/btop#themes)
 */
import fs from "fs";
import os from "os";
import path from "path";
import { contrast, isDark, mix, parseHex, Rgb, toHex } from "./color.js";
import { buildTheme, Theme } from "./themes.js";

/** btop writes "#rrggbb", "#gg" (a grey) or "r g b" */
function parseBtopColor(text: string): Rgb | undefined {
  const value = text.trim();
  if (/^#[0-9a-fA-F]{6}$/.test(value)) return parseHex(value);
  if (/^#[0-9a-fA-F]{2}$/.test(value)) return parseHex(value.slice(1).repeat(3));
  const rgb = /^(\d{1,3})\s+(\d{1,3})\s+(\d{1,3})$/.exec(value);
  return rgb ? (rgb.slice(1).map((n) => Math.min(255, Number(n))) as unknown as Rgb) : undefined;
}

const hue = ([r, g, b]: Rgb): { hue: number; saturation: number } => {
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const d = max - min;
  if (d === 0) return { hue: 0, saturation: 0 };
  const h = max === r ? ((g - b) / d + 6) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
  return { hue: h * 60, saturation: d / max };
};

export function parseBtopTheme(name: string, content: string): Theme {
  const values = new Map<string, Rgb>();
  for (const line of content.split(/\r?\n/)) {
    const m = /^\s*theme\[(\w+)\]\s*=\s*["']?([^"']*)["']?/.exec(line);
    const color = m && parseBtopColor(m[2]);
    if (m && color) values.set(m[1], color);
  }
  const fg = values.get("main_fg");
  if (!fg) throw new Error("not a btop theme: it has no main_fg colour");
  // an empty main_bg means the terminal's background: take the one its text was made for
  const bg = values.get("main_bg") ?? (isDark(fg) ? ([255, 255, 255] as Rgb) : ([0, 0, 0] as Rgb));

  // btop names its colours after its gauges: red, green... are the theme's colours of that hue
  const all = [...values.entries()].filter(([key]) => !["main_bg", "main_fg", "selected_bg", "meter_bg", "inactive_fg", "div_line"].includes(key)).map(([, c]) => c);
  const ofHue = (wanted: number, fallback: string): Rgb => {
    let best: Rgb | undefined;
    let bestScore = Infinity;
    for (const color of all) {
      const { hue: h, saturation } = hue(color);
      const distance = Math.min(Math.abs(h - wanted), 360 - Math.abs(h - wanted));
      if (saturation < 0.25 || distance > 25) continue;
      // the closest hue; between equals, the one that reads best
      const score = distance - contrast(color, bg);
      if (score < bestScore) [best, bestScore] = [color, score];
    }
    // the theme has no such colour (a grey or one-hue theme): a plain one, tinted like its text
    return best ?? mix(parseHex(fallback), fg, 0.25);
  };
  const hex = (key: string, otherwise: Rgb) => toHex(values.get(key) ?? otherwise);
  const cyan = ofHue(185, "#2aa8b8");
  return buildTheme(
    name,
    {
      bg: toHex(bg),
      fg: toHex(fg),
      muted: toHex(mix(fg, bg, 0.35)),
      border: hex("div_line", mix(bg, fg, 0.3)),
      selection: hex("selected_bg", mix(bg, fg, 0.25)),
      selectionText: hex("selected_fg", fg),
      title: hex("title", fg),
      key: hex("hi_fg", ofHue(45, "#c09020")),
      red: toHex(ofHue(0, "#d04040")),
      orange: toHex(ofHue(28, "#d07830")),
      yellow: toHex(ofHue(50, "#c0a030")),
      green: toHex(ofHue(120, "#40a050")),
      cyan: toHex(cyan),
      blue: toHex(ofHue(215, "#4080d0")),
      magenta: toHex(ofHue(295, "#b060c0")),
    },
    "btop"
  );
}

export function loadBtopTheme(file: string): Theme {
  return parseBtopTheme(path.basename(file).replace(/\.theme$/, ""), fs.readFileSync(file, "utf8"));
}

/** where btop looks for its themes: the user's own first */
export function btopThemeFolders(): string[] {
  const config = process.env.XDG_CONFIG_HOME || path.join(os.homedir(), ".config");
  return [path.join(config, "btop", "themes"), "/opt/homebrew/share/btop/themes", "/usr/local/share/btop/themes", "/usr/share/btop/themes", "/snap/btop/current/usr/local/share/btop/themes"];
}

/** the btop themes of this computer, by name; files that cannot be read are left out */
export function installedBtopThemes(folders = btopThemeFolders()): Theme[] {
  const themes = new Map<string, Theme>();
  for (const folder of folders) {
    let files: string[] = [];
    try {
      files = fs.readdirSync(folder).filter((f) => f.endsWith(".theme"));
    } catch {
      continue; // btop is not installed there
    }
    for (const file of files) {
      try {
        const theme = loadBtopTheme(path.join(folder, file));
        if (!themes.has(theme.name)) themes.set(theme.name, theme);
      } catch {
        // not a theme file
      }
    }
  }
  return [...themes.values()].sort((a, b) => a.name.localeCompare(b.name));
}
