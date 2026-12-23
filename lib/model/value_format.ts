/**
 * Turn OPC UA values into text that is safe and readable in a terminal:
 * a one-line summary for the Monitored Items list and the log, and the full
 * views of the value inspector (hex + ASCII dump, text, Base64).
 *
 * Binary values (ByteString) are never written raw: their bytes would be read
 * as control characters and garble the screen.
 */
import { DataType, Variant, VariantArrayType } from "node-opcua-client";

/** truncate to `width` characters, ending with … */
export function truncate(text: string, width: number): string {
  const chars = [...text];
  return chars.length <= width ? text : chars.slice(0, Math.max(0, width - 1)).join("") + "…";
}

/** replace control characters (and the replacement character) by ·, so the text cannot drive the terminal */
export function printable(text: string): string {
  // eslint-disable-next-line no-control-regex
  return text.replace(/[\u0000-\u001f\u007f-\u009f\ufffd]/g, "·");
}

/** node-opcua's toString() colours its output: drop the colours, keep the text */
export function stripAnsi(text: string): string {
  // eslint-disable-next-line no-control-regex
  return text.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, "");
}

/** multi-line text as safe lines (ANSI colour codes removed) */
export function textLines(text: string): string[] {
  return stripAnsi(text).split(/\r\n|\r|\n/).map(printable);
}

/** 1234 → "1.2 kB" */
export function formatSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} kB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

const MAGIC: { name: string; test: (b: Buffer) => boolean }[] = [
  { name: "PNG image", test: (b) => b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) },
  { name: "JPEG image", test: (b) => b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff },
  { name: "GIF image", test: (b) => b.subarray(0, 4).toString("latin1") === "GIF8" },
  { name: "BMP image", test: (b) => b.length > 14 && b.subarray(0, 2).toString("latin1") === "BM" && b.readUInt32LE(2) === b.length },
  { name: "PDF document", test: (b) => b.subarray(0, 5).toString("latin1") === "%PDF-" },
  { name: "ZIP archive", test: (b) => b[0] === 0x50 && b[1] === 0x4b && b[2] === 0x03 && b[3] === 0x04 },
  { name: "gzip data", test: (b) => b[0] === 0x1f && b[1] === 0x8b },
  { name: "DER certificate", test: (b) => b[0] === 0x30 && b[1] === 0x82 && b.length > 4 && b.readUInt16BE(2) + 4 === b.length },
];

/** true when the bytes read as UTF-8 text without control characters (tabs and line breaks allowed) */
export function isText(bytes: Buffer): boolean {
  if (bytes.length === 0) return false;
  const text = bytes.toString("utf8");
  if (text.includes("\ufffd")) return false;
  // eslint-disable-next-line no-control-regex
  return !/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(text);
}

/** what the bytes look like: "JPEG image", "UTF-8 text", … or undefined */
export function detectContent(bytes: Buffer): string | undefined {
  for (const magic of MAGIC) {
    if (magic.test(bytes)) return magic.name;
  }
  if (isText(bytes)) {
    const text = bytes.toString("utf8").trimStart();
    if (text.startsWith("<?xml") || text.startsWith("<")) return "XML text";
    if (text.startsWith("{") || text.startsWith("[")) {
      try {
        JSON.parse(text);
        return "JSON text";
      } catch {
        /* not JSON */
      }
    }
    return "UTF-8 text";
  }
  return undefined;
}

/** a ByteString in one line: "JPEG image · 33.5 kB · ffd8ffe000104a46…" */
export function summarizeBytes(bytes: Buffer, width = 40): string {
  if (bytes.length === 0) return "(empty ByteString)";
  const kind = detectContent(bytes);
  if (kind && kind.endsWith("text")) {
    return truncate(`${formatSize(bytes.length)} · "${printable(bytes.toString("utf8"))}"`, width);
  }
  const head = (kind ? kind + " · " : "") + formatSize(bytes.length) + " · ";
  const room = Math.max(8, width - head.length);
  const hex = bytes.subarray(0, Math.ceil(room / 2)).toString("hex");
  return truncate(head + hex, width);
}

/**
 * The classic hex dump: offset, 16 bytes in hex, the same bytes as ASCII.
 *   00000000  ff d8 ff e0 00 10 4a 46  49 46 00 01 01 00 00 01  |......JFIF......|
 * Stops after `maxBytes`, with a line saying how many bytes are left.
 */
