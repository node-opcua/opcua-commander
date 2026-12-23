/**
 * The editor of a value: a Name / Type / Value tree where scalars are typed in
 * place, optional fields are added or removed, a union has one of its members,
 * arrays grow and shrink, and an abstract type is given a concrete one.
 *
 * It draws lines and reads keys; the dialog around it (Write, Call) owns the
 * box, the keyboard and what is done with the value.
 */
import blessed from "blessed";
import "../theme/roles.js";
import { DataType } from "node-opcua-client";
import type { DataTypes, TypeChoice } from "../model/data_types.js";
import type { EditableValue } from "../model/editable_value.js";
import { describeExpectedInput } from "../model/value_parser.js";
import { printable, truncate } from "../model/value_format.js";

const esc = blessed.escape;

interface Choice {
  name: string;
  pick(isArray: boolean): void | Promise<void>;
}

/** a list to choose from, over the tree; typing filters it */
interface Picker {
  title: string;
  choices: Choice[];
  current: number;
  filter: string;
  /** scalar or array: undefined when it is not a choice */
  isArray?: boolean;
  loading?: boolean;
  error?: string;
}

export interface TreeKey {
  name?: string;
  full?: string;
  ctrl?: boolean;
  meta?: boolean;
}

// eslint-disable-next-line no-control-regex
const isTyped = (ch: string | undefined, key: TreeKey) => !!ch && !key.ctrl && !key.meta && !/^[\x00-\x1f\x7f]$/.test(ch);

export class ValueTree {
  private current: EditableValue;
  private top = 0;
  /** the row was just entered: the first key typed replaces its text */
  private fresh = true;
  private picker?: Picker;

  constructor(public readonly root: EditableValue, private types: DataTypes, private redraw: () => void) {
    this.current = root;
    // a structure opens on its first field: the root itself is seldom what one wants to change
    if (!root.isLeaf && root.children.length) this.current = root.children[0];
  }

  public get isPicking(): boolean {
    return !!this.picker;
  }

  /** one value and nothing else: Enter is free for the dialog */
  public get isSimple(): boolean {
    return this.root.shape === "scalar" && !this.root.canChooseType;
  }

  /** go to a value, opening what hides it */
  public select(node: EditableValue): void {
    for (let up = node.parent; up; up = up.parent) up.expanded = true;
    this.current = node;
    this.fresh = true;
  }

  private rows() {
    return this.root.rows();
  }

  private move(step: number): void {
    const rows = this.rows();
    const index = rows.findIndex((r) => r.node === this.current);
    this.current = rows[Math.min(rows.length - 1, Math.max(0, index + step))].node;
    this.fresh = true;
  }

  // ---- keys ----------------------------------------------------------------

  /** true when the key was for the tree */
  public onKey(ch: string | undefined, key: TreeKey): boolean {
    if (this.picker) return this.onPickerKey(ch, key);
    const node = this.current;
    const scalar = node.present && node.shape === "scalar";
    const choices = scalar ? this.scalarChoices(node) : [];
    switch (key.full) {
      case "down":
      case "tab":
        this.move(1);
        return true;
      case "up":
      case "S-tab":
        this.move(-1);
        return true;
      case "pagedown":
        this.move(10);
        return true;
      case "pageup":
        this.move(-10);
        return true;
      case "right":
        if (choices.length) this.cycle(node, choices, 1);
        else if (!node.isLeaf && !node.expanded) node.expanded = true;
        else if (!node.isLeaf) this.move(1);
        return true;
      case "left":
        if (choices.length) this.cycle(node, choices, -1);
        else if (!node.isLeaf && node.expanded) node.expanded = false;
        else if (node.parent) this.select(node.parent);
        return true;
      // one Enter press arrives as "return" and "enter": react to "enter" only
      case "enter":
        return this.enter(node, choices);
      case "C-t":
        if (node.canChooseType && node.present) this.pickType(node);
        return true;
      case "C-n":
        this.add(node);
        return true;
      case "C-d":
      case "delete":
        this.remove(node);
        return true;
      case "C-u":
        if (scalar) this.type(node, "");
        return true;
      case "backspace":
        if (scalar) this.type(node, node.text.slice(0, -1));
        return true;
    }
    if (!isTyped(ch, key)) return false;
    // a space adds or removes an optional field, unless it is part of a text
    if (ch === " " && (!node.present || !scalar)) {
      if (node.optional) node.setPresent(!node.present);
      return true;
    }
    if (node.shape !== "scalar") {
      if (ch === "+") this.add(node);
      return true;
    }
    this.type(node, (this.fresh || !node.present ? "" : node.text) + ch);
    return true;
  }

