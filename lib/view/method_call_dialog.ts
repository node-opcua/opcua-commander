/**
 * The method call dialog (key [k] on a method in the tree): one typed field per
 * input argument, checked as you type, then the output arguments and the status
 * of the call, in place. The values typed are kept per method for the session.
 *
 * A structure, or the elements of an array, are edited in a tree ([→]).
 */
import blessed from "blessed";
import { asPopup } from "../widget/popup_surface.js";
import "../theme/roles.js";
import { DataType, NodeId, StatusCodes, Variant } from "node-opcua-client";
import type { MethodArgumentInfo, MethodCallOutcome, MethodInfo, Model } from "../model/model.js";
import { typeOfStructure } from "../model/data_types.js";
import { EditableValue } from "../model/editable_value.js";
import { truncate } from "../model/value_format.js";
import { defaultScalarText, describeExpectedInput, formatVariant, isArrayRank, parseValue, ParseResult } from "../model/value_parser.js";
import { ValueTree } from "./value_tree.js";

/** escape blessed tags in text that comes from the server or the user */
function esc(text: string): string {
  return text.replace(/[{}]/g, (c) => (c === "{" ? "{open}" : "{close}"));
}

function typeLabel(arg: MethodArgumentInfo): string {
  return arg.dataTypeName + (isArrayRank(arg.valueRank) ? "[]" : "");
}

/** a value to start from, so that the field shows the expected shape */
export function initialText(arg: MethodArgumentInfo): string {
  if (isArrayRank(arg.valueRank)) return "[]";
  if (arg.enumValues && arg.enumValues.size) return [...arg.enumValues.values()][0];
  return arg.dataType === DataType.NodeId || arg.dataType === DataType.Guid ? "" : defaultScalarText(arg);
}

/** no text can be typed for it: it is always edited in the tree */
const isStructure = (arg: MethodArgumentInfo) => arg.type?.kind === "structure" || arg.type?.kind === "union" || (arg.type?.kind === "abstract" && arg.type.structure);
/** the tree can be opened for it */
const hasTree = (arg: MethodArgumentInfo) => isStructure(arg) || arg.type?.kind === "abstract" || (arg.type?.kind === "scalar" && isArrayRank(arg.valueRank));

/** a value of the server, for the results of a call: a structure in several lines */
function outputLines(variant: Variant, enumValues: Map<number, string> | undefined, width: number): string[] {
  if (variant.dataType !== DataType.ExtensionObject || !variant.value) return [`{bold}${esc(formatVariant(variant, enumValues))}{/bold}`];
  const isArray = Array.isArray(variant.value);
  const first = isArray ? variant.value[0] : variant.value;
  const root = EditableValue.root("", first ? typeOfStructure(first) : { kind: "opaque", name: "", dataType: DataType.ExtensionObject }, isArray ? 1 : -1, variant);
  root.expandAll();
  return root.rows().map(({ node, depth }, i) => {
    const value = node.present && node.shape === "scalar" ? `{bold}${esc(truncate(node.text, width - depth * 2 - node.name.length - 2))}{/bold}` : `{muted-fg}${esc(node.summary)}{/muted-fg}`;
    return i === 0 ? value : `${"  ".repeat(depth - 1)}${esc(node.name)}  ${value}`;
  });
}

type CallState =
  | { kind: "idle" }
  | { kind: "calling" }
  | { kind: "done"; outcome: MethodCallOutcome }
  | { kind: "failed"; message: string };

export class MethodCallDialog {
  /** the values typed for each method, kept for the session */
  private static remembered = new Map<string, { texts: string[]; values: (EditableValue | undefined)[] }>();

  private container?: blessed.Widgets.BoxElement;
  private previousFocus?: blessed.Widgets.BlessedElement;
  private info?: MethodInfo;
  private loadError?: string;
  private texts: string[] = [];
  /** the arguments edited in a tree; the others are the text typed */
  private values: (EditableValue | undefined)[] = [];
  /** the tree of the current argument, while it is open */
  private tree?: ValueTree;
  /** the first line shown, when the results are longer than the screen */
  private scrolled = 0;
  private current = 0;
  private attempted = false;
  private state: CallState = { kind: "idle" };
  private callCount = 0;

