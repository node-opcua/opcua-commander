/**
 * An OPC UA value that can be edited piece by piece: a tree of scalars,
 * structures, unions, optional fields and arrays, turned back into a Variant.
 *
 * What is not touched is sent back exactly as it was read: it is never
 * converted to text and parsed again.
 */
import { DataType, Variant, VariantArrayType } from "node-opcua-client";
import { builtInType, StructureType, TypeInfo, typeOfStructure } from "./data_types.js";
import { defaultScalarText, parseScalar, scalarText, ValueSpec } from "./value_parser.js";
import { printable, summarizeBytes, truncate } from "./value_format.js";

export type Shape = "scalar" | "structure" | "union" | "array" | "unset" | "opaque";

interface Options {
  name: string;
  type: TypeInfo;
  isArray?: boolean;
  /** it can be a scalar or an array */
  freeRank?: boolean;
  optional?: boolean;
  parent?: EditableValue;
  /** the value is held in a Variant: the whole value, or a field of an abstract type */
  inVariant?: boolean;
}

const isVariantType = (type: TypeInfo) => type.kind === "abstract" && !type.structure;

/** the built-in type a value of this type is encoded with */
function encodedAs(type: TypeInfo): DataType {
  if (type.kind === "scalar" || type.kind === "opaque") return type.dataType;
  return isVariantType(type) ? DataType.Variant : DataType.ExtensionObject;
}

export class EditableValue {
  public name: string;
  public readonly declared: TypeInfo;
  /** the declared type, or the one chosen when it is abstract */
  public type: TypeInfo;
  public isArray: boolean;
  public readonly freeRank: boolean;
  public readonly optional: boolean;
  public readonly parent?: EditableValue;
  /** false for an optional field that is not in the value */
  public present = true;
  public expanded = false;
  public dimensions?: number[];

  private readonly inVariant: boolean;
  private original: any;
  private hasOriginal = false;
  private originalVariant?: Variant;
  private touched = false;
  private typed?: string;
  private memberIndex = -1;
  private built?: EditableValue[];

  private constructor(options: Options) {
    this.name = options.name;
    this.declared = this.type = options.type;
    this.isArray = !!options.isArray;
    this.freeRank = !!options.freeRank;
    this.optional = !!options.optional;
    this.parent = options.parent;
    this.inVariant = !!options.inVariant;
  }

  /** The value of a Variable or of a method argument; without a variant, a new one. */
  public static root(name: string, type: TypeInfo, valueRank: number, variant?: Variant | null, arrayDimensions?: ArrayLike<number> | null): EditableValue {
    const root = new EditableValue({ name, type, isArray: valueRank >= 0, freeRank: valueRank === -2 || valueRank === -3, inVariant: true });
    if (variant && variant.dataType !== DataType.Null) {
      root.takeVariant(variant);
    } else if (valueRank > 1) {
      const dimensions = Array.from(arrayDimensions ?? []);
      root.dimensions = dimensions.length === valueRank ? dimensions : new Array(valueRank).fill(0);
    }
    root.expanded = true;
    return root;
  }

  private child(options: Options): EditableValue {
    return new EditableValue({ ...options, parent: this });
  }

  private takeVariant(variant: Variant): void {
    this.originalVariant = variant;
    if (variant.dataType === DataType.Null) return;
    this.isArray = variant.arrayType !== VariantArrayType.Scalar;
    this.dimensions = variant.arrayType === VariantArrayType.Matrix ? Array.from(variant.dimensions ?? []) : undefined;
    if (encodedAs(this.declared) !== variant.dataType || this.declared.kind === "abstract") {
      const items: any[] = variant.dataType !== DataType.ExtensionObject ? [] : this.isArray ? Array.from(variant.value ?? []) : [variant.value];
      const same = items.length > 0 && items.every((v) => v && v.constructor === items[0]?.constructor);
      this.type = same ? typeOfStructure(items[0]) : builtInType(variant.dataType);
    }
    this.take(variant.value);
  }

  private take(value: any): void {
    this.original = value;
    this.hasOriginal = true;
    if (this.isArray) return;
    if (this.type.kind === "abstract" && this.type.structure && value) this.type = typeOfStructure(value);
    if (this.type.kind === "union") {
      this.memberIndex = this.type.fields.findIndex((f) => value?.[f.key] !== undefined);
    }
  }

  /** a child, from the value it has now; undefined: a new one */
  private childFrom(options: Options, value: any): EditableValue {
    const inVariant = isVariantType(options.type) && !options.isArray;
    const node = this.child({ ...options, inVariant, freeRank: inVariant });
    if (value === undefined) return node;
    if (inVariant) node.takeVariant(value instanceof Variant ? value : new Variant(value ?? { dataType: DataType.Null }));
    else node.take(value);
    return node;
  }

  public get shape(): Shape {
    if (this.isArray) return "array";
    return this.type.kind === "abstract" ? "unset" : this.type.kind;
  }