  private type(node: EditableValue, text: string): void {
    node.text = text;
    this.fresh = false;
  }

  private enter(node: EditableValue, choices: string[]): boolean {
    if (this.isSimple) return false;
    if (!node.present) node.setPresent(true);
    else if (node.shape === "union") this.pickMember(node);
    else if (node.shape === "unset") this.pickType(node);
    else if (choices.length > 2) this.pickText(node, choices);
    else if (choices.length) this.cycle(node, choices, 1);
    else if (node.isLeaf) this.move(1);
    else node.expanded = !node.expanded;
    return true;
  }

  /** the texts to choose from: the names of an enumeration, true and false */
  private scalarChoices(node: EditableValue): string[] {
    const { enumValues, dataType } = node.spec;
    if (enumValues?.size) return [...enumValues.values()];
    return dataType === DataType.Boolean ? ["false", "true"] : [];
  }

  private cycle(node: EditableValue, choices: string[], step: number): void {
    const index = choices.findIndex((c) => c.toLowerCase() === node.text.toLowerCase());
    node.text = choices[index < 0 ? 0 : (index + step + choices.length) % choices.length];
    this.fresh = true;
  }

  /** a new element after this one, or at the end of this array */
  private add(node: EditableValue): void {
    if (!node.present) node.setPresent(true);
    const array = node.canResize ? node : node.parent?.canResize ? node.parent : undefined;
    if (!array) return;
    const element = array.addElement(array === node ? undefined : array.children.indexOf(node));
    this.select(element);
  }

  /** remove an element of an array, or an optional field */
  private remove(node: EditableValue): void {
    if (node.parent?.canResize) {
      const array = node.parent;
      const index = array.children.indexOf(node);
      array.removeElement(node);
      this.select(array.children[Math.min(index, array.children.length - 1)] ?? array);
    } else if (node.optional) {
      node.setPresent(false);
      this.fresh = true;
    }
  }

  // ---- choosing in a list --------------------------------------------------

  private pickMember(node: EditableValue): void {
    this.picker = {
      title: `Member of ${node.name}`,
      choices: [...node.members, "(no member)"].map((name, i, all) => ({ name, pick: () => {
        node.setMember(i === all.length - 1 ? -1 : i);
        this.select(node.children[0] ?? node);
      } })),
      current: Math.max(0, node.members.indexOf(node.member ?? "")),
      filter: "",
    };
  }

  private pickText(node: EditableValue, texts: string[]): void {
    this.picker = {
      title: `Value of ${node.name}`,
      choices: texts.map((name) => ({ name, pick: () => {
        node.text = name;
      } })),
      current: Math.max(0, texts.indexOf(node.text)),
      filter: "",
    };
  }

  private pickType(node: EditableValue): void {
    const { declared } = node;
    const choice = (type: TypeChoice): Choice => ({
      name: type.name,
      pick: async (isArray) => {
        node.setType(await type.load(), isArray);
        this.select(node.isLeaf || !node.children.length ? node : node.children[0]);
      },
    });
    const { now, more } =
      declared.kind === "abstract" ? this.types.choices(declared) : { now: [{ name: declared.name, load: async () => declared }], more: undefined };
    const picker: Picker = {
      title: `Type of ${node.name}`,
      choices: now.map(choice),
      current: Math.max(0, now.findIndex((t) => t.name === node.type.name)),
      filter: "",
      isArray: node.freeRank ? node.isArray : undefined,
      loading: !!more,
    };
    this.picker = picker;
    more?.then(
      (types) => picker.choices.push(...types.map(choice)),
      (err) => (picker.error = (err as Error).message)
    ).finally(() => {
      picker.loading = false;
      if (this.picker === picker) this.redraw();
    });
  }

  private filtered(picker: Picker): Choice[] {
    const wanted = picker.filter.toLowerCase();
    if (!wanted) return picker.choices;
    // the name itself, then the names that start with it, then the others
    const rank = (c: Choice) => {
      const name = c.name.toLowerCase();
      return name === wanted ? 0 : name.startsWith(wanted) ? 1 : 2;
    };
    return picker.choices.filter((c) => c.name.toLowerCase().includes(wanted)).sort((a, b) => rank(a) - rank(b));
  }

