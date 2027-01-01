/**
 * A one-line text field in a small modal box:
 *
 *   ┌ Acknowledge LevelAlarm ─────────────────────────────┐
 *   │ Comment (optional)                                    │
 *   │ > checked on site, valve closed█                      │
 *   │ Enter send   Esc cancel   Ctrl-U clear                │
 *   └───────────────────────────────────────────────────────┘
 *
 * It reads the keys itself (like the method dialog) instead of using blessed's
 * textbox, whose input reading fights with the app's own key handling.
 */
import blessed from "blessed";
import { asPopup } from "../widget/popup_surface.js";
import "../theme/roles.js";

export interface TextPromptOptions {
  title: string;
  /** the line above the field (blessed tags; escape server text) */
  label: string;
  initial?: string;
  /** refuse an empty text */
  required?: boolean;
  /** show • instead of the characters (passwords) */
  mask?: boolean;
  /** what Enter does, shown in the help line: "send", "acknowledge", … */
  submitLabel?: string;
  onSubmit: (text: string) => void | Promise<void>;
}

export class TextPrompt {
  private container?: blessed.Widgets.BoxElement;
  private previousFocus?: blessed.Widgets.BlessedElement;
  private options?: TextPromptOptions;
  private text = "";
  private warning = "";

  constructor(private screen: blessed.Widgets.Screen) {}

  public get isOpen(): boolean {
    return !!this.container;
  }

  /** the text typed so far, for tests */
  public get value(): string {
    return this.text;
  }

  public open(options: TextPromptOptions): void {
    this.close();
    this.options = options;
    this.text = options.initial ?? "";
    this.warning = "";
    this.previousFocus = this.screen.focused as blessed.Widgets.BlessedElement;
    this.container = asPopup(blessed.box({
      parent: this.screen,
      top: "center",
      left: "center",
      width: "70%",
      height: 6,
      border: "line",
      tags: true,
      label: ` {bold}{title-fg}${blessed.escape(options.title)}{/title-fg}{/bold} `,
      style: { border: { fg: "popup" } },
    }));
    // the prompt reads every key while it is open: the menu shortcuts must not act behind it
    this.screen.grabKeys = true;
    this.container.on("keypress", (ch: string, key: blessed.Widgets.Events.IKeyEventArg) => this.onKey(ch, key));
    this.container.focus();
    this.draw();
  }

  public close(): void {
    if (!this.container) return;
    this.screen.grabKeys = false;
    this.container.destroy();
    this.container = undefined;
    this.previousFocus?.focus();
    this.screen.render();
  }

  private onKey(ch: string, key: blessed.Widgets.Events.IKeyEventArg): void {
    const options = this.options!;
    switch (key.full) {
      case "escape":
        this.close();
        return;
      // one Enter press arrives as "return" and "enter": react to "enter" only
      case "enter": {
        // a password is sent as typed; other texts lose their surrounding spaces
        const text = options.mask ? this.text : this.text.trim();
        if (options.required && !text) {
          this.warning = "type a comment first";
          this.draw();
          return;
        }
        this.close();
        void options.onSubmit(text);
        return;
      }
      case "backspace":
        this.text = [...this.text].slice(0, -1).join("");
        break;
      case "C-u":
        this.text = "";
        break;
      default:
        // eslint-disable-next-line no-control-regex
        if (ch && !key.ctrl && !key.meta && !/^[\x00-\x1f\x7f]$/.test(ch)) {
          this.text += ch;
          this.warning = "";
        } else {
          return;
        }
    }
    this.draw();
  }

  private draw(): void {
    if (!this.container || !this.options) return;
    const width = Math.max(10, ((this.container.width as number) || 60) - 6);
    const text = this.options.mask ? "•".repeat([...this.text].length) : this.text;
    const shown = text.length > width ? "…" + text.slice(-(width - 1)) : text;
    const help = `{key-fg}Enter{/key-fg} ${this.options.submitLabel ?? "send"}   {key-fg}Esc{/key-fg} cancel   {key-fg}Ctrl-U{/key-fg} clear`;
    this.container.setContent(
      [
        ` ${this.options.label}`,
        ` {bold}>{/bold} ${blessed.escape(shown)}{inverse} {/inverse}`,
        ` ${this.warning ? `{error-fg}${this.warning}{/error-fg}` : help}`,
      ].join("\n")
    );
    this.screen.render();
  }
}
