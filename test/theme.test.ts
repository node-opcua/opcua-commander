process.env.TERM = "xterm-256color";
import fs from "fs";
import os from "os";
import path from "path";
import { PassThrough } from "stream";
import blessed from "blessed";
import { afterAll, describe, expect, it } from "vitest";

import { contrast, nearestXterm, parseHex, Rgb, toHex, xtermRgb } from "../lib/theme/color.js";
import { installedBtopThemes, parseBtopTheme } from "../lib/theme/btop.js";
import { applyTheme, ColorDepth, Painter, painterOf, TEXT_CONTRAST } from "../lib/theme/painter.js";
import { DEFAULT_COLOR, FIRST_SERIES, Role, roleIndex, ROLES, SERIES_LENGTH } from "../lib/theme/roles.js";
import { darkFromColorFgBg, findTheme, parseOscColor, savedThemeName, saveThemeName, terminalIsDark } from "../lib/theme/select.js";
import { BUILT_IN_THEMES, builtIn, DARK_THEME, LIGHT_THEME, TERMINAL_THEME, Theme } from "../lib/theme/themes.js";
import { ThemePicker } from "../lib/view/theme_picker.js";
import { headlessScreen } from "./headless_screen.js";

const BTOP_NIGHT = `# a btop theme
theme[main_bg]="#101020"
theme[main_fg]="#c0c0d0"
theme[title]="#ffffff"
theme[hi_fg]='#e0af68'
theme[selected_bg]="#303060"
theme[selected_fg]="#ffffff"
theme[inactive_fg]="#202030"
theme[div_line]="#404060"
theme[temp_start]="#30c050"
theme[temp_end]="#e03040"
theme[cpu_mid]="120 160 240"
`;

const attr = (fg: number, bg = DEFAULT_COLOR, flags = 0) => (flags << 18) | (fg << 9) | bg;
const LINES: Role[] = ["border", "track", "thumb"];
const BACKGROUNDS: Role[] = ["popupBackground", "selection", "selectionDim", "track", "thumb"];
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "opcua-commander-theme-"));
afterAll(() => fs.rmSync(tmp, { recursive: true, force: true }));

const colored = [...BUILT_IN_THEMES, parseBtopTheme("night", BTOP_NIGHT), ...installedBtopThemes()].filter((t) => t.roles);

/** every text colour on every background the interface draws, readable or not */
function unreadable(theme: Theme, depth: ColorDepth): string[] {
  const painter = new Painter(theme, depth);
  const texts: [string, number][] = [
    ["no colour", DEFAULT_COLOR],
    ...ROLES.filter((r) => !LINES.includes(r)).map((r): [string, number] => [r, roleIndex(r)]),
    ...Array.from({ length: SERIES_LENGTH }, (_, i): [string, number] => [`ns${i}`, FIRST_SERIES + i]),
    ...Array.from({ length: 16 }, (_, i): [string, number] => [`ansi${i}`, i]),
  ];
  const bad: string[] = [];
  for (const [name, fg] of texts) {
    for (const bg of [DEFAULT_COLOR, ...BACKGROUNDS.map(roleIndex), roleIndex("ok"), roleIndex("error"), 0]) {
      for (const inverse of [0, 8]) {
        const style = painter.styleOf(attr(fg, bg, inverse));
        const ratio = contrast(parseHex(style.fg!), parseHex(style.bg!));
        // white on black is the most there is; a mid-grey background allows 4.5 at best with one of them
        if (ratio < TEXT_CONTRAST) bad.push(`${theme.name}/${depth}: ${name} on ${bg}${inverse ? " inverse" : ""} ${ratio.toFixed(2)}`);
      }
    }
  }
  return bad;
}