  constructor(private screen: blessed.Widgets.Screen, private model: Model) {}

  public get isOpen(): boolean {
    return !!this.container;
  }

  public async open(methodId: NodeId, parentId?: NodeId, displayName?: string): Promise<void> {
    if (this.container) {
      return;
    }
    this.previousFocus = this.screen.focused as blessed.Widgets.BlessedElement;
    this.info = undefined;
    this.loadError = undefined;
    this.texts = [];
    this.values = [];
    this.tree = undefined;
    this.scrolled = 0;
    this.current = 0;
    this.attempted = false;
    this.state = { kind: "idle" };
    this.callCount = 0;

    this.container = asPopup(blessed.box({
      parent: this.screen,
      top: "center",
      left: "center",
      width: "80%",
      height: 9,
      border: "line",
      tags: true,
      label: ` {bold}{title-fg}Call{/title-fg}{/bold} ${esc(displayName ?? methodId.toString())} `,
      style: { border: { fg: "popup" } },
    }));
    // the dialog reads every key while it is open: the menu, Tab and q must not act behind it
    this.screen.grabKeys = true;
    this.container.on("keypress", (ch: string, key: blessed.Widgets.Events.IKeyEventArg) => this.onKey(ch, key));
    this.container.focus();
    this.container.setContent(" {muted-fg}reading the method's arguments… the first structure of a session can take a few seconds{/muted-fg}");
    this.screen.render();

    try {
      const info = await this.model.getMethodInfo(methodId, parentId);
      if (!this.container) return; // closed while loading
      this.info = info;
      const saved = MethodCallDialog.remembered.get(methodId.toString());
      this.texts = info.inputArguments.map((arg, i) => saved?.texts[i] ?? initialText(arg));
      this.values = info.inputArguments.map((arg, i) => saved?.values[i] ?? (isStructure(arg) ? this.newValue(arg) : undefined));
      this.container.setLabel(` {bold}{title-fg}Call{/title-fg}{/bold} {bold}${esc(info.objectName)}.${esc(info.methodName)}{/bold}() `);
    } catch (err) {
      this.loadError = (err as Error).message;
    }
    this.draw();
  }

  public close(): void {
    if (!this.container) {
      return;
    }
    if (this.info) {
      this.remember();
    }
    this.screen.grabKeys = false;
    this.container.destroy();
    this.container = undefined;
    this.previousFocus?.focus();
    this.screen.render();
  }

  private remember(): void {
    MethodCallDialog.remembered.set(this.info!.methodId.toString(), { texts: [...this.texts], values: [...this.values] });
  }

  private newValue(arg: MethodArgumentInfo, variant?: Variant): EditableValue {
    return EditableValue.root(arg.name, arg.type!, arg.valueRank, variant);
  }

  private parsed(i: number): ParseResult {
    const value = this.values[i];
    if (!value) return parseValue(this.texts[i], this.info!.inputArguments[i]);
    const wrong = value.firstError();
    if (wrong) return { ok: false, error: `${wrong === value ? "" : wrong.path + ": "}${wrong.error}` };
    return { ok: true, variant: value.toVariant() };
  }

  /** edit the current argument in a tree, from the text typed so far */
  private openTree(): void {
    const arg = this.info!.inputArguments[this.current];
    if (!arg || !hasTree(arg)) return;
    if (!this.values[this.current]) {
      // nothing typed for a value of any type: the type is chosen first
      const empty = arg.type!.kind === "abstract" && this.texts[this.current] === "";
      const typed: ParseResult = empty ? { ok: false, error: "" } : this.parsed(this.current);
      this.values[this.current] = this.newValue(arg, typed.ok ? typed.variant : undefined);
    }
    const value = this.values[this.current]!;
    this.tree = new ValueTree(value, this.model.dataTypes, () => this.draw());
    const wrong = value.firstError();
    if (wrong && this.attempted) this.tree.select(wrong);
  }

