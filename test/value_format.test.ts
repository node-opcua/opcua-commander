process.env.TERM = "ansi";
import { EventEmitter } from "events";
import blessed from "blessed";
import { describe, it, expect } from "vitest";
import { DataType, DataValue, StatusCodes, Variant, VariantArrayType } from "node-opcua-client";

import {
  base64Lines,
  detectContent,
  formatValueCell,
  hexDump,
  inspectorLines,
  inspectorModes,
  printable,
  summarizeBytes,
} from "../lib/model/value_format.js";
import { ValueInspector } from "../lib/view/value_inspector.js";
import { headlessScreen } from "./headless_screen.js";

const JPEG = Buffer.concat([Buffer.from("ffd8ffe000104a464946000101", "hex"), Buffer.alloc(2000, 0x41)]);
const random = Buffer.from("3ac0189224e682bf30324851a74096e3cada18ff03cd369048a11df5f2861a4fdad69c0a6914", "hex");

describe("value formatting", () => {
  it("summarises a ByteString instead of writing raw bytes", () => {
    const cell = formatValueCell(new Variant({ dataType: DataType.ByteString, value: random }), 40);
    expect(cell).toBe("38 B · 3ac0189224e682bf30324851a74096e3…");
    expect(cell.length).toBeLessThanOrEqual(40);
    // eslint-disable-next-line no-control-regex
    expect(cell).not.toMatch(/[\u0000-\u001f\u007f-\u009f]/);

    expect(summarizeBytes(JPEG, 40)).toMatch(/^JPEG image · 2\.0 kB · ffd8ffe0/);
    expect(summarizeBytes(Buffer.from("hello\nworld"), 40)).toBe('11 B · "hello·world"');
    expect(summarizeBytes(Buffer.alloc(0))).toBe("(empty ByteString)");
  });

  it("recognises common contents", () => {
    expect(detectContent(JPEG)).toBe("JPEG image");
    expect(detectContent(Buffer.from("89504e470d0a1a0a0000", "hex"))).toBe("PNG image");
    expect(detectContent(Buffer.from('{"a":1}'))).toBe("JSON text");
    expect(detectContent(Buffer.from("<?xml version='1.0'?><a/>"))).toBe("XML text");
    expect(detectContent(random)).toBeUndefined();
  });

  it("formats numbers, dates and arrays by data type", () => {
    expect(formatValueCell(new Variant({ dataType: DataType.Int16, value: -9440 }))).toBe("-9440");
    expect(formatValueCell(new Variant({ dataType: DataType.Double, value: 178.99912 }))).toBe("178.999");
    expect(formatValueCell(new Variant({ dataType: DataType.Boolean, value: false }))).toBe("false");
    expect(formatValueCell(new Variant({ dataType: DataType.DateTime, value: new Date("2037-11-24T10:00:00Z") }))).toBe("2037-11-24T10:00:00.000Z");
    expect(formatValueCell(new Variant({ dataType: DataType.UInt64, arrayType: VariantArrayType.Scalar, value: [1, 2] }))).toBe("4294967298");
    expect(formatValueCell(new Variant({ dataType: DataType.Int64, arrayType: VariantArrayType.Scalar, value: [0xffffffff, 0xfffffffe] }))).toBe("-2");
    expect(formatValueCell(new Variant({ dataType: DataType.Int32, arrayType: VariantArrayType.Array, value: [1, 2, 3] }))).toBe("[3] 1, 2, 3");
    expect(formatValueCell(new Variant({ dataType: DataType.String, value: "a\u001b[2Jb" }))).toBe("a·[2Jb");
    expect(formatValueCell(null)).toBe("null");
  });

  it("dumps bytes as offset, hex and ASCII", () => {
    const lines = hexDump(Buffer.from("Hello, OPC UA!\x00\x01\xff", "latin1"));
    expect(lines).toEqual([
      "00000000  48 65 6c 6c 6f 2c 20 4f  50 43 20 55 41 21 00 01  |Hello, OPC UA!..|",
      "00000010  ff                                                |.               |",
    ]);
    const capped = hexDump(Buffer.alloc(100), 32);
    expect(capped).toHaveLength(3);
    expect(capped[2]).toBe("… 68 B more (68 bytes) not shown");
    expect(base64Lines(Buffer.from("hello"))).toEqual(["aGVsbG8="]);
    expect(printable("a\tb\u0007")).toBe("a·b·");
  });

  it("offers hex / text / base64 for a ByteString, one line per element for an array", () => {
    const bytes = new Variant({ dataType: DataType.ByteString, value: random });
    expect(inspectorModes(bytes)).toEqual(["hex", "text", "base64"]);
    expect(inspectorLines(bytes, "base64")).toEqual([random.toString("base64")]);
    const array = new Variant({ dataType: DataType.Double, arrayType: VariantArrayType.Array, value: new Float64Array([1, 2.5]) });
    expect(inspectorModes(array)).toEqual(["value"]);
    expect(inspectorLines(array, "value")).toEqual(["[0] 1.000", "[1] 2.500"]);
  });
});