describe("themes", () => {
  it("every text reads on every background, in every theme, in 24-bit and in 256 colours", () => {
    expect(colored.length).toBeGreaterThan(10);
    for (const theme of colored) for (const depth of [24, 8] as const) expect(unreadable(theme, depth)).toEqual([]);
  });

  it("dark is dark, light is light, and their own colours need no correction", () => {
    expect(DARK_THEME.dark).toBe(true);
    expect(LIGHT_THEME.dark).toBe(false);
    for (const theme of [DARK_THEME, LIGHT_THEME]) {
      const painter = new Painter(theme);
      for (const role of ROLES.filter((r) => !LINES.includes(r) && !["popupBackground", "selection", "selectionDim", "selectionText"].includes(r))) {
        expect(painter.styleOf(attr(roleIndex(role))).fg, `${theme.name} ${role}`).toBe(toHex(theme.roles![role]));
      }
    }
  });

  it("gives popups a background that is neither the main one nor the selection, in every theme", () => {
    for (const theme of colored) {
      for (const depth of [24, 8] as const) {
        const painter = new Painter(theme, depth);
        const bg = (role?: Role) => painter.styleOf(attr(DEFAULT_COLOR, role ? roleIndex(role) : DEFAULT_COLOR)).bg!;
        expect(bg("popupBackground"), `${theme.name}/${depth}`).not.toBe(bg());
        expect(bg("popupBackground"), `${theme.name}/${depth}`).not.toBe(bg("selection"));
      }
      // seen at a glance, yet still a background
      const ratio = contrast(theme.roles!.popupBackground, theme.background!);
      expect(ratio, theme.name).toBeGreaterThanOrEqual(1.1);
      expect(ratio, theme.name).toBeLessThan(1.4);
    }
  });

  it("gives 26 namespaces their own colour", () => {
    for (const theme of [DARK_THEME, LIGHT_THEME]) {
      const painter = new Painter(theme);
      const shown = Array.from({ length: SERIES_LENGTH }, (_, i) => painter.styleOf(attr(FIRST_SERIES + i)).fg);
      expect(new Set(shown).size, theme.name).toBe(SERIES_LENGTH);
    }
  });

  it("the views name roles, never colours", () => {
    const names = "black|white|gr[ae]y|cyan|green|red|yellow|blue|magenta|#[0-9a-fA-F]{3,6}";
    const color = new RegExp(`\\{/?(light-)?(${names})-(fg|bg)\\}|\\b(fg|bg|color):\\s*"(light-)?(${names})"`);
    const root = path.join(__dirname, "../lib");
    const files = ["view", "widget", "security"].flatMap((d) => fs.readdirSync(path.join(root, d)).map((f) => path.join(root, d, f)));
    const found = files.flatMap((f) => fs.readFileSync(f, "utf8").split("\n").flatMap((line, i) => (color.test(line) ? [`${path.basename(f)}:${i + 1} ${line.trim()}`] : [])));
    expect(found).toEqual([]);
  });
});

