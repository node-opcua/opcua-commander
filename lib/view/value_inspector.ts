/**
 * The value inspector: Enter on a row of the Monitored Items list opens the
 * full value of that item. A ByteString is shown as a hex + ASCII dump, as
 * UTF-8 text or as Base64; arrays one element per line; structures in full.
 * The view follows the live value and keeps its scroll position.
 */
import blessed from "blessed";
import { asPopup } from "../widget/popup_surface.js";
import "../theme/roles.js";
import { DataValue, DataType, VariantArrayType } from "node-opcua-client";
import type { Model } from "../model/model.js";
import { compactNumber, detectContent, formatSize, InspectorMode, inspectorLines, inspectorModes } from "../model/value_format.js";

const MODE_LABEL: Record<InspectorMode, string> = { hex: "hex", text: "text", base64: "base64", value: "value" };
const MODE_KEY: Record<InspectorMode, string> = { hex: "h", text: "t", base64: "b", value: "" };

export class ValueInspector {
  private container?: blessed.Widgets.BoxElement;
  private header?: blessed.Widgets.BoxElement;
  private body?: blessed.Widgets.BoxElement;
  private footer?: blessed.Widgets.TextElement;
  private previousFocus?: blessed.Widgets.BlessedElement;
  private node?: any;
  private mode: InspectorMode = "value";
  private frozen = false;
  private readonly onChanged = (_rows: unknown, node: any) => {
    if (node === this.node && !this.frozen) this.draw(false);
  };

  constructor(private screen: blessed.Widgets.Screen, private model: Model) {}

  public get isOpen(): boolean {
    return !!this.container;
  }

  /** the mode shown, for tests */
  public get currentMode(): InspectorMode {
    return this.mode;
  }

  public open(node: any): void {
    if (this.container) this.close();
    this.node = node;
    this.frozen = false;
    this.previousFocus = this.screen.focused as blessed.Widgets.BlessedElement;
    this.mode = inspectorModes(node.lastDataValue?.value)[0];

    this.container = asPopup(blessed.box({
      parent: this.screen,
      top: "center",
      left: "center",
      width: "90%",
      height: "85%",
      border: "line",
      tags: true,
      label: ` {bold}{title-fg}Value{/title-fg}{/bold} ${blessed.escape(String(node.displayName ?? ""))} `,
      style: { border: { fg: "popup" } },
    }));
    // the app's screen does not move children inside their parent's border (autoPadding: false): offset them by hand
    this.header = blessed.box({ parent: this.container, top: 1, left: 1, width: "100%-4", height: 3, tags: true });
    // the value is written without tags: braces in it stay braces
    this.body = blessed.box({
      parent: this.container,
      top: 4,
      left: 1,
      width: "100%-4",
      height: "100%-7",
      tags: false,
      scrollable: true,
      alwaysScroll: true,
      scrollbar: { ch: " ", track: { bg: "track" }, style: { bg: "thumb" } } as any,
    });
    this.footer = blessed.text({ parent: this.container, bottom: 1, left: 1, width: "100%-4", height: 1, tags: true });

    // the inspector reads every key while it is open: the menu shortcuts must not act behind it
    this.screen.grabKeys = true;
    this.container.on("keypress", (ch: string, key: blessed.Widgets.Events.IKeyEventArg) => this.onKey(ch, key));
    this.model.on("monitoredItemChanged", this.onChanged);
    this.container.focus();
    this.draw(true);
  }

  public close(): void {
    if (!this.container) return;
    this.model.removeListener("monitoredItemChanged", this.onChanged);
    this.screen.grabKeys = false;
    this.container.destroy();
    this.container = this.header = this.body = this.footer = undefined;
    this.node = undefined;
    this.previousFocus?.focus();
    this.screen.render();
  }

  /** the text shown in the body, for tests */
  public get bodyText(): string {
    return this.body?.getContent() ?? "";
  }