describe("value inspector", () => {
  it("stays open when a real Enter opens it from a list", () => {
    const screen = headlessScreen();
    const inspector = new ValueInspector(screen, new EventEmitter() as any);
    const list = blessed.list({ parent: screen, keys: true, items: ["ImageJPG"] }) as any;
    const node: any = { displayName: "ImageJPG", nodeId: { toString: () => "ns=1;s=x" }, lastDataValue: undefined };
    list.key(["enter"], () => inspector.open(node)); // as the Monitored Items list does
    list.focus();
    // the terminal sends "\r": blessed emits an "enter" key event, then a "return" one
    screen.program.input.emit("keypress", "\r", { name: "return", sequence: "\r", ctrl: false, meta: false, shift: false });
    expect(inspector.isOpen).toBe(true);
    // and a real Enter closes it
    screen.program.input.emit("keypress", "\r", { name: "return", sequence: "\r", ctrl: false, meta: false, shift: false });
    expect(inspector.isOpen).toBe(false);
    screen.destroy();
  });

  it("opens on a ByteString in hex, switches view, follows the live value, closes", async () => {
    const screen = headlessScreen();
    const model = new EventEmitter();
    const node: any = {
      displayName: "ImageJPG",
      nodeId: { toString: () => "ns=16;s=Scalar_Simulation_ImageJPG" },
      lastDataValue: new DataValue({ value: new Variant({ dataType: DataType.ByteString, value: JPEG }), statusCode: StatusCodes.Good }),
    };
    const inspector = new ValueInspector(screen, model as any);
    const press = (ch: string, name = ch) => screen.program.emit("keypress", ch, { name, full: name, sequence: ch });

    inspector.open(node);
    expect(inspector.currentMode).toBe("hex");
    expect(inspector.bodyText.split("\n")[0]).toBe("00000000  ff d8 ff e0 00 10 4a 46  49 46 00 01 01 41 41 41  |......JFIF...AAA|");
    expect(screen.grabKeys).toBe(true);

    press("b");
    expect(inspector.currentMode).toBe("base64");
    expect(inspector.bodyText.startsWith(JPEG.toString("base64").slice(0, 40))).toBe(true);
    press("tab", "tab");
    expect(inspector.currentMode).toBe("hex");

    node.lastDataValue = new DataValue({ value: new Variant({ dataType: DataType.ByteString, value: Buffer.from("live!") }) });
    model.emit("monitoredItemChanged", [], node, node.lastDataValue);
    expect(inspector.bodyText).toMatch(/\|live!/);

    press("escape", "escape");
    expect(inspector.isOpen).toBe(false);
    expect(screen.grabKeys).toBe(false);
    expect(model.listenerCount("monitoredItemChanged")).toBe(0);
    screen.destroy();
  });
});
