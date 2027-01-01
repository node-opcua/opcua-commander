/**
 * The theme picker ([t]): the whole interface takes the theme under the cursor,
 * so the choice is made on the real screen. Enter keeps it, Esc puts the old one back.
 */
import blessed from "blessed";
import { asPopup } from "../widget/popup_surface.js";
import { installedBtopThemes } from "../theme/btop.js";
import { applyTheme, themeOf } from "../theme/painter.js";
import { AUTO, findTheme } from "../theme/select.js";
import { BUILT_IN_THEMES, Theme } from "../theme/themes.js";

export interface ThemePickerOptions {
  /** the name of the theme in use, or "auto" */
  current: string;
  terminalIsDark: boolean;
  onChosen: (name: string) => void;
}

interface Choice {
  name: string;
  theme: Theme;
}

const WIDTH = 50;

export class ThemePicker {
  private container?: blessed.Widgets.BoxElement;
  private list?: blessed.Widgets.ListElement;
  private choices: Choice[] = [];
  private before?: Theme;
  private previousFocus?: any;

  constructor(private readonly screen: blessed.Widgets.Screen, private readonly options: ThemePickerOptions) {}

  get isOpen(): boolean {
    return !!this.container;
  }

  private row({ name, theme }: Choice): string {
    const kind = name === AUTO ? `${theme.name}, automatic` : theme.dark === undefined ? "terminal colours" : theme.dark ? "dark" : "light";
    const mark = name === this.options.current ? "{ok-fg}●{/ok-fg}" : " ";
    const from = theme.source === "btop" ? " · btop" : "";
    return ` ${mark} ${blessed.escape(name.slice(0, 23).padEnd(23))} {muted-fg}${kind}${from}{/muted-fg}`;
  }

  open(): void {
    if (this.isOpen) return;
    this.before = themeOf(this.screen);
    this.previousFocus = this.screen.focused;
    const names = new Set(BUILT_IN_THEMES.map((t) => t.name));
    const themes = [...BUILT_IN_THEMES, ...installedBtopThemes().filter((t) => !names.has(t.name))];
    this.choices = [{ name: AUTO, theme: findTheme(AUTO, this.options.terminalIsDark) }, ...themes.map((theme) => ({ name: theme.name, theme }))];
    // a .theme file given with --theme is not in any folder
    if (!this.choices.some((c) => c.name === this.options.current)) this.choices.push({ name: this.options.current, theme: this.before });

    // on the right, so that most of the interface shows the theme
    const container = (this.container = asPopup(blessed.box({
      parent: this.screen,
      top: "center",
      right: 2,
      width: WIDTH,
      height: Math.max(8, Math.min(this.choices.length + 4, (this.screen.height as number) - 4)),
      border: "line",
      tags: true,
      label: " {bold}{title-fg}Theme{/title-fg}{/bold} ",
      style: { border: { fg: "popup" } },
    })));
    const list = (this.list = blessed.list({
      parent: container,
      top: 1,
      left: 1,
      width: WIDTH - 2,
      height: "100%-3",
      tags: true,
      keys: true,
      vi: true,
      mouse: true,
      scrollbar: { ch: " ", track: { bg: "track" }, style: { bg: "thumb" } } as any,
      style: { selected: { bg: "selection", fg: "selectionText", bold: true } } as any,
      items: this.choices.map((c) => this.row(c)) as any,
    }));
    blessed.text({
      parent: container,
      bottom: 1,
      left: 1,
      width: WIDTH - 2,
      height: 1,
      tags: true,
      content: " {key-fg}↑↓{/key-fg} preview   {key-fg}Enter{/key-fg} keep   {key-fg}Esc{/key-fg} cancel",
    });

    list.select(Math.max(0, this.choices.findIndex((c) => c.name === this.options.current)));
    list.on("select item", () => this.preview());
    list.key(["escape", "q", "t"], () => this.close(false));
    list.key(["enter"], () => this.close(true));
    container.setFront();
    list.focus();
    this.screen.render();
  }

  private get choice(): Choice | undefined {
    return this.choices[(this.list as any)?.selected ?? 0];
  }

  private preview(): void {
    if (!this.choice) return;
    applyTheme(this.screen, this.choice.theme);
    this.screen.render();
  }

  close(keep: boolean): void {
    if (!this.container) return;
    const choice = this.choice;
    if (keep && choice) {
      applyTheme(this.screen, choice.theme);
      this.options.current = choice.name;
      try {
        this.options.onChosen(choice.name);
        console.log(`theme: ${choice.name}`);
      } catch (err) {
        console.log(`theme: ${choice.name}, for this time only: cannot save it (${(err as Error).message})`);
      }
    } else if (this.before) {
      applyTheme(this.screen, this.before);
    }
    this.container.destroy();
    this.container = this.list = undefined;
    this.previousFocus?.focus();
    this.screen.render();
  }
}