  private closeTree(): void {
    this.tree = undefined;
    const value = this.values[this.current]!;
    // an array of simple values is a text again, that can be typed
    if (value.declared.kind === "scalar" && !value.firstError()) {
      this.texts[this.current] = JSON.stringify(value.children.map((child) => child.text));
      this.values[this.current] = undefined;
    }
  }

  private onKey(ch: string, key: blessed.Widgets.Events.IKeyEventArg): void {
    if (this.tree) {
      if ((key.full === "escape" && !this.tree.isPicking) || key.full === "C-s") this.closeTree();
      else this.tree.onKey(ch, key);
      this.draw();
      return;
    }
    if (key.name === "escape") {
      this.close();
      return;
    }
    if (!this.info || this.state.kind === "calling") {
      return;
    }
    const n = this.info.inputArguments.length;
    const arg = this.info.inputArguments[this.current];
    if (key.full === "pagedown" || key.full === "pageup") {
      this.scrolled += key.full === "pagedown" ? 10 : -10;
      this.draw();
      return;
    }
    this.scrolled = 0;
    // no text for a structure: typing opens it
    if (n && isStructure(arg) && ((ch && !key.ctrl && !key.meta && /^[^\x00-\x1f\x7f]$/.test(ch)) || key.full === "backspace")) {
      this.openTree();
      this.draw();
      return;
    }
    switch (key.full) {
      case "right":
        this.openTree();
        break;
      case "tab":
      case "down":
        if (n) this.current = (this.current + 1) % n;
        break;
      case "S-tab":
      case "up":
        if (n) this.current = (this.current + n - 1) % n;
        break;
      // one Enter press arrives as "return" and "enter": react to "enter" only, or a method would be called twice
      case "enter":
        void this.call();
        return;
      case "backspace":
        if (n) this.edit(this.values[this.current] ? "" : this.texts[this.current].slice(0, -1));
        break;
      case "C-u":
        if (n) this.edit("");
        break;
      default:
        if (n && ch && !key.ctrl && !key.meta && !/^[\x00-\x1f\x7f]$/.test(ch)) {
          this.edit((this.values[this.current] ? "" : this.texts[this.current]) + ch);
        } else {
          return;
        }
    }
    this.draw();
  }

  /** a text for the current argument, in place of what was edited in the tree */
  private edit(text: string): void {
    const arg = this.info!.inputArguments[this.current];
    this.texts[this.current] = text;
    this.values[this.current] = isStructure(arg) ? this.newValue(arg) : undefined;
  }

  private async call(): Promise<void> {
    const info = this.info!;
    this.attempted = true;
    const variants: Variant[] = [];
    for (let i = 0; i < info.inputArguments.length; i++) {
      const r = this.parsed(i);
      if (!r.ok) {
        this.current = i;
        this.draw();
        return;
      }
      variants.push(r.variant);
    }
    this.remember();
    this.state = { kind: "calling" };
    this.draw();
    try {
      const outcome = await this.model.callMethod(info, variants);
      this.state = { kind: "done", outcome };
      this.callCount++;
      this.logCall(info, outcome);
    } catch (err) {
      this.state = { kind: "failed", message: (err as Error).message };
      console.log(`call ${info.objectName}.${info.methodName} failed: ${(err as Error).message}`);
    }
    if (this.container) {
      this.draw();
    }
  }

  private logCall(info: MethodInfo, outcome: MethodCallOutcome): void {
    const args = this.texts.map((text, i) => this.values[i]?.preview(80) ?? text).join(", ");
    const outputs = outcome.outputArguments.length
      ? info.outputArguments.map((arg, i) => `${arg.name}=${formatVariant(outcome.outputArguments[i], arg.enumValues)}`).join(", ")
      : "";
    console.log(
      `call ${info.objectName}.${info.methodName}(${args}) → ${outcome.statusCode.name}${outputs ? "  " + outputs : ""}  (${outcome.durationMs} ms)`
    );
  }

