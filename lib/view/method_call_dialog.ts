/**
 * The method call dialog (key [k] on a method in the tree): one typed field per
 * input argument, checked as you type, then the output arguments and the status
 * of the call, in place. The values typed are kept per method for the session.
 */
import blessed from "blessed";
import "../theme/roles.js";
import { DataType, NodeId, StatusCodes, Variant } from "node-opcua-client";
import type { MethodArgumentInfo, MethodCallOutcome, MethodInfo, Model } from "../model/model.js";
import { describeExpectedInput, formatVariant, isArrayRank, parseValue, ParseResult } from "../model/value_parser.js";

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
  switch (arg.dataType) {
    case DataType.Boolean:
      return "false";
    case DataType.SByte:
    case DataType.Byte:
    case DataType.Int16:
    case DataType.UInt16:
    case DataType.Int32:
    case DataType.UInt32:
    case DataType.Int64:
    case DataType.UInt64:
    case DataType.Float:
    case DataType.Double:
      return "0";
    case DataType.DateTime:
      return "now";
    default:
      return "";
  }
}

type CallState =
  | { kind: "idle" }
  | { kind: "calling" }
  | { kind: "done"; outcome: MethodCallOutcome }
  | { kind: "failed"; message: string };

export class MethodCallDialog {
  /** the values typed for each method, kept for the session */
  private static remembered = new Map<string, string[]>();

  private container?: blessed.Widgets.BoxElement;
  private previousFocus?: blessed.Widgets.BlessedElement;
  private info?: MethodInfo;
  private loadError?: string;
  private texts: string[] = [];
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
    this.current = 0;
    this.attempted = false;
    this.state = { kind: "idle" };
    this.callCount = 0;

    this.container = blessed.box({
      parent: this.screen,
      top: "center",
      left: "center",
      width: "80%",
      height: 9,
      border: "line",
      tags: true,
      label: ` {bold}{title-fg}Call{/title-fg}{/bold} ${esc(displayName ?? methodId.toString())} `,
      style: { border: { fg: "popup" } },
    });
    // the dialog reads every key while it is open: the menu, Tab and q must not act behind it
    this.screen.grabKeys = true;
    this.container.on("keypress", (ch: string, key: blessed.Widgets.Events.IKeyEventArg) => this.onKey(ch, key));
    this.container.focus();
    this.container.setContent(" {muted-fg}reading the method's arguments…{/muted-fg}");
    this.screen.render();

    try {
      const info = await this.model.getMethodInfo(methodId, parentId);
      if (!this.container) return; // closed while loading
      this.info = info;
      const saved = MethodCallDialog.remembered.get(methodId.toString());
      this.texts = info.inputArguments.map((arg, i) => saved?.[i] ?? initialText(arg));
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
      MethodCallDialog.remembered.set(this.info.methodId.toString(), [...this.texts]);
    }
    this.screen.grabKeys = false;
    this.container.destroy();
    this.container = undefined;
    this.previousFocus?.focus();
    this.screen.render();
  }

  private parsed(i: number): ParseResult {
    return parseValue(this.texts[i], this.info!.inputArguments[i]);
  }

  private onKey(ch: string, key: blessed.Widgets.Events.IKeyEventArg): void {
    if (key.name === "escape") {
      this.close();
      return;
    }
    if (!this.info || this.state.kind === "calling") {
      return;
    }
    const n = this.info.inputArguments.length;
    switch (key.full) {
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
        if (n) this.texts[this.current] = this.texts[this.current].slice(0, -1);
        break;
      case "C-u":
        if (n) this.texts[this.current] = "";
        break;
      default:
        if (n && ch && !key.ctrl && !key.meta && !/^[\x00-\x1f\x7f]$/.test(ch)) {
          this.texts[this.current] += ch;
        } else {
          return;
        }
    }
    this.draw();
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
    MethodCallDialog.remembered.set(info.methodId.toString(), [...this.texts]);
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
    const args = this.texts.join(", ");
    const outputs = outcome.outputArguments.length
      ? info.outputArguments.map((arg, i) => `${arg.name}=${formatVariant(outcome.outputArguments[i], arg.enumValues)}`).join(", ")
      : "";
    console.log(
      `call ${info.objectName}.${info.methodName}(${args}) → ${outcome.statusCode.name}${outputs ? "  " + outputs : ""}  (${outcome.durationMs} ms)`
    );
  }

  /** the dialog's text, also used by the tests */
  public lines(innerWidth: number): string[] {
    if (this.loadError) {
      return [
        ` {error-fg}✖ cannot read this method's arguments: ${esc(this.loadError)}{/error-fg}`,
        "",
        " {key-fg}Esc{/key-fg} close",
      ];
    }
    const info = this.info;
    if (!info) {
      return [" {muted-fg}reading the method's arguments…{/muted-fg}"];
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
          : this.attempted || this.texts[i] !== ""
            ? "{error-fg}✖{/error-fg}"
            : "{muted-fg}·{/muted-fg}";
      const pointer = isCurrent ? "{accent-fg}▶{/accent-fg}" : " ";
      const name = isCurrent ? `{bold}${esc(arg.name.padEnd(nameW))}{/bold}` : esc(arg.name.padEnd(nameW));
      const value = isCurrent
        ? `{underline}${esc(fit(this.texts[i], true))}{/underline}{inverse} {/inverse}`
        : esc(fit(this.texts[i], false));
      out.push(` ${pointer} ${name}  {muted-fg}${esc(typeLabel(arg).padEnd(typeW))}{/muted-fg}  ${value}  ${marker}`);
      const indent = " ".repeat(3 + nameW + 2);
      if (serverBad) {
        out.push(`${indent}{error-fg}the server rejected this argument: ${esc(serverStatus.name)}{/error-fg}`);
      } else if (!r.ok && (this.attempted || this.texts[i] !== "")) {
        out.push(`${indent}{error-fg}${esc(r.error)}{/error-fg}`);
      } else if (isCurrent) {
        const hint = [arg.description, describeExpectedInput(arg)].filter(Boolean).join(" · ");
        out.push(`${indent}{muted-fg}${esc(hint)}{/muted-fg}`);
      }
    });

    out.push("");
    out.push(" {bold}Output arguments{/bold}");
    if (info.outputArguments.length === 0) {
      out.push("   {muted-fg}none{/muted-fg}");
    }
    info.outputArguments.forEach((arg, i) => {
      let value = "{muted-fg}—{/muted-fg}";
      if (this.state.kind === "done" && this.state.outcome.outputArguments[i]) {
        value = `{bold}${esc(formatVariant(this.state.outcome.outputArguments[i], arg.enumValues))}{/bold}`;
      }
      out.push(`   ${esc(arg.name.padEnd(nameW))}  {muted-fg}${esc(typeLabel(arg).padEnd(typeW))}{/muted-fg}  ${value}`);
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
    const lines = this.lines(innerWidth);
    const maxHeight = Math.max(8, ((this.screen.height as number) || 30) - 2);
    this.container.height = Math.min(lines.length + 2, maxHeight);
    this.container.setContent(lines.join("\n"));
    this.screen.render();
  }
}
