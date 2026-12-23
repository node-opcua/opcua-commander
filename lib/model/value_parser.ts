/**
 * Turn what a user types into an OPC UA Variant, strictly: a value that does not
 * fit the data type is an error with a message that says what was expected, not
 * a NaN or a silently truncated number.
 *
 * Used by the method call and write dialogs, and by the structure editor for each field.
 */
import { DataType, NodeId, resolveNodeId, StatusCode, StatusCodes, Variant, VariantArrayType } from "node-opcua-client";
import { int64ToString } from "./value_format.js";

export type ParseResult = { ok: true; variant: Variant } | { ok: false; error: string };

export interface ValueSpec {
  /** the built-in type the value is encoded with (findBasicDataType of the argument's DataType) */
  dataType: DataType;
  /** OPC UA ValueRank: -1 scalar, 1 one-dimensional array, 0 one or more dimensions, -2 any, -3 scalar or 1-D */
  valueRank: number;
  /** for an enumeration: its values and names, so that a name can be typed instead of a number */
  enumValues?: Map<number, string>;
}

const INTEGER_RANGES: Partial<Record<DataType, [number, number]>> = {
  [DataType.SByte]: [-128, 127],
  [DataType.Byte]: [0, 255],
  [DataType.Int16]: [-32768, 32767],
  [DataType.UInt16]: [0, 65535],
  [DataType.Int32]: [-2147483648, 2147483647],
  [DataType.UInt32]: [0, 4294967295],
  [DataType.Int64]: [Number.MIN_SAFE_INTEGER, Number.MAX_SAFE_INTEGER],
  [DataType.UInt64]: [0, Number.MAX_SAFE_INTEGER],
};

/** true when the ValueRank asks for an array */
export function isArrayRank(valueRank: number): boolean {
  return valueRank >= 0;
}

/** A short human description of what to type, e.g. "Int32 (-2147483648 … 2147483647)". */
export function describeExpectedInput(spec: ValueSpec): string {
  const name = DataType[spec.dataType] ?? `DataType ${spec.dataType}`;
  let what: string;
  const range = INTEGER_RANGES[spec.dataType];
  if (spec.dataType === DataType.Variant || spec.dataType === DataType.Null) {
    what = "any value: a number, true / false or text";
  } else if (spec.enumValues && spec.enumValues.size) {
    what = [...spec.enumValues.entries()].map(([v, n]) => `${n}=${v}`).join(", ");
  } else if (range) {
    what = `${name} ${range[0]} … ${range[1]}`;
  } else {
    switch (spec.dataType) {
      case DataType.Boolean:
        what = "true / false";
        break;
      case DataType.Float:
      case DataType.Double:
        what = `${name}, e.g. 3.14`;
        break;
      case DataType.DateTime:
        what = "ISO date (2026-12-21T10:00:00Z) or now";
        break;
      case DataType.NodeId:
      case DataType.ExpandedNodeId:
        what = "NodeId, e.g. ns=1;s=MyNode";
        break;
      case DataType.ByteString:
        what = "hex bytes, e.g. 0x01ff";
        break;
      case DataType.Guid:
        what = "GUID, e.g. 72962B91-FA75-4AE6-8D28-B404DC7DAF63";
        break;
      case DataType.QualifiedName:
        what = "name or ns:name";
        break;
      case DataType.StatusCode:
        what = "StatusCode, e.g. Good or BadTimeout";
        break;
      default:
        what = name;
    }
  }
  return isArrayRank(spec.valueRank) ? `array of ${what}: [a, b, …]` : what;
}