  /** the dialog's text, also used by the tests */
  public lines(innerWidth: number, height = 30): string[] {
    if (this.loadError) {
      return [
        ` {error-fg}✖ cannot read this method's arguments: ${esc(this.loadError)}{/error-fg}`,
        "",
        " {key-fg}Esc{/key-fg} close",
      ];
    }
    const info = this.info;
    if (!info) {
      return [" {muted-fg}reading the method's arguments… the first structure of a session can take a few seconds{/muted-fg}"];
    }
    if (this.tree) {
      const arg = info.inputArguments[this.current];
      const done = this.tree.isPicking ? "" : "  {key-fg}Esc{/key-fg} back to the call";
      return [
        ` {bold}${esc(arg.name)}{/bold}  {muted-fg}${esc([typeLabel(arg), arg.description].filter(Boolean).join(" · "))}{/muted-fg}`,
        "",
        ...this.tree.lines(innerWidth, height - 4),
        "",
        ` ${this.tree.keys()}${done}`,
      ];
    }
    const out: string[] = [];
    out.push(
      ` {muted-fg}method{/muted-fg} ${esc(info.methodId.toString())}   {muted-fg}object{/muted-fg} ${esc(info.objectId?.toString() ?? "unknown")}`
    );
    if (!info.executable) {
      out.push(" {warn-fg}⚠ the server says this method is not executable{/warn-fg}");
    } else if (!info.userExecutable) {
      out.push(" {warn-fg}⚠ the server says your user may not execute this method{/warn-fg}");
    }
    if (!info.objectId) {
      out.push(" {error-fg}✖ no object has this method as a component: it cannot be called{/error-fg}");
    }

    const all = [...info.inputArguments, ...info.outputArguments];
    const nameW = Math.max(4, ...all.map((a) => a.name.length));
    const typeW = Math.max(4, ...all.map((a) => typeLabel(a).length));
    const valueW = Math.max(10, innerWidth - (3 + nameW + 2 + typeW + 2) - 3);
    const fit = (s: string, cursor: boolean) => {
      const room = cursor ? valueW - 1 : valueW;
      return s.length > room ? "…" + s.slice(s.length - room + 1) : s;
    };
    const serverResults = this.state.kind === "done" ? this.state.outcome.inputArgumentResults : [];

    out.push("");
    out.push(" {bold}Input arguments{/bold}");
    if (info.inputArguments.length === 0) {
      out.push("   {muted-fg}none{/muted-fg}");
    }
    info.inputArguments.forEach((arg, i) => {
      const isCurrent = i === this.current;
      const r = this.parsed(i);
      const serverStatus = serverResults[i];
      const serverBad = serverStatus && serverStatus.value !== StatusCodes.Good.value;
      const marker = serverBad
        ? "{error-fg}✖{/error-fg}"
        : r.ok
          ? "{ok-fg}✔{/ok-fg}"
          : this.attempted || (this.texts[i] !== "" && !this.values[i])
            ? "{error-fg}✖{/error-fg}"
            : "{muted-fg}·{/muted-fg}";
      const pointer = isCurrent ? "{accent-fg}▶{/accent-fg}" : " ";
      const name = isCurrent ? `{bold}${esc(arg.name.padEnd(nameW))}{/bold}` : esc(arg.name.padEnd(nameW));
      const edited = this.values[i];
      let value: string;
      if (edited) {
        const count = edited.isArray ? edited.summary + "  " : "";
        const shown = esc(count + edited.preview(valueW - count.length));
        value = isCurrent ? `{bold}${shown}{/bold}` : shown;
      } else {
        value = isCurrent ? `{underline}${esc(fit(this.texts[i], true))}{/underline}{inverse} {/inverse}` : esc(fit(this.texts[i], false));
      }
      out.push(` ${pointer} ${name}  {muted-fg}${esc(typeLabel(arg).padEnd(typeW))}{/muted-fg}  ${value}  ${marker}`);
      const indent = " ".repeat(3 + nameW + 2);
      if (serverBad) {
        out.push(`${indent}{error-fg}the server rejected this argument: ${esc(serverStatus.name)}{/error-fg}`);
      } else if (!r.ok && (this.attempted || (this.texts[i] !== "" && !edited))) {
        out.push(`${indent}{error-fg}${esc(r.error)}{/error-fg}`);
      } else if (isCurrent) {
        const expected = isStructure(arg) ? "" : describeExpectedInput(arg);
        const hint = [arg.description, expected].filter(Boolean).join(" · ");
        const tree = hasTree(arg) ? `{key-fg}→{/key-fg} {muted-fg}edit ${isStructure(arg) && !isArrayRank(arg.valueRank) ? "its fields" : isArrayRank(arg.valueRank) ? "its elements" : "with a type"}${hint ? " · " : ""}{/muted-fg}` : "";
        out.push(`${indent}${tree}{muted-fg}${esc(hint)}{/muted-fg}`);
      }
    });

    out.push("");
    out.push(" {bold}Output arguments{/bold}");
    if (info.outputArguments.length === 0) {
      out.push("   {muted-fg}none{/muted-fg}");
    }
    info.outputArguments.forEach((arg, i) => {
      const result = this.state.kind === "done" ? this.state.outcome.outputArguments[i] : undefined;
      const [value, ...inside] = result ? outputLines(result, arg.enumValues, innerWidth - 8) : ["{muted-fg}—{/muted-fg}"];
      out.push(`   ${esc(arg.name.padEnd(nameW))}  {muted-fg}${esc(typeLabel(arg).padEnd(typeW))}{/muted-fg}  ${value}`);
      out.push(...inside.map((line) => `     ${line}`));
    });

    out.push("");
    switch (this.state.kind) {
      case "idle": {
        const invalid = info.inputArguments.filter((_, i) => !this.parsed(i).ok).length;
        out.push(
          invalid && this.attempted
            ? ` {error-fg}fix ${invalid} argument${invalid > 1 ? "s" : ""} to call the method{/error-fg}`
            : ` {muted-fg}press Enter to call ${esc(info.methodName)} on ${esc(info.objectName)}{/muted-fg}`
        );
        break;
      }
      case "calling":
        out.push(" {warn-fg}calling…{/warn-fg}");
        break;
      case "done": {
        const sc = this.state.outcome.statusCode;
        const good = sc.value === StatusCodes.Good.value || sc.name.startsWith("Good");
        const times = this.callCount > 1 ? ` · call #${this.callCount}` : "";
        out.push(
          good
            ? ` {ok-fg}✔ ${esc(sc.name)}{/ok-fg} {muted-fg}· ${this.state.outcome.durationMs} ms${times}{/muted-fg}`
            : ` {error-fg}✖ ${esc(sc.name)}{/error-fg} {muted-fg}${esc(sc.description)} · ${this.state.outcome.durationMs} ms${times}{/muted-fg}`
        );
        break;
      }
      case "failed":
        out.push(` {error-fg}✖ ${esc(this.state.message)}{/error-fg}`);
        break;
    }
    out.push(
      " {key-fg}Tab/↑↓{/key-fg} argument  {key-fg}Enter{/key-fg} call  {key-fg}Ctrl-U{/key-fg} clear  {key-fg}Esc{/key-fg} close"
    );
    return out;
  }

  private draw(): void {
    if (!this.container) {
      return;
    }
    const screenWidth = (this.screen.width as number) || 100;
    const innerWidth = Math.floor(screenWidth * 0.8) - 2;
    const maxHeight = Math.max(8, ((this.screen.height as number) || 30) - 2);
    let lines = this.lines(innerWidth, maxHeight - 2);
    this.container.height = Math.min(lines.length + 2, maxHeight);
    // too long for the screen: the status and the keys stay in view
    const room = maxHeight - 2;
    if (lines.length > room) {
      const end = lines.slice(-2);
      const body = lines.slice(0, -2);
      const space = room - end.length - 1;
      this.scrolled = Math.max(0, Math.min(this.scrolled, body.length - space));
      const left = body.length - space - this.scrolled;
      lines = [...body.slice(this.scrolled, this.scrolled + space), ` {key-fg}PgUp/PgDn{/key-fg} {muted-fg}${left > 0 ? `↓ ${left} more lines` : "end"}{/muted-fg}`, ...end];
    } else {
      this.scrolled = 0;
    }
    this.container.setContent(lines.join("\n"));
    this.screen.render();
  }
}