export function hexDump(bytes: Buffer, maxBytes = 64 * 1024): string[] {
  const lines: string[] = [];
  const end = Math.min(bytes.length, maxBytes);
  for (let offset = 0; offset < end; offset += 16) {
    const row = bytes.subarray(offset, Math.min(offset + 16, end));
    const hex = [...row].map((b) => b.toString(16).padStart(2, "0"));
    const left = hex.slice(0, 8).join(" ").padEnd(23);
    const right = hex.slice(8).join(" ").padEnd(23);
    const ascii = [...row].map((b) => (b >= 0x20 && b < 0x7f ? String.fromCharCode(b) : ".")).join("");
    lines.push(`${offset.toString(16).padStart(8, "0")}  ${left}  ${right}  |${ascii.padEnd(16)}|`);
  }
  if (bytes.length > end) {
    lines.push(`… ${formatSize(bytes.length - end)} more (${bytes.length - end} bytes) not shown`);
  }
  return lines;
}

/** Base64, cut in lines of `width` characters */
export function base64Lines(bytes: Buffer, width = 76): string[] {
  const text = bytes.toString("base64");
  const lines: string[] = [];
  for (let i = 0; i < text.length; i += width) lines.push(text.slice(i, i + width));
  return lines.length ? lines : [""];
}

/** node-opcua gives Int64 / UInt64 as [high, low] */
export function int64ToString(value: unknown, signed: boolean): string {
  if (Array.isArray(value) && value.length === 2) {
    const n = (BigInt(value[0] >>> 0) << 32n) | BigInt(value[1] >>> 0);
    return (signed ? BigInt.asIntN(64, n) : n).toString();
  }
  return String(value);
}

const INTEGER_TYPES = new Set([DataType.SByte, DataType.Byte, DataType.Int16, DataType.UInt16, DataType.Int32, DataType.UInt32]);

/** one scalar value as one line of text */
export function formatScalar(dataType: DataType, value: any, width = 40): string {
  if (value === null || value === undefined) return "null";
  switch (dataType) {
    case DataType.ByteString:
      return Buffer.isBuffer(value) ? summarizeBytes(value, width) : truncate(printable(String(value)), width);
    case DataType.Boolean:
      return value ? "true" : "false";
    case DataType.Float:
    case DataType.Double:
      return typeof value === "number" ? (Number.isFinite(value) ? value.toFixed(3) : String(value)) : String(value);
    case DataType.Int64:
      return int64ToString(value, true);
    case DataType.UInt64:
      return int64ToString(value, false);
    case DataType.DateTime:
      return value instanceof Date && !isNaN(value.getTime()) ? value.toISOString() : String(value);
    case DataType.String:
    case DataType.XmlElement:
      return truncate(printable(String(value)), width);
    case DataType.LocalizedText:
      return truncate(printable(value.text ?? ""), width);
    case DataType.QualifiedName:
      return truncate(printable(value.toString()), width);
    case DataType.StatusCode:
      return value.name ?? String(value);
    case DataType.ExtensionObject:
      return truncate(value.schema?.name ?? value.constructor?.name ?? "ExtensionObject", width);
    case DataType.Variant:
      // a value of BaseDataType: show the value it holds
      return value instanceof Variant ? formatValueCell(value, width) : truncate(printable(String(value)), width);
    case DataType.DataValue:
      return truncate(`${formatValueCell(value.value, width)} (${value.statusCode?.name ?? "?"})`, width);
    case DataType.DiagnosticInfo:
      return truncate(
        "DiagnosticInfo" + (value.additionalInfo ? ": " + printable(String(value.additionalInfo)) : value.symbolicId >= 0 ? ` symbolicId ${value.symbolicId}` : ""),
        width
      );
    default:
      if (INTEGER_TYPES.has(dataType) && typeof value === "number") return String(value);
      return truncate(printable(stripAnsi(value.toString?.() ?? String(value))), width);
  }
}