  private onPickerKey(ch: string | undefined, key: TreeKey): boolean {
    const picker = this.picker!;
    const found = this.filtered(picker);
    const to = (index: number) => (picker.current = Math.min(found.length - 1, Math.max(0, index)));
    switch (key.full) {
      case "escape":
        this.picker = undefined;
        return true;
      case "down":
        to(picker.current + 1);
        return true;
      case "up":
        to(picker.current - 1);
        return true;
      case "pagedown":
        to(picker.current + 10);
        return true;
      case "pageup":
        to(picker.current - 10);
        return true;
      case "left":
      case "right":
        if (picker.isArray !== undefined) picker.isArray = !picker.isArray;
        return true;
      case "backspace":
        picker.filter = picker.filter.slice(0, -1);
        picker.current = 0;
        return true;
      case "enter": {
        const choice = found[picker.current];
        if (choice) void this.choose(picker, choice);
        return true;
      }
    }
    if (isTyped(ch, key)) {
      picker.filter += ch;
      picker.current = 0;
    }
    return true;
  }

  private async choose(picker: Picker, choice: Choice): Promise<void> {
    try {
      const picked = choice.pick(picker.isArray ?? this.current.isArray);
      if (picked) {
        // a structure: its definition may have to be read from the server
        picker.loading = true;
        await picked;
      }
      if (this.picker === picker) this.picker = undefined;
    } catch (err) {
      picker.loading = false;
      picker.error = (err as Error).message;
    }
    this.redraw();
  }

  // ---- drawing -------------------------------------------------------------

  /** the tree or the list to choose from, in at most `height` lines */
  public lines(width: number, height: number): string[] {
    return this.picker ? this.pickerLines(this.picker, width, height) : this.treeLines(width, height);
  }

  private pickerLines(picker: Picker, width: number, height: number): string[] {
    const found = this.filtered(picker);
    const room = Math.max(3, height - 3);
    const top = Math.max(0, Math.min(picker.current - Math.floor(room / 2), found.length - room));
    const rank = picker.isArray === undefined ? "" : `   {key-fg}‹{/key-fg} ${picker.isArray ? "array" : "scalar"} {key-fg}›{/key-fg}`;
    const out = [` {bold}${esc(picker.title)}{/bold}${rank}   {muted-fg}find{/muted-fg} {underline}${esc(picker.filter)}{/underline}{inverse} {/inverse}`];
    for (const [i, choice] of found.slice(top, top + room).entries()) {
      const name = truncate(choice.name, width - 6);
      out.push(
        top + i === picker.current
          ? ` {accent-fg}▶{/accent-fg} {selection-bg}{selectionText-fg} ${esc(name)} {/selectionText-fg}{/selection-bg}`
          : `    ${esc(name)}`
      );
    }
    if (picker.error) out.push(` {error-fg}✖ ${esc(truncate(picker.error, width - 4))}{/error-fg}`);
    else if (picker.loading) out.push(" {warn-fg}reading the types of the server…{/warn-fg}");
    else if (!found.length) out.push(" {muted-fg}nothing matches{/muted-fg}");
    else if (found.length > room) out.push(` {muted-fg}${picker.current + 1} of ${found.length}{/muted-fg}`);
    return out;
  }

  private treeLines(width: number, height: number): string[] {
    const rows = this.rows();
    const index = Math.max(0, rows.findIndex((r) => r.node === this.current));
    const room = Math.max(1, height - 2);
    this.top = Math.max(0, Math.min(this.top, rows.length - room, index));
    if (index >= this.top + room) this.top = index - room + 1;

    const nameOf = (r: (typeof rows)[number]) => `${"  ".repeat(r.depth)}${this.glyph(r.node)}${r.node.optional ? (r.node.present ? "☑ " : "☐ ") : ""}${printable(r.node.name)}`;
    const third = Math.floor((width - 6) / 3);
    const nameW = Math.min(third, Math.max(12, ...rows.map((r) => [...nameOf(r)].length)));
    const typeW = Math.min(third, Math.max(8, ...rows.map((r) => [...this.typeOf(r.node)].length)));
    const valueW = Math.max(10, width - nameW - typeW - 8);

    const more = (n: number, arrow: string) => (n > 0 ? `  ${arrow} ${n} more` : "");
    const out = [
      `{muted-fg}   ${"Name".padEnd(nameW)}  ${"Type".padEnd(typeW)}  Value${more(this.top, "↑")}${more(rows.length - this.top - room, "↓")}{/muted-fg}`,
    ];
    for (const row of rows.slice(this.top, this.top + room)) {
      const isCurrent = row.node === this.current;
      const name = esc(pad(nameOf(row), nameW));
      const type = esc(pad(this.typeOf(row.node), typeW));
      out.push(
        ` ${isCurrent ? "{accent-fg}▶{/accent-fg}" : " "} ${isCurrent ? `{bold}${name}{/bold}` : row.node.present ? name : `{muted-fg}${name}{/muted-fg}`}` +
          `  {muted-fg}${type}{/muted-fg}  ${this.valueOf(row.node, isCurrent, valueW)}`
      );
    }
    out.push(` ${this.hint(width - 2)}`);
    return out;
  }