  /** another type can be chosen */
  public get canChooseType(): boolean {
    return this.declared.kind === "abstract" || this.freeRank;
  }

  public get children(): EditableValue[] {
    return (this.built ??= this.buildChildren());
  }

  private buildChildren(): EditableValue[] {
    if (this.isArray) {
      const size = this.dimensions ? this.dimensions.reduce((a, b) => a * b, 1) : 0;
      const items: any[] = this.hasOriginal ? Array.from(this.original ?? []) : new Array(size).fill(undefined);
      return items.map((item, i) => this.childFrom({ name: this.elementName(i), type: this.type }, item));
    }
    if (this.type.kind === "structure") {
      return this.type.fields.map((field) => {
        const value = this.original?.[field.key];
        const absent = value === undefined || value === null;
        // a field read as null stays null until it is changed
        const node = this.childFrom(
          { name: field.name, type: field.type(), isArray: field.isArray, optional: field.optional },
          !absent ? value : this.original && !field.optional ? null : undefined
        );
        node.present = !field.optional || !absent;
        return node;
      });
    }
    if (this.type.kind === "union" && this.memberIndex >= 0) {
      const field = this.type.fields[this.memberIndex];
      return [this.childFrom({ name: field.name, type: field.type(), isArray: field.isArray }, this.original?.[field.key])];
    }
    return [];
  }

  private elementName(index: number): string {
    if (!this.dimensions) return `[${index}]`;
    const at: number[] = [];
    for (const size of [...this.dimensions].reverse()) {
      at.unshift(size ? index % size : 0);
      index = size ? Math.floor(index / size) : 0;
    }
    return `[${at.join(",")}]`;
  }

  private touch(): void {
    for (let node: EditableValue | undefined = this; node; node = node.parent) node.touched = true;
  }

  // ---- changes -------------------------------------------------------------

  public get spec(): ValueSpec {
    const type = this.type;
    return type.kind === "scalar" ? { dataType: type.dataType, enumValues: type.enumValues, valueRank: -1 } : { dataType: encodedAs(type), valueRank: -1 };
  }

  public get text(): string {
    if (this.typed !== undefined) return this.typed;
    return this.hasOriginal ? scalarText(this.original, this.spec) : defaultScalarText(this.spec);
  }

  public set text(text: string) {
    this.typed = text;
    this.present = true;
    this.touch();
  }

  public setPresent(present: boolean): void {
    if (!this.optional || this.present === present) return;
    this.present = present;
    this.expanded = present && this.shape !== "scalar";
    this.touch();
  }

  public get members(): string[] {
    return this.type.kind === "union" ? this.type.fields.map((f) => f.name) : [];
  }

  public get member(): string | undefined {
    return this.members[this.memberIndex];
  }

  /** -1: no member */
  public setMember(index: number): void {
    if (index === this.memberIndex) return;
    this.memberIndex = index;
    // the value read holds the other member: the new one starts empty, and going back finds the first again
    this.built = undefined;
    this.expanded = true;
    this.touch();
    for (const child of this.children) child.expanded = child.shape !== "scalar";
  }

  public setType(type: TypeInfo, isArray: boolean): void {
    this.type = type;
    this.isArray = isArray;
    if (!isArray) this.dimensions = undefined;
    this.original = undefined;
    this.hasOriginal = false;
    this.originalVariant = undefined;
    this.typed = undefined;
    this.memberIndex = -1;
    this.built = undefined;
    this.present = true;
    this.expanded = this.shape !== "scalar";
    this.touch();
  }

  /** the size of a matrix does not change here */
  public get canResize(): boolean {
    return this.isArray && !this.dimensions;
  }

  public addElement(after = this.children.length - 1): EditableValue {
    const element = this.childFrom({ name: "", type: this.type }, undefined);
    element.expanded = element.shape !== "scalar";
    this.children.splice(after + 1, 0, element);
    this.renumber();
    return element;
  }

  public removeElement(element: EditableValue): void {
    this.children.splice(this.children.indexOf(element), 1);
    this.renumber();
  }

  private renumber(): void {
    this.children.forEach((child, i) => (child.name = this.elementName(i)));
    this.present = true;
    this.expanded = true;
    this.touch();
  }

  // ---- the value -----------------------------------------------------------

  /** what is wrong with this value itself, not with what it contains */
  public get error(): string | undefined {
    if (!this.present) return undefined;
    switch (this.shape) {
      case "scalar": {
        if (this.typed === undefined && this.hasOriginal) return undefined;
        const result = parseScalar(this.text, this.spec);
        return result.ok ? undefined : result.error;
      }
      case "unset":
        // a Variant may be empty; a structure must be one
        return isVariantType(this.declared) || (this.hasOriginal && !this.touched) ? undefined : "choose a type";
      case "opaque":
        return this.hasOriginal || this.optional ? undefined : `${this.type.name} cannot be edited here`;
      default:
        return undefined;
    }
  }