describe("painter", () => {
  it("rewrites blessed's escapes with the theme's colours, and leaves the terminal clean", () => {
    const out = new Painter(LIGHT_THEME).translate(`a\x1b[1;38;5;${roleIndex("title")}mb\x1b[mc`);
    const base = "\x1b[0;38;2;36;41;47;48;2;251;251;250m";
    expect(out).toBe(`${base}a\x1b[0;1;38;2;10;92;163;48;2;251;251;250mb${base}c\x1b[m`);
  });

  it("uses the 256-colour palette, never its first 16, on a terminal without true colour", () => {
    const out = new Painter(DARK_THEME, 8).translate("a");
    const codes = [...out.matchAll(/[34]8;5;(\d+)/g)].map((m) => Number(m[1]));
    expect(codes).toHaveLength(2);
    for (const code of codes) expect(code).toBeGreaterThanOrEqual(16);
    expect(out).not.toContain("8;2;");
  });

  it("with 16 colours or the terminal theme, keeps the terminal's own background and text", () => {
    for (const painter of [new Painter(DARK_THEME, 4), new Painter(TERMINAL_THEME)]) {
      expect(painter.translate("a")).toBe("\x1b[0ma\x1b[m");
      expect(painter.translate(`\x1b[38;5;${roleIndex("error")}mx`)).toContain("\x1b[0;31mx");
      // any text on the selection is white on blue: the terminal's palette cannot be checked
      expect(painter.translate(`\x1b[48;5;${roleIndex("selection")};38;5;${roleIndex("muted")}mx`)).toContain("\x1b[0;97;44mx");
    }
  });

  it("paints a real screen, background included, and repaints it all when the theme changes", async () => {
    const written: string[] = [];
    const output = new PassThrough();
    output.on("data", (d) => written.push(d.toString()));
    const screen = blessed.screen({ input: new PassThrough() as any, output: Object.assign(output, { columns: 30, rows: 4, isTTY: true }) as any, terminal: "xterm-256color", warnings: false } as any);
    applyTheme(screen, DARK_THEME, 24);
    blessed.box({ parent: screen, width: 20, height: 3, tags: true, content: "{error-fg}oops{/error-fg} fine" });
    const drawn = async (action: () => void) => {
      await new Promise((r) => setTimeout(r, 20));
      written.length = 0;
      action();
      screen.render();
      await new Promise((r) => setTimeout(r, 20));
      return written.join("");
    };
    const rgb = (hex: string) => parseHex(hex).join(";");
    const dark = await drawn(() => applyTheme(screen, DARK_THEME));
    expect(dark).toContain(`38;2;${rgb("#ff6e6e")};48;2;${rgb("#11161d")}moops`);
    const light = await drawn(() => applyTheme(screen, LIGHT_THEME));
    expect(light).toContain(`38;2;${rgb("#bf1f2b")};48;2;${rgb("#fbfbfa")}moops`);
    expect(light).not.toContain(rgb("#11161d"));
    // blank cells too: 4 rows of 30, or the old background would stay
    expect(light.replace(/\x1b\[[?\d;]*[A-Za-z]|\x1b./g, "").length).toBeGreaterThanOrEqual(4 * 30);
    screen.destroy();
  });
});

describe("btop themes", () => {
  it("reads the three ways btop writes a colour, and finds the hues", () => {
    const theme = parseBtopTheme("night", BTOP_NIGHT);
    expect(theme).toMatchObject({ name: "night", source: "btop", dark: true });
    const roles = Object.fromEntries(Object.entries(theme.roles!).map(([k, v]) => [k, toHex(v as Rgb)]));
    expect(roles).toMatchObject({ text: "#c0c0d0", key: "#e0af68", error: "#e03040", ok: "#30c050", rsa: "#78a0f0", selection: "#303060" });
  });

  it("a theme without a background gets the one its text was made for; another file is refused", () => {
    expect(parseBtopTheme("t", 'theme[main_bg]=""\ntheme[main_fg]="#eeeeee"').dark).toBe(true);
    expect(parseBtopTheme("t", 'theme[main_bg]=""\ntheme[main_fg]="#222222"').dark).toBe(false);
    expect(() => parseBtopTheme("t", "hello")).toThrow(/not a btop theme/);
  });

  it("lists a folder of themes, without what is not a theme", () => {
    fs.writeFileSync(path.join(tmp, "night.theme"), BTOP_NIGHT);
    fs.writeFileSync(path.join(tmp, "broken.theme"), "nothing");
    expect(installedBtopThemes([tmp, path.join(tmp, "missing")]).map((t) => t.name)).toEqual(["night"]);
    expect(findTheme(path.join(tmp, "night.theme"), true).name).toBe("night");
  });
});

describe("choosing the theme", () => {
  it("auto follows the terminal; an unknown name lists the themes", () => {
    expect(findTheme("auto", true)).toBe(DARK_THEME);
    expect(findTheme("auto", false)).toBe(LIGHT_THEME);
    expect(findTheme("nord", false)).toBe(builtIn("nord"));
    expect(() => findTheme("nope", true)).toThrow(/unknown theme "nope".*auto, dark, light/);
  });

  it("keeps the choice, and the other settings", () => {
    expect(savedThemeName(tmp)).toBeUndefined();
    fs.writeFileSync(path.join(tmp, "settings.json"), '{"other": 1}');
    saveThemeName("nord", tmp);
    expect(savedThemeName(tmp)).toBe("nord");
    expect(JSON.parse(fs.readFileSync(path.join(tmp, "settings.json"), "utf8"))).toEqual({ other: 1, theme: "nord" });
  });

  it("reads the terminal's answers", () => {
    expect(parseOscColor("\x1b]11;rgb:ffff/8080/0000\x1b\\")!.map(Math.round)).toEqual([255, 128, 0]);
    expect(parseOscColor("\x1b[?1;2c")).toBeUndefined();
    expect([darkFromColorFgBg("15;0"), darkFromColorFgBg("0;15"), darkFromColorFgBg("0;default;7"), darkFromColorFgBg(undefined), darkFromColorFgBg("15;default")]).toEqual([true, false, false, undefined, undefined]);
  });

  it("asks the terminal for its background, and does not wait for one that says nothing about it", async () => {
    const ask = async (answer: string | undefined) => {
      const raw: boolean[] = [];
      const input = Object.assign(new PassThrough(), { isTTY: true, isRaw: false, setRawMode: (on: boolean) => raw.push(on) });
      const output = { isTTY: true, write: () => answer !== undefined && setImmediate(() => input.write(answer)) };
      const started = Date.now();
      const dark = await terminalIsDark(input as any, output as any, 200);
      expect(raw).toEqual([true, false]); // the terminal is given back as it was
      return { dark, ms: Date.now() - started };
    };
    delete process.env.COLORFGBG;
    expect((await ask("\x1b]11;rgb:ffff/ffff/ffff\x07\x1b[?62;4c")).dark).toBe(false);
    expect((await ask("\x1b]11;rgb:1111/1111/1111\x07\x1b[?62;4c")).dark).toBe(true);
    const silent = await ask("\x1b[?62;4c");
    expect(silent.dark).toBe(true);
    expect(silent.ms).toBeLessThan(150);
    expect((await ask(undefined)).dark).toBe(true); // a terminal that answers nothing: the timeout
  });
});

describe("theme picker", () => {
  const press = (screen: any, name: string) => screen.program.emit("keypress", undefined, { name, full: name, sequence: name, ctrl: false, meta: false, shift: false });
  const open = (current: string) => {
    const screen = headlessScreen(100, 30);
    applyTheme(screen, findTheme(current, true));
    const chosen: string[] = [];
    const picker = new ThemePicker(screen, { current, terminalIsDark: true, onChosen: (n) => chosen.push(n) });
    picker.open();
    return { screen, picker, chosen, theme: () => painterOf(screen).theme.name };
  };

  it("previews the theme under the cursor; Esc puts the old one back", () => {
    const { screen, picker, chosen, theme } = open("dark");
    press(screen, "down");
    expect(theme()).toBe("light");
    press(screen, "escape");
    expect(picker.isOpen).toBe(false);
    expect(theme()).toBe("dark");
    expect(chosen).toEqual([]);
    screen.destroy();
  });

  it("Enter keeps it, and says so to be saved", () => {
    const { screen, picker, chosen, theme } = open("auto");
    press(screen, "down");
    press(screen, "down");
    press(screen, "enter");
    expect(picker.isOpen).toBe(false);
    expect(theme()).toBe("light");
    expect(chosen).toEqual(["light"]);
    screen.destroy();
  });
});

it("the nearest 256-colour is itself for a colour of the palette", () => {
  for (const i of [16, 21, 100, 208, 231, 240]) expect(toHex(xtermRgb(nearestXterm(xtermRgb(i))))).toBe(toHex(xtermRgb(i)));
});