/** Parse one scalar; the value is what a Variant or a structure field of that type holds. */
export function parseScalar(text: string, spec: ValueSpec): { ok: true; value: unknown } | { ok: false; error: string } {
  const t = text.trim();
  const name = DataType[spec.dataType] ?? `DataType ${spec.dataType}`;

  // an enumeration: a name or its number
  if (spec.enumValues && spec.enumValues.size) {
    if (/^[+-]?\d+$/.test(t)) {
      const n = Number(t);
      if (!spec.enumValues.has(n)) {
        return { ok: false, error: `${n} is not a value of this enumeration (${describeExpectedInput({ ...spec, valueRank: -1 })})` };
      }
      return { ok: true, value: n };
    }
    const wanted = t.toLowerCase();
    for (const [value, enumName] of spec.enumValues) {
      if (enumName.toLowerCase() === wanted) {
        return { ok: true, value };
      }
    }
    return { ok: false, error: `"${t}" is not one of ${[...spec.enumValues.values()].join(", ")}` };
  }

  const range = INTEGER_RANGES[spec.dataType];
  if (range) {
    if (!/^[+-]?(\d+|0x[0-9a-f]+)$/i.test(t)) {
      return { ok: false, error: `"${t}" is not an integer (${name})` };
    }
    const negative = t.startsWith("-");
    const digits = t.replace(/^[+-]/, "").toLowerCase();
    const n = (negative ? -1 : 1) * (digits.startsWith("0x") ? parseInt(digits, 16) : Number(digits));
    if (!Number.isSafeInteger(n) || n < range[0] || n > range[1]) {
      return { ok: false, error: `${t} is out of range for ${name} (${range[0]} … ${range[1]})` };
    }
    return { ok: true, value: n };
  }

  switch (spec.dataType) {
    case DataType.Boolean: {
      const b = t.toLowerCase();
      if (["true", "1", "yes", "on"].includes(b)) return { ok: true, value: true };
      if (["false", "0", "no", "off"].includes(b)) return { ok: true, value: false };
      return { ok: false, error: `"${t}" is not a Boolean (true / false)` };
    }
    case DataType.Float:
    case DataType.Double: {
      if (t === "" || !/^[+-]?(\d+\.?\d*(e[+-]?\d+)?|\.\d+(e[+-]?\d+)?|nan|infinity)$/i.test(t)) {
        return { ok: false, error: `"${t}" is not a number (${name})` };
      }
      const n = /^[+-]?infinity$/i.test(t) ? (t.startsWith("-") ? -Infinity : Infinity) : /^nan$/i.test(t) ? NaN : Number(t);
      if (spec.dataType === DataType.Float && Number.isFinite(n) && Math.abs(n) > 3.4028234663852886e38) {
        return { ok: false, error: `${t} is too large for a Float` };
      }
      return { ok: true, value: n };
    }
    case DataType.String:
    case DataType.XmlElement:
      return { ok: true, value: text };
    case DataType.StatusCode: {
      const wanted = t.toLowerCase();
      const known = Object.values(StatusCodes as unknown as Record<string, unknown>).find(
        (c): c is StatusCode => c instanceof StatusCode && (c.name.toLowerCase() === wanted || (/^0x[0-9a-f]+$/.test(wanted) && c.value === Number(wanted)))
      );
      return known ? { ok: true, value: known } : { ok: false, error: `"${t}" is not a StatusCode (e.g. Good, BadTimeout)` };
    }
    case DataType.LocalizedText:
      return { ok: true, value: { text } };
    case DataType.QualifiedName: {
      const m = /^(\d+):(.*)$/.exec(t);
      return { ok: true, value: m ? { namespaceIndex: Number(m[1]), name: m[2] } : { namespaceIndex: 0, name: t } };
    }
    case DataType.NodeId:
    case DataType.ExpandedNodeId: {
      try {
        const nodeId: NodeId = resolveNodeId(t);
        return { ok: true, value: nodeId };
      } catch {
        return { ok: false, error: `"${t}" is not a NodeId (e.g. ns=1;s=MyNode, i=85)` };
      }
    }
    case DataType.DateTime: {
      if (t.toLowerCase() === "now") return { ok: true, value: new Date() };
      const ms = Date.parse(t);
      if (Number.isNaN(ms)) {
        return { ok: false, error: `"${t}" is not a date (ISO 8601, e.g. 2026-12-21T10:00:00Z, or now)` };
      }
      return { ok: true, value: new Date(ms) };
    }
    case DataType.ByteString: {
      const hex = t.replace(/^0x/i, "").replace(/[\s:]/g, "");
      if (hex.length % 2 !== 0 || !/^[0-9a-f]*$/i.test(hex)) {
        return { ok: false, error: `"${t}" is not hex bytes (e.g. 0x01ff)` };
      }
      return { ok: true, value: Buffer.from(hex, "hex") };
    }
    case DataType.Guid: {
      const g = t.replace(/^\{|\}$/g, "");
      if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(g)) {
        return { ok: false, error: `"${t}" is not a GUID` };
      }
      return { ok: true, value: g.toUpperCase() };
    }
    default:
      return { ok: false, error: `this dialog cannot build ${name} values yet` };
  }
}

/** A scalar as the text that parseScalar reads back. */
export function scalarText(value: any, spec: ValueSpec): string {
  if (value === null || value === undefined) return "";
  if (spec.enumValues?.size) return spec.enumValues.get(Number(value)) ?? String(value);
  switch (spec.dataType) {
    case DataType.Int64:
      return int64ToString(value, true);
    case DataType.UInt64:
      return int64ToString(value, false);
    case DataType.DateTime:
      return value instanceof Date && !Number.isNaN(value.getTime()) ? value.toISOString() : "";
    case DataType.ByteString:
      return Buffer.isBuffer(value) && value.length ? "0x" + value.toString("hex") : "";
    case DataType.LocalizedText:
      return value.text ?? "";
    case DataType.QualifiedName:
      return value.namespaceIndex ? `${value.namespaceIndex}:${value.name ?? ""}` : value.name ?? "";
    case DataType.StatusCode:
      return value.name ?? String(value);
    default:
      return String(value);
  }
}