  /** the first value that must be corrected before this one can be sent */
  public firstError(): EditableValue | undefined {
    if (!this.present) return undefined;
    if (this.error) return this;
    // the elements of an array of simple values are right as they were read
    if (this.isArray && !this.touched && this.hasOriginal && this.type.kind === "scalar") return undefined;
    for (const child of this.children) {
      const found = child.firstError();
      if (found) return found;
    }
    return undefined;
  }

  /** where it is: "ScanData.String", "Sighting[1].Antenna" */
  public get path(): string {
    const parts: string[] = [];
    for (let node: EditableValue = this; node.parent; node = node.parent) parts.unshift(node.name);
    return parts.join(".").replace(/\.\[/g, "[") || this.name;
  }

  private build(): any {
    if (this.inVariant && this.parent) return this.toVariant();
    return this.content();
  }

  private content(): any {
    if (!this.touched && this.hasOriginal) return this.original;
    switch (this.shape) {
      case "scalar": {
        if (this.typed === undefined && this.hasOriginal) return this.original;
        const result = parseScalar(this.text, this.spec);
        if (!result.ok) throw new Error(`${this.path}: ${result.error}`);
        // a text in another language stays in that language
        const locale = this.spec.dataType === DataType.LocalizedText ? this.original?.locale : undefined;
        return locale ? { ...(result.value as object), locale } : result.value;
      }
      case "array":
        return this.children.map((child) => child.build());
      case "structure":
      case "union": {
        const type = this.type as StructureType;
        // a union with no member has no child: its switch field is 0
        const fields = type.kind === "union" ? [type.fields[this.memberIndex]] : type.fields;
        const values: Record<string, unknown> = {};
        this.children.forEach((child, i) => {
          if (child.present) values[fields[i].key] = child.build();
        });
        return type.create(values);
      }
      default:
        return this.original ?? null;
    }
  }

  /** the value to send; firstError() must be undefined */
  public toVariant(): Variant {
    if (!this.touched && this.originalVariant) return this.originalVariant;
    if (this.shape === "unset") return new Variant({ dataType: DataType.Null });
    return new Variant({
      dataType: encodedAs(this.type),
      arrayType: !this.isArray ? VariantArrayType.Scalar : this.dimensions ? VariantArrayType.Matrix : VariantArrayType.Array,
      dimensions: this.dimensions,
      value: this.content(),
    });
  }

  // ---- what is shown -------------------------------------------------------

  /** this value and what is visible below it, with their depth */
  public rows(depth = 0): { node: EditableValue; depth: number }[] {
    const rows = [{ node: this as EditableValue, depth }];
    if (this.present && this.expanded) for (const child of this.children) rows.push(...child.rows(depth + 1));
    return rows;
  }

  public get isLeaf(): boolean {
    return !this.present || this.shape === "scalar" || this.shape === "unset" || this.shape === "opaque" || (this.shape === "union" && this.memberIndex < 0);
  }

  public expandAll(): void {
    this.expanded = !this.isLeaf;
    if (this.expanded) for (const child of this.children) child.expandAll();
  }

  public get typeLabel(): string {
    return this.type.name + (this.isArray ? (this.dimensions ? `[${this.dimensions.join("×")}]` : "[]") : "");
  }

  /** "4 fields, 1 absent", "2 elements", the text of a scalar */
  public get summary(): string {
    const count = (n: number, what: string) => `${n} ${what}${n === 1 ? "" : "s"}`;
    if (!this.present) return "(absent)";
    switch (this.shape) {
      case "scalar":
        return printable(this.text);
      case "array":
        return count(this.children.length, "element");
      case "structure": {
        const absent = this.children.filter((c) => !c.present).length;
        return count(this.children.length, "field") + (absent ? `, ${absent} absent` : "");
      }
      case "union":
        return this.member ?? "(no member)";
      case "unset":
        return "(no type)";
      case "opaque":
        return this.original === null || this.original === undefined ? "null" : "(cannot be edited here)";
    }
  }

  /** the whole value in one line: { Duration: 5, Cycles: 2 } */
  public preview(width = 60): string {
    const one = (node: EditableValue, room: number): string => {
      if (!node.present) return "";
      const some = (separator: (child: EditableValue) => string) => {
        const parts: string[] = [];
        let used = 0;
        for (const child of node.children) {
          if (!child.present) continue;
          const part = separator(child) + one(child, room - used);
          parts.push(part);
          used += part.length + 2;
          if (used > room) break;
        }
        return parts.join(", ");
      };
      switch (node.shape) {
        case "scalar":
          return Buffer.isBuffer(node.original) && node.typed === undefined ? summarizeBytes(node.original, 30) : printable(node.text);
        case "array":
          return `[${some(() => "")}]`;
        case "structure":
          return `{ ${some((c) => c.name + ": ")} }`;
        case "union":
          return node.member ? `${node.member} ${one(node.children[0], room)}` : node.summary;
        default:
          return node.summary;
      }
    };
    return truncate(one(this, width), width);
  }
}
