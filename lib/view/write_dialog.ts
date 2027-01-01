/**
 * The write dialog (key [w] on a Variable): its value, from a simple number to
 * a structure with unions, optional fields and arrays, edited in a tree and
 * written with one key. The status of the write is shown in place.
 */
import blessed from "blessed";
import { asPopup } from "../widget/popup_surface.js";
import "../theme/roles.js";
import type { NodeId } from "node-opcua-client";
import type { Model, WritableVariable } from "../model/model.js";
import { EditableValue } from "../model/editable_value.js";
import { truncate } from "../model/value_format.js";
import { ValueTree } from "./value_tree.js";

const esc = blessed.escape;

type State = { kind: "idle" } | { kind: "writing" } | { kind: "read" } | { kind: "written"; ms: number } | { kind: "refused"; reason: string };

/** "Scalar", "Array", "Matrix 2×3", from the ValueRank */
export function rankLabel(valueRank: number, arrayDimensions?: ArrayLike<number> | null): string {
  const names: Record<number, string> = { [-3]: "Scalar or Array", [-2]: "Any rank", [-1]: "Scalar", 0: "Array or Matrix", 1: "Array" };
  return names[valueRank] ?? `Matrix ${Array.from(arrayDimensions ?? []).join("×") || `of ${valueRank} dimensions`}`;
}

export class WriteDialog {
  private container?: blessed.Widgets.BoxElement;
  private previousFocus?: blessed.Widgets.BlessedElement;
  private nodeId!: NodeId;
  private variable?: WritableVariable;
  private tree?: ValueTree;
  private loadError?: string;
  private state: State = { kind: "idle" };

  constructor(private screen: blessed.Widgets.Screen, private model: Model) {}

  public get isOpen(): boolean {
    return !!this.container;
  }

  public async open(nodeId: NodeId, displayName?: string): Promise<void> {
    if (this.container) return;
    this.previousFocus = this.screen.focused as blessed.Widgets.BlessedElement;
    this.nodeId = nodeId;
    this.variable = undefined;
    this.tree = undefined;
    this.container = asPopup(blessed.box({
      parent: this.screen,
      top: "center",
      left: "center",
      width: "80%",
      height: 9,
      border: "line",
      tags: true,
      label: ` {bold}{title-fg}Write{/title-fg} ${esc(displayName ?? nodeId.toString())}{/bold} `,
      style: { border: { fg: "popup" } },
    }));
    // the dialog reads every key while it is open: the menu, Tab and q must not act behind it
    this.screen.grabKeys = true;
    this.container.on("keypress", (ch: string, key: blessed.Widgets.Events.IKeyEventArg) => this.onKey(ch, key));
    this.container.focus();
    await this.read();
  }

  /** read the value again and start from it */
  private async read(again = false): Promise<void> {
    const container = this.container;
    this.loadError = undefined;
    this.state = { kind: "idle" };
    if (!again) this.draw();
    try {
      const variable = await this.model.readForWriting(this.nodeId);
      if (this.container !== container) return; // closed while reading
      this.variable = variable;
      const root = EditableValue.root("Value", variable.type, variable.valueRank, variable.variant, variable.arrayDimensions);
      this.tree = new ValueTree(root, this.model.dataTypes, () => this.draw());
      if (again) this.state = { kind: "read" };
    } catch (err) {
      if (this.container !== container) return;
      if (again) this.state = { kind: "refused", reason: (err as Error).message };
      else this.loadError = (err as Error).message;
    }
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
    if (key.full === "escape" && !this.tree?.isPicking) return this.close();
    if (!this.tree || this.state.kind === "writing") return;
    if (!this.tree.isPicking && key.full === "C-r") return void this.read(true);
    if (!this.tree.isPicking && key.full === "C-s") return void this.write();
    if (this.tree.onKey(ch, key)) {
      this.state = { kind: "idle" };
      this.draw();
    } else if (key.full === "enter") {
      void this.write();
    }
  }

