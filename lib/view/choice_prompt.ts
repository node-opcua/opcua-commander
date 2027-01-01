/**
 * A small modal question with one key per answer:
 *
 *   ┌ Monitor ───────────────────────────────────────────┐
 *   │ CoffeeMachineA is an object.                        │
 *   │                                                      │
 *   │  y  its 7 variables   a  42 with sub-objects   n  cancel │
 *   └──────────────────────────────────────────────────────┘
 *
 * Escape answers like the choice whose key is "escape" (or just closes).
 */
import blessed from "blessed";
import { asPopup } from "../widget/popup_surface.js";
import "../theme/roles.js";

export interface Choice {
  /** the key that picks it: "y", "a", "n", … */
  key: string;
  label: string;
  run?: () => void | Promise<void>;
}

export class ChoicePrompt {
  private container?: blessed.Widgets.BoxElement;
  private previousFocus?: blessed.Widgets.BlessedElement;
  private choices: Choice[] = [];

  constructor(private screen: blessed.Widgets.Screen) {}

  public get isOpen(): boolean {
    return !!this.container;
  }

  /** the text of the prompt, for tests */
  public get text(): string {
    return this.container?.getContent() ?? "";
  }

  /** `lines` are blessed-tag text: escape any server text put in them */
  public open(title: string, lines: string[], choices: Choice[]): void {
    this.close();
    this.choices = choices;
    this.previousFocus = this.screen.focused as blessed.Widgets.BlessedElement;
    const keys = choices.map((c) => `{key-fg}{bold}${c.key}{/bold}{/key-fg} ${c.label}`).join("    ");
    const content = [...lines, "", keys].map((l) => " " + l).join("\n");
    const width = Math.min(
      ((this.screen.width as number) || 100) - 4,
      Math.max(40, ...content.split("\n").map((l) => l.replace(/\{[^}]*\}/g, "").length + 4))
    );
    this.container = asPopup(blessed.box({
      parent: this.screen,
      top: "center",
      left: "center",
      width,
      height: lines.length + 4,
      border: "line",
      tags: true,
      label: ` {bold}{title-fg}${blessed.escape(title)}{/title-fg}{/bold} `,
      style: { border: { fg: "popup" } },
      content,
    }));
    // the prompt reads every key while it is open: the menu shortcuts must not act behind it
    this.screen.grabKeys = true;
    this.container.on("keypress", (ch: string, key: blessed.Widgets.Events.IKeyEventArg) => {
      const choice = this.choices.find((c) => c.key === key.full || (key.name === "escape" && c.key === "escape"));
      if (choice) {
        this.close();
        void choice.run?.();
      } else if (key.name === "escape") {
        this.close();
      }
    });
    this.container.focus();
    this.screen.render();
  }

  public close(): void {
    if (!this.container) return;
    this.screen.grabKeys = false;
    this.container.destroy();
    this.container = undefined;
    this.previousFocus?.focus();
    this.screen.render();
  }
}
