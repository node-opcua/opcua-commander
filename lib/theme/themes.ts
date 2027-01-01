/** The built-in themes, and how a palette becomes the colour of every role. */
import { contrast, isDark, mix, parseHex, Rgb, toHex } from "./color.js";
import { Role, SERIES_LENGTH } from "./roles.js";

/** what a theme author gives; the other roles are worked out from it */
export interface Palette {
  bg: string;
  fg: string;
  muted: string;
  border: string;
  selection: string;
  selectionText: string;
  title: string;
  key: string;
  red: string;
  orange: string;
  yellow: string;
  green: string;
  cyan: string;
  blue: string;
  magenta: string;
}

export interface Theme {
  name: string;
  /** true for light text on a dark background; undefined when the terminal decides */
  dark?: boolean;
  /** where it comes from */
  source: "built-in" | "btop" | "terminal";
  /** no colours: use those of the terminal (see painter.ts) */
  background?: Rgb;
  roles?: Record<Role, Rgb>;
  /** the colours of the namespaces */
  series?: Rgb[];
}

/** how far a popup is from the main background: seen at a glance, never a glare */
const POPUP_CONTRAST = { dark: 1.22, light: 1.12 };
/** the selected row of a popup has to stand out of it too */
const SELECTION_CONTRAST = 1.12;

/**
 * The background of popups: the main one, tinted with the colour of the titles.
 * Lighter in a dark theme and darker in a light one, as if the popup were raised;
 * the other way round when that would hide the selected row.
 */
export function popupShade(bg: Rgb, title: Rgb, text: Rgb, selection: Rgb): Rgb {
  const wanted = isDark(bg) ? POPUP_CONTRAST.dark : POPUP_CONTRAST.light;
  const towards = (pole: Rgb): Rgb => {
    for (let amount = 0.02; amount < 1; amount += 0.01) {
      const shade = mix(bg, pole, amount);
      if (contrast(shade, bg) >= wanted) return shade;
    }
    return bg; // no room on this side: black cannot be darker
  };
  const raised = towards(mix(title, text, 0.4));
  const sunken = towards(isDark(bg) ? [0, 0, 0] : [255, 255, 255]);
  const seen = (shade: Rgb) => contrast(shade, selection);
  if (seen(raised) >= SELECTION_CONTRAST || contrast(sunken, bg) < wanted) return raised;
  return seen(sunken) > seen(raised) ? sunken : raised;
}

export function buildTheme(name: string, palette: Palette, source: Theme["source"] = "built-in"): Theme {
  const c = Object.fromEntries(Object.entries(palette).map(([k, v]) => [k, parseHex(v)])) as unknown as Record<keyof Palette, Rgb>;
  const roles: Record<Role, Rgb> = {
    text: c.fg,
    title: c.title,
    accent: c.cyan,
    key: c.key,
    muted: c.muted,
    border: c.border,
    focus: c.key,
    popup: c.title,
    popupBackground: popupShade(c.bg, c.title, c.fg, c.selection),
    selection: c.selection,
    selectionText: c.selectionText,
    selectionDim: mix(c.bg, c.fg, 0.16),
    ok: c.green,
    warn: c.yellow,
    alert: c.orange,
    error: c.red,
    rsa: c.blue,
    ecc: c.magenta,
    track: mix(c.bg, c.fg, 0.14),
    thumb: mix(c.bg, c.fg, 0.5),
  };
  // namespace 0 is plain text; then the hues, the hues between them, and softer ones
  const hues = [c.cyan, c.green, c.yellow, c.magenta, c.blue, c.orange, c.red];
  const wheel = [c.red, c.orange, c.yellow, c.green, c.cyan, c.blue, c.magenta];
  const between = wheel.map((h, i) => mix(h, wheel[(i + 1) % wheel.length], 0.5));
  const series = [c.fg, ...hues, ...between, ...hues.map((h) => mix(h, c.fg, 0.5)), ...between.map((h) => mix(h, c.fg, 0.5))];
  return { name, source, dark: isDark(c.bg), background: c.bg, roles, series: series.slice(0, SERIES_LENGTH) };
}

/** the terminal's own 16 colours and background */
export const TERMINAL_THEME: Theme = { name: "terminal", source: "terminal" };