  private async write(): Promise<void> {
    const { root } = this.tree!;
    const wrong = root.firstError();
    if (wrong) {
      this.tree!.select(wrong);
      this.state = { kind: "refused", reason: `${wrong === root ? "" : wrong.path + ": "}${wrong.error}` };
      return this.draw();
    }
    this.state = { kind: "writing" };
    this.draw();
    const started = Date.now();
    try {
      const statusCode = await this.model.writeValue(this.nodeId, root.toVariant());
      this.state = statusCode.isGood() ? { kind: "written", ms: Date.now() - started } : { kind: "refused", reason: `${statusCode.name} · ${statusCode.description}` };
      console.log(`write ${this.nodeId.toString()} = ${root.preview(80)} → ${statusCode.name}`);
    } catch (err) {
      this.state = { kind: "refused", reason: (err as Error).message };
      console.log(`write ${this.nodeId.toString()} failed: ${(err as Error).message}`);
    }
    this.draw();
  }

  /** the dialog's text, also used by the tests */
  public lines(width: number, height: number): string[] {
    const close = " {key-fg}Esc{/key-fg} close";
    if (this.loadError) return [` {error-fg}✖ cannot write this node: ${esc(this.loadError)}{/error-fg}`, "", close];
    const { variable, tree } = this;
    if (!variable || !tree) return [" {muted-fg}reading the value and its DataType… the first structure of a session can take a few seconds{/muted-fg}", "", close];

    const out = [
      ` {muted-fg}NodeId{/muted-fg} ${esc(variable.nodeId.toString())}   {muted-fg}DataType{/muted-fg} ${esc(variable.type.name)}   {muted-fg}ValueRank{/muted-fg} ${rankLabel(variable.valueRank, variable.arrayDimensions)}`,
    ];
    if (!variable.writable) out.push(" {warn-fg}⚠ the AccessLevel of this Variable does not allow writing{/warn-fg}");
    else if (!variable.userWritable) out.push(" {warn-fg}⚠ the UserAccessLevel does not allow you to write this Variable{/warn-fg}");
    if (!variable.statusCode.isGoodish()) out.push(` {warn-fg}⚠ the value read is ${esc(variable.statusCode.name)}{/warn-fg}`);
    out.push("");

    const footer = [
      tree.isSimple || tree.isPicking ? "" : " {muted-fg}the entire Value attribute is written: a change made meanwhile on the server is overwritten{/muted-fg}",
      this.stateLine(width),
      ` ${tree.keys()}`,
      ` {key-fg}${tree.isSimple ? "Enter" : "Ctrl-S"}{/key-fg} write  {key-fg}Ctrl-R{/key-fg} read again, forget the changes  {key-fg}Esc{/key-fg} close`,
    ];
    if (tree.isPicking) footer.splice(3, 1, "");
    out.push(...tree.lines(width, Math.max(4, height - out.length - footer.length)), ...footer);
    return out;
  }

  private stateLine(width: number): string {
    switch (this.state.kind) {
      case "idle":
        return "";
      case "writing":
        return " {warn-fg}writing…{/warn-fg}";
      case "read":
        return " {ok-fg}✔ the value of the server{/ok-fg}";
      case "written":
        return ` {ok-fg}✔ Good{/ok-fg} {muted-fg}· written in ${this.state.ms} ms{/muted-fg}`;
      case "refused":
        return ` {error-fg}✖ ${esc(truncate(this.state.reason, width - 4))}{/error-fg}`;
    }
  }

  private draw(): void {
    if (!this.container) return;
    const width = Math.floor(((this.screen.width as number) || 100) * 0.8) - 2;
    const maxHeight = Math.max(10, ((this.screen.height as number) || 30) - 2);
    const lines = this.lines(width, maxHeight - 2);
    this.container.height = Math.min(lines.length + 2, maxHeight);
    this.container.setContent(lines.join("\n"));
    this.screen.render();
  }
}