  private glyph(node: EditableValue): string {
    return node.isLeaf ? "  " : node.expanded ? "▾ " : "▸ ";
  }

  private typeOf(node: EditableValue): string {
    return printable(node.typeLabel) + (node.canChooseType && node.present ? " ▾" : "");
  }

  private valueOf(node: EditableValue, isCurrent: boolean, width: number): string {
    if (!node.present) return `{muted-fg}${node.summary}{/muted-fg}`;
    const error = node.error;
    const problem = error ? `  {error-fg}✖{/error-fg}` : "";
    if (node.shape !== "scalar") {
      const summary = esc(truncate(node.summary, width - 4)) + (node.shape === "union" ? " ▾" : "");
      // the member of a union is named already
      const inner = node.shape === "union" && !node.isLeaf ? node.children[0] : node;
      const inside = node.expanded || node.isLeaf || width < 40 ? "" : `  {muted-fg}${esc(truncate(inner.preview(width), width - node.summary.length - 6))}{/muted-fg}`;
      return (node.shape === "union" ? `{bold}${summary}{/bold}` : `{muted-fg}${summary}{/muted-fg}`) + inside + problem;
    }
    const text = printable(node.text);
    if (!isCurrent) return esc(truncate(text, width - 3)) + problem;
    if (this.scalarChoices(node).length && !error) return `{key-fg}‹{/key-fg} {bold}${esc(truncate(text, width - 6))}{/bold} {key-fg}›{/key-fg}`;
    // the end of a long text is where the typing happens
    const chars = [...text];
    const shown = esc(chars.length > width - 4 ? "…" + chars.slice(chars.length - width + 5).join("") : text);
    return (
      (this.fresh && text ? `{selection-bg}{selectionText-fg}${shown}{/selectionText-fg}{/selection-bg}` : `{underline}${shown}{/underline}`) +
      "{inverse} {/inverse}" +
      problem
    );
  }

  private hint(width: number): string {
    const node = this.current;
    if (node.error) return `{error-fg}✖ ${esc(truncate(node.error, width - 2))}{/error-fg}`;
    let hint: string;
    if (!node.present) hint = "optional field, absent from the value";
    else if (node.shape === "scalar") hint = describeExpectedInput(node.spec);
    else if (node.shape === "union") hint = `${node.member ? "" : "no member, or "}one of ${node.members.join(", ")}`;
    else if (node.shape === "array") hint = node.canResize ? "array: elements can be added and removed" : "matrix: its dimensions do not change here";
    else if (node.shape === "opaque") hint = "sent back as it was read";
    else hint = node.shape === "unset" ? "an abstract type: choose a concrete one" : "";
    return `{muted-fg}${esc(truncate(hint, width))}{/muted-fg}`;
  }

  /** the keys that do something here */
  public keys(): string {
    const key = (k: string, what: string) => `{key-fg}${k}{/key-fg} ${what}`;
    if (this.picker) {
      return [key("↑↓", "choose"), ...(this.picker.isArray === undefined ? [] : [key("←→", "scalar / array")]), key("Enter", "select"), key("Esc", "back")].join("  ");
    }
    if (this.isSimple) return this.scalarChoices(this.root).length ? key("←→", "choose") : key("Ctrl-U", "clear");
    const node = this.current;
    const keys = [key("↑↓", "move")];
    if (!node.present) keys.push(key("Space", "add the field"));
    else {
      if (node.shape === "union") keys.push(key("Enter", "member"));
      else if (node.shape === "unset") keys.push(key("Enter", "type"));
      else if (this.isChoice(node)) keys.push(key("←→", "choose"));
      if (!node.isLeaf) keys.push(key("←→", "close / open"));
      if (node.canChooseType && node.shape !== "unset") keys.push(key("Ctrl-T", "type"));
      if (node.canResize || node.parent?.canResize) keys.push(key("Ctrl-N", "new element"));
      if (node.parent?.canResize) keys.push(key("Ctrl-D", "remove"));
      else if (node.optional) keys.push(key("Ctrl-D", "remove the field"));
    }
    return keys.join("  ");
  }

  private isChoice(node: EditableValue): boolean {
    return node.shape === "scalar" && this.scalarChoices(node).length > 0;
  }
}

function pad(text: string, width: number): string {
  const cut = truncate(text, width);
  return cut + " ".repeat(Math.max(0, width - [...cut].length));
}