const palettes: Record<string, Palette> = {
  dark: {
    bg: "#11161d", fg: "#d8dee6", muted: "#8a97a8", border: "#465264", selection: "#1d4f82", selectionText: "#ffffff",
    title: "#5cc8f5", key: "#f0c05a", red: "#ff6e6e", orange: "#ff9d47", yellow: "#f0c05a", green: "#59d38c", cyan: "#4fd0dc", blue: "#74b0ff", magenta: "#d392ff",
  },
  light: {
    bg: "#fbfbfa", fg: "#24292f", muted: "#5c6773", border: "#a8b2bd", selection: "#cbe1fb", selectionText: "#0b2545",
    title: "#0a5ca3", key: "#8a5200", red: "#bf1f2b", orange: "#ad4400", yellow: "#805a00", green: "#19722f", cyan: "#0a6b7c", blue: "#0a5fc9", magenta: "#7a3fd0",
  },
  "catppuccin-mocha": {
    bg: "#1e1e2e", fg: "#cdd6f4", muted: "#9399b2", border: "#585b70", selection: "#45475a", selectionText: "#ffffff",
    title: "#89b4fa", key: "#f9e2af", red: "#f38ba8", orange: "#fab387", yellow: "#f9e2af", green: "#a6e3a1", cyan: "#94e2d5", blue: "#89b4fa", magenta: "#cba6f7",
  },
  "catppuccin-latte": {
    bg: "#eff1f5", fg: "#4c4f69", muted: "#6c6f85", border: "#acb0be", selection: "#ccd0da", selectionText: "#1e2030",
    title: "#1e66f5", key: "#df8e1d", red: "#d20f39", orange: "#fe640b", yellow: "#df8e1d", green: "#40a02b", cyan: "#179299", blue: "#1e66f5", magenta: "#8839ef",
  },
  dracula: {
    bg: "#282a36", fg: "#f8f8f2", muted: "#8d99c4", border: "#6272a4", selection: "#44475a", selectionText: "#ffffff",
    title: "#bd93f9", key: "#f1fa8c", red: "#ff5555", orange: "#ffb86c", yellow: "#f1fa8c", green: "#50fa7b", cyan: "#8be9fd", blue: "#8aa9ff", magenta: "#ff79c6",
  },
  "gruvbox-dark": {
    bg: "#282828", fg: "#ebdbb2", muted: "#a89984", border: "#665c54", selection: "#504945", selectionText: "#fbf1c7",
    title: "#8ec07c", key: "#fabd2f", red: "#fb4934", orange: "#fe8019", yellow: "#fabd2f", green: "#b8bb26", cyan: "#8ec07c", blue: "#83a598", magenta: "#d3869b",
  },
  "gruvbox-light": {
    bg: "#fbf1c7", fg: "#3c3836", muted: "#7c6f64", border: "#bdae93", selection: "#e4d3a0", selectionText: "#282828",
    title: "#076678", key: "#b57614", red: "#9d0006", orange: "#af3a03", yellow: "#b57614", green: "#79740e", cyan: "#427b58", blue: "#076678", magenta: "#8f3f71",
  },
  nord: {
    bg: "#2e3440", fg: "#e5e9f0", muted: "#9aa5b8", border: "#5b667c", selection: "#4c566a", selectionText: "#ffffff",
    title: "#88c0d0", key: "#ebcb8b", red: "#bf616a", orange: "#d08770", yellow: "#ebcb8b", green: "#a3be8c", cyan: "#8fbcbb", blue: "#81a1c1", magenta: "#b48ead",
  },
  "solarized-dark": {
    bg: "#002b36", fg: "#93a1a1", muted: "#7b9097", border: "#3d6470", selection: "#0c4c5d", selectionText: "#fdf6e3",
    title: "#268bd2", key: "#b58900", red: "#dc322f", orange: "#cb4b16", yellow: "#b58900", green: "#859900", cyan: "#2aa198", blue: "#268bd2", magenta: "#d33682",
  },
  "solarized-light": {
    bg: "#fdf6e3", fg: "#586e75", muted: "#7b8a8c", border: "#c0bfad", selection: "#e3dcc3", selectionText: "#073642",
    title: "#268bd2", key: "#b58900", red: "#dc322f", orange: "#cb4b16", yellow: "#b58900", green: "#859900", cyan: "#2aa198", blue: "#268bd2", magenta: "#d33682",
  },
  "tokyo-night": {
    bg: "#1a1b26", fg: "#c0caf5", muted: "#7f88b0", border: "#4a5178", selection: "#33467c", selectionText: "#ffffff",
    title: "#7aa2f7", key: "#e0af68", red: "#f7768e", orange: "#ff9e64", yellow: "#e0af68", green: "#9ece6a", cyan: "#7dcfff", blue: "#7aa2f7", magenta: "#bb9af7",
  },
};

export const BUILT_IN_THEMES: Theme[] = [...Object.entries(palettes).map(([name, palette]) => buildTheme(name, palette)), TERMINAL_THEME];

export const builtIn = (name: string): Theme | undefined => BUILT_IN_THEMES.find((t) => t.name === name);
export const DARK_THEME = builtIn("dark")!;
export const LIGHT_THEME = builtIn("light")!;

/** one line about a theme, for error messages and tests */
export const describeTheme = (t: Theme): string =>
  t.roles && t.background ? `${t.name}: ${toHex(t.roles.text)} on ${toHex(t.background)}, ${contrast(t.roles.text, t.background).toFixed(1)}:1` : t.name;