/** The text a new scalar starts from. */
export function defaultScalarText(spec: ValueSpec): string {
  if (spec.enumValues?.size) return [...spec.enumValues.values()][0];
  if (INTEGER_RANGES[spec.dataType]) return "0";
  switch (spec.dataType) {
    case DataType.Boolean:
      return "false";
    case DataType.Float:
    case DataType.Double:
      return "0";
    case DataType.DateTime:
      return "now";
    case DataType.StatusCode:
      return "Good";
    case DataType.NodeId:
    case DataType.ExpandedNodeId:
      return "i=0";
    case DataType.Guid:
      return "00000000-0000-0000-0000-000000000000";
    default:
      return "";
  }
}

/** Split "[1, 2, 3]" / "1, 2, 3" / a JSON array of strings into its elements. */
function splitArray(text: string): string[] | { error: string } {
  const t = text.trim();
  if (t === "" || t === "[]") {
    return [];
  }
  if (t.startsWith("[")) {
    if (!t.endsWith("]")) {
      return { error: "an array must end with ]" };
    }
    try {
      const parsed = JSON.parse(t);
      if (Array.isArray(parsed)) {
        return parsed.map((v) => (typeof v === "string" ? v : JSON.stringify(v)));
      }
    } catch {
      // not JSON: a list of plain words, e.g. [Running, Stopped]
    }
    return t
      .slice(1, -1)
      .split(",")
      .map((s) => s.trim());
  }
  return t.split(",").map((s) => s.trim());
}

/** an argument of any type (BaseDataType): true/false → Boolean, a number → Double, otherwise String */
function guessSpec(text: string, spec: ValueSpec): ValueSpec {
  const first = splitArray(text);
  const sample = (Array.isArray(first) && isArrayRank(spec.valueRank) ? first[0] ?? "" : text).trim();
  const dataType = /^(true|false)$/i.test(sample)
    ? DataType.Boolean
    : sample !== "" && !Number.isNaN(Number(sample))
      ? DataType.Double
      : DataType.String;
  return { ...spec, dataType };
}

/** Parse one argument value typed by the user. */
export function parseValue(text: string, spec: ValueSpec): ParseResult {
  if (spec.dataType === DataType.Variant || spec.dataType === DataType.Null) {
    spec = guessSpec(text, spec);
  }
  if (isArrayRank(spec.valueRank)) {
    const items = splitArray(text);
    if (!Array.isArray(items)) {
      return { ok: false, error: items.error };
    }
    const values: unknown[] = [];
    for (let i = 0; i < items.length; i++) {
      const r = parseScalar(items[i], spec);
      if (!r.ok) {
        return { ok: false, error: `element ${i + 1}: ${r.error}` };
      }
      values.push(r.value);
    }
    return { ok: true, variant: new Variant({ dataType: spec.dataType, arrayType: VariantArrayType.Array, value: values }) };
  }
  const r = parseScalar(text, spec);
  if (!r.ok) {
    return r;
  }
  return { ok: true, variant: new Variant({ dataType: spec.dataType, arrayType: VariantArrayType.Scalar, value: r.value }) };
}

/** A Variant as text, for the results of a call. */
export function formatVariant(variant: Variant | undefined | null, enumValues?: Map<number, string>): string {
  if (!variant || variant.dataType === DataType.Null) {
    return "(null)";
  }
  const one = (v: unknown): string => {
    if (v === null || v === undefined) return "null";
    if (enumValues && typeof v === "number" && enumValues.has(v)) return `${enumValues.get(v)} (${v})`;
    if (v instanceof Date) return v.toISOString();
    if (Buffer.isBuffer(v)) return "0x" + v.toString("hex");
    if (typeof v === "object" && v !== null && "text" in v) return String((v as { text: unknown }).text ?? "");
    if (typeof v === "object" && v !== null && typeof (v as { toString(): string }).toString === "function") {
      const s = (v as { toString(): string }).toString();
      if (s !== "[object Object]") return s;
      return JSON.stringify(v);
    }
    return String(v);
  };
  if (variant.arrayType === VariantArrayType.Scalar) {
    return one(variant.value);
  }
  const arr = Array.from(variant.value as ArrayLike<unknown>);
  return `[${arr.map(one).join(", ")}]`;
}