/** a value (scalar or array) for one cell of the Monitored Items list, or one line of the log */
export function formatValueCell(variant: Variant | null | undefined, width = 40): string {
  if (!variant || variant.value === null || variant.value === undefined) return "null";
  if (variant.arrayType !== VariantArrayType.Scalar) {
    const items = Array.from(variant.value as ArrayLike<unknown>);
    const head = `[${items.length}] `;
    const parts: string[] = [];
    let length = head.length;
    for (const item of items) {
      const text = formatScalar(variant.dataType, item, 16);
      parts.push(text);
      length += text.length + 2;
      if (length > width) break;
    }
    return truncate(head + parts.join(", "), width);
  }
  return formatScalar(variant.dataType, variant.value, width);
}

export type InspectorMode = "hex" | "text" | "base64" | "value";

/** the views the value inspector offers for a value */
export function inspectorModes(variant: Variant | null | undefined): InspectorMode[] {
  if (variant && variant.dataType === DataType.ByteString && variant.arrayType === VariantArrayType.Scalar && Buffer.isBuffer(variant.value)) {
    return ["hex", "text", "base64"];
  }
  return ["value"];
}

/** the full value, as lines, in one of the inspector views */
export function inspectorLines(variant: Variant | null | undefined, mode: InspectorMode): string[] {
  if (!variant || variant.value === null || variant.value === undefined) return ["null"];
  if (mode !== "value" && Buffer.isBuffer(variant.value)) {
    const bytes = variant.value as Buffer;
    if (mode === "hex") return hexDump(bytes);
    if (mode === "base64") return base64Lines(bytes);
    return textLines(bytes.toString("utf8"));
  }
  if (variant.arrayType !== VariantArrayType.Scalar) {
    const items = Array.from(variant.value as ArrayLike<unknown>);
    const pad = String(items.length - 1).length;
    return items.map((item, i) => `[${String(i).padStart(pad)}] ${formatScalar(variant.dataType, item, 400)}`);
  }
  if (variant.dataType === DataType.ExtensionObject) {
    return textLines(String(variant.value.toString()));
  }
  if (variant.dataType === DataType.String || variant.dataType === DataType.XmlElement) {
    return textLines(String(variant.value));
  }
  return [formatScalar(variant.dataType, variant.value, 4000)];
}

/** a number in a few significant digits: 0.000123, 1500, 3.14159 → 3.14159 */
export function compactNumber(n: number): string {
  if (!Number.isFinite(n)) return String(n);
  return String(Number(n.toPrecision(6)));
}

const EIGHTHS = ["", "▏", "▎", "▍", "▌", "▋", "▊", "▉"];

/**
 * Where a value sits in its EURange, as a bar of `width` cells with ⅛ steps:
 *   rangeGauge(25, 0, 100, 8) → "██      "
 * Below the range: "▼" and an empty bar; above: a full bar and "▲".
 */
export function rangeGauge(value: number, low: number, high: number, width = 10): string {
  if (!Number.isFinite(value) || !Number.isFinite(low) || !Number.isFinite(high) || high <= low) return "";
  const ratio = (value - low) / (high - low);
  const clamped = Math.min(1, Math.max(0, ratio));
  const eighths = Math.round(clamped * width * 8);
  const bar = ("█".repeat(Math.floor(eighths / 8)) + EIGHTHS[eighths % 8]).padEnd(width, " ");
  return (ratio < 0 ? "▼" : " ") + "▕" + bar + "▏" + (ratio > 1 ? "▲" : " ");
}

/** the engineering information of a variable: EngineeringUnits and EURange properties */
export interface EngineeringInfo {
  unit?: string;
  low?: number;
  high?: number;
}

/** the Range column of the Monitored Items list: gauge and limits, "" when there is no usable EURange */
export function formatRangeCell(variant: Variant | null | undefined, eu: EngineeringInfo | undefined, width = 10): string {
  if (!eu || eu.low === undefined || eu.high === undefined) return "";
  const limits = `${compactNumber(eu.low)} … ${compactNumber(eu.high)}`;
  const value = variant && variant.arrayType === VariantArrayType.Scalar ? variant.value : undefined;
  if (typeof value !== "number") return limits;
  return `${rangeGauge(value, eu.low, eu.high, width)} ${limits}`;
}

/** the Value column with its unit: "23.456 °C" */
export function withUnit(text: string, eu: EngineeringInfo | undefined): string {
  return eu?.unit && text !== "null" ? `${text} ${eu.unit}` : text;
}