  private onKey(ch: string, key: blessed.Widgets.Events.IKeyEventArg): void {
    if (!this.body) return;
    const modes = inspectorModes(this.node?.lastDataValue?.value);
    const page = Math.max(1, (this.body.height as number) - 1);
    switch (key.full) {
      case "escape":
      case "q":
      // blessed sends "return" then "enter" for one Enter press: react to "enter" only, or the
      // "return" of the Enter that opened the inspector would close it at once
      case "enter":
        this.close();
        return;
      case "up":
      case "k":
        this.body.scroll(-1);
        break;
      case "down":
      case "j":
        this.body.scroll(1);
        break;
      case "pageup":
        this.body.scroll(-page);
        break;
      case "pagedown":
      case "space":
        this.body.scroll(page);
        break;
      case "home":
      case "g":
        this.body.setScroll(0);
        break;
      case "end":
      case "S-g":
        this.body.setScrollPerc(100);
        break;
      case "tab": {
        this.mode = modes[(modes.indexOf(this.mode) + 1) % modes.length];
        this.draw(true);
        return;
      }
      case "p":
        this.frozen = !this.frozen;
        this.draw(false);
        return;
      default: {
        const picked = modes.find((m) => MODE_KEY[m] && MODE_KEY[m] === ch);
        if (picked) {
          this.mode = picked;
          this.draw(true);
        }
        return;
      }
    }
    this.screen.render();
  }

  private draw(resetScroll: boolean): void {
    if (!this.body || !this.header || !this.footer || !this.node) return;
    const dataValue: DataValue | undefined = this.node.lastDataValue;
    const variant = dataValue?.value;
    const modes = inspectorModes(variant);
    if (!modes.includes(this.mode)) this.mode = modes[0];

    const type = variant
      ? `${DataType[variant.dataType]}${variant.arrayType !== VariantArrayType.Scalar ? `[${(variant.value as ArrayLike<unknown>)?.length ?? 0}]` : ""}`
      : "no value yet";
    let what = "";
    if (variant && Buffer.isBuffer(variant.value)) {
      const kind = detectContent(variant.value);
      what = ` · ${formatSize(variant.value.length)} (${variant.value.length} bytes)${kind ? " · " + kind : ""}`;
    }
    const eu = this.node.eu ?? {};
    if (eu.unit) what += ` · unit ${eu.unit}`;
    if (eu.low !== undefined && eu.high !== undefined) what += ` · EURange ${compactNumber(eu.low)} … ${compactNumber(eu.high)}`;
    const time = dataValue?.sourceTimestamp ?? dataValue?.serverTimestamp;
    const status = dataValue ? dataValue.statusCode.name : "";
    this.header.setContent(
      [
        `{muted-fg}NodeId{/muted-fg} ${blessed.escape(this.node.nodeId.toString())}`,
        `{muted-fg}Type{/muted-fg}   ${blessed.escape(type)}${blessed.escape(what)}`,
        `{muted-fg}Status{/muted-fg} ${blessed.escape(status)}${time ? "  {muted-fg}at{/muted-fg} " + time.toISOString() : ""}` +
          (this.frozen ? "  {warn-fg}paused{/warn-fg}" : ""),
      ].join("\n")
    );

    const scroll = this.body.getScroll();
    this.body.setContent(variant ? inspectorLines(variant, this.mode).join("\n") : "(waiting for the first value)");
    if (resetScroll) this.body.setScroll(0);
    else this.body.setScroll(scroll);

    const modeKeys = modes.length > 1
      ? modes
          .map((m) => (m === this.mode ? `{selection-bg}{selectionText-fg} ${MODE_KEY[m]} ${MODE_LABEL[m]} {/selectionText-fg}{/selection-bg}` : `{key-fg}${MODE_KEY[m]}{/key-fg} ${MODE_LABEL[m]}`))
          .join("  ") + "  {key-fg}Tab{/key-fg} next view   "
      : "";
    this.footer.setContent(
      ` ${modeKeys}{key-fg}↑/↓ PgUp/PgDn g/G{/key-fg} scroll   {key-fg}p{/key-fg} ${this.frozen ? "resume" : "pause"}   {key-fg}Esc/q{/key-fg} close`
    );
    this.screen.render();
  }
}
