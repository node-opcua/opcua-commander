process.env.TERM = "ansi";
import fs from "fs";
import os from "os";
import path from "path";
import { describe, it, beforeAll, afterAll, expect, vi } from "vitest";
import { DataType as ServerDataType, nodesets, OPCUAServer, StatusCodes, Variant as ServerVariant, VariantArrayType as ServerArrayType } from "node-opcua";
import { coerceNodeId, DataType, MessageSecurityMode, NodeId, SecurityPolicy, UserTokenType, Variant, VariantArrayType } from "node-opcua-client";

import { makeCertificate } from "../lib/make_certificate.js";
import { EditableValue } from "../lib/model/editable_value.js";
import { Model } from "../lib/model/model.js";
import { MethodCallDialog } from "../lib/view/method_call_dialog.js";
import { WriteDialog } from "../lib/view/write_dialog.js";
import { headlessScreen } from "./headless_screen.js";

const plain = (lines: string[]) => lines.join("\n").replace(/\{open\}/g, "<").replace(/\{close\}/g, ">").replace(/\{[^}]*\}/g, "");

async function until(what: () => boolean, ms = 8000) {
  const end = Date.now() + ms;
  while (!what()) {
    if (Date.now() > end) throw new Error("timeout: " + what.toString());
    await new Promise((r) => setTimeout(r, 20));
  }
}

describe("editing structures and arrays", () => {
  let server: OPCUAServer;
  let model: Model;
  let tmp: string;
  let disposeClientPki: () => Promise<void>;
  let scanMethod: NodeId;
  let received: any;
  const port = 4362;
  const endpointUrl = `opc.tcp://localhost:${port}`;
  const id = (name: string) => coerceNodeId(`ns=1;s=${name}`);
  const timestamp = new Date("2026-12-23T11:39:22.125Z");

  beforeAll(async () => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), "opcua-commander-editor-"));
    server = new OPCUAServer({ port, nodeset_filename: [nodesets.standard, nodesets.di, nodesets.autoId] });
    await server.initialize();
    const addressSpace = server.engine.addressSpace!;
    const own = addressSpace.getOwnNamespace();
    const autoId = addressSpace.getNamespace("http://opcfoundation.org/UA/AutoID/");
    const type = (name: string) => autoId.findDataType(name)!;
    const add = (name: string, dataType: any, value: any, valueRank = -1, more = {}) =>
      own.addVariable({ organizedBy: addressSpace.rootFolder.objects, browseName: name, nodeId: `s=${name}`, dataType, valueRank, value, minimumSamplingInterval: 100, ...more });
    const X = ServerDataType.ExtensionObject;
    const scan = () =>
      addressSpace.constructExtensionObject(type("RfidScanResult"), {
        codeType: "Code",
        scanData: { string: "ABC-1" },
        timestamp,
        sighting: [
          { antenna: 1, strength: -40, timestamp, currentPowerLevel: 10 },
          { antenna: 2, strength: -50, timestamp, currentPowerLevel: 20 },
        ],
      });
    add("Rfid", type("RfidScanResult").nodeId, { dataType: X, value: scan() });
    add("AnyScan", "BaseDataType", { dataType: X, value: scan() });
    add("SomeScan", "Structure", { dataType: X, value: scan() });
    add("Loc", type("Location").nodeId, { dataType: X, value: addressSpace.constructExtensionObject(type("Location"), { name: "Dock 1" }) });
    add("Speed", "Double", { dataType: ServerDataType.Double, value: 12.5 });
    add("Ints", "Int32", { dataType: ServerDataType.Int32, arrayType: ServerArrayType.Array, value: [1, 2, 3] }, 1);
    add("Grid", "Double", { dataType: ServerDataType.Double, arrayType: ServerArrayType.Matrix, dimensions: [2, 3], value: [1, 2, 3, 4, 5, 6] }, 2, { arrayDimensions: [2, 3] });
    add("Big", "Int64", { dataType: ServerDataType.Int64, arrayType: ServerArrayType.Scalar, value: [0x7fffffff, 0xffffffff] });
    add("Label", "LocalizedText", { dataType: ServerDataType.LocalizedText, value: { text: "bonjour", locale: "fr" } });
    add("State", "ServerState", { dataType: ServerDataType.Int32, value: 0 });
    add("Locked", "Double", { dataType: ServerDataType.Double, value: 1 }, -1, { accessLevel: "CurrentRead", userAccessLevel: "CurrentRead" });

    const reader = own.addObject({ organizedBy: addressSpace.rootFolder.objects, browseName: "Reader" });
    const method = own.addMethod(reader, {
      browseName: "Scan",
      inputArguments: [
        { name: "Setting", dataType: type("ScanSettings").nodeId },
        { name: "Tags", dataType: ServerDataType.String, valueRank: 1 },
        { name: "Extra", dataType: "BaseDataType" as any },
      ],
      outputArguments: [{ name: "Results", dataType: type("RfidScanResult").nodeId, valueRank: 1 }],
    });
    method.bindMethod(async (inputArguments, _context) => {
      received = inputArguments.map((v) => v.value);
      return { statusCode: StatusCodes.Good, outputArguments: [new ServerVariant({ dataType: X, arrayType: ServerArrayType.Array, value: [scan()] })] };
    });
    scanMethod = method.nodeId as any;
    await server.start();

    const c = await makeCertificate({ pkiFolder: path.join(tmp, "pki"), silent: true });
    disposeClientPki = () => c.clientCertificateManager.dispose();
    model = new Model();
    await model.initialize(endpointUrl, MessageSecurityMode.None, SecurityPolicy.None, c.certificateFile, c.clientCertificateManager, c.applicationName, c.applicationUri);
    await model.doConnect(endpointUrl, { type: UserTokenType.Anonymous });
  }, 60000);

  afterAll(async () => {
    await model?.disconnect();
    await server?.shutdown();
    await disposeClientPki?.();
    fs.rmSync(tmp, { recursive: true, force: true });
  });

  const load = async (name: string) => {
    const v = await model.readForWriting(id(name));
    return EditableValue.root("Value", v.type, v.valueRank, v.variant, v.arrayDimensions);
  };
  const field = (node: EditableValue, ...names: string[]) =>
    names.reduce((n, name) => {
      const child = n.children.find((c) => c.name === name);
      if (!child) throw new Error(`no ${name} in ${n.children.map((c) => c.name)}`);
      return child;
    }, node);
  const writeBack = async (name: string, root: EditableValue) => {
    expect(root.firstError()?.error).toBeUndefined();
    expect((await model.writeValue(id(name), root.toVariant())).name).toBe("Good");
    return load(name);
  };

  describe("the value", () => {
    it("shows inherited, optional, union and array fields", async () => {
      const root = await load("Rfid");
      expect(root.typeLabel).toBe("RfidScanResult");
      expect(root.summary).toBe("5 fields, 1 absent");
      expect(root.children.map((c) => [c.name, c.typeLabel, c.summary])).toEqual([
        ["CodeType", "CodeTypeDataType", "Code"],
        ["ScanData", "ScanData", "String"],
        ["Timestamp", "UtcTime", "2026-12-23T11:39:22.125Z"],
        ["Location", "Location", "(absent)"],
        ["Sighting", "RfidSighting[]", "2 elements"],
      ]);
    });

    it("sends back what was not touched exactly as it was read", async () => {
      for (const name of ["Rfid", "Loc", "Speed", "Ints", "Grid", "Big", "Label"]) {
        const read = (await model.readForWriting(id(name))).variant!;
        const root = await load(name);
        root.expandAll();
        expect(root.toVariant().toString(), name).toBe(read.toString());
      }
    });

    it("changes one field and keeps the others", async () => {
      const root = await load("Rfid");
      field(root, "Sighting", "[1]", "Strength").text = "-33";
      const after = await writeBack("Rfid", root);
      expect(field(after, "Sighting", "[1]").preview(200)).toBe("{ Antenna: 2, Strength: -33, Timestamp: 2026-12-23T11:39:22.125Z, CurrentPowerLevel: 20 }");
      expect(field(after, "ScanData").preview()).toBe("String ABC-1");
      expect(field(after, "CodeType").text).toBe("Code");
      expect(field(after, "Location").present).toBe(false);
    });

    it("switches the member of a union, adds then removes an optional field", async () => {
      let root = await load("Rfid");
      const scanData = field(root, "ScanData");
      expect(scanData.members).toEqual(["ByteString", "String", "Epc", "Custom"]);
      scanData.setMember(2);
      field(scanData, "Epc", "PC").text = "7";
      field(scanData, "Epc", "UId").text = "0x0102";
      const location = field(root, "Location");
      location.setPresent(true);
      expect(location.summary).toBe("(no member)");
      location.setMember(3);
      field(location, "Name").text = "Gate";
      root = await writeBack("Rfid", root);
      expect(field(root, "ScanData").preview(200)).toMatch(/^Epc \{ PC: 7, UId: .*0102/);
      expect(field(root, "Location").preview()).toBe("Name Gate");

      field(root, "Location").setPresent(false);
      field(root, "ScanData").setMember(1);
      field(root, "ScanData", "String").text = "back";
      root = await writeBack("Rfid", root);
      expect(field(root, "Location").present).toBe(false);
      expect(field(root, "ScanData").preview()).toBe("String back");
    });

    it("writes a structure in a variable of type BaseDataType", async () => {
      const root = await load("AnyScan");
      field(root, "CodeType").text = "QR";
      const after = await writeBack("AnyScan", root);
      expect(after.typeLabel).toBe("RfidScanResult");
      expect(field(after, "CodeType").text).toBe("QR");
      expect(field(after, "ScanData").preview()).toBe("String ABC-1");
    });

    it("a union may have no member", async () => {
      let root = await load("Rfid");
      field(root, "Location").setPresent(true); // a new one
      field(root, "ScanData").setMember(-1); // one that had a member
      expect(root.firstError()).toBeUndefined();
      root = await writeBack("Rfid", root);
      for (const name of ["Location", "ScanData"]) {
        expect(field(root, name).present, name).toBe(true);
        expect(field(root, name).preview(), name).toBe("(no member)");
      }
      expect(field(root, "CodeType").text).toBe("Code");

      field(root, "Location").setPresent(false);
      field(root, "ScanData").setMember(1);
      field(root, "ScanData", "String").text = "back";
      root = await writeBack("Rfid", root);
      expect(field(root, "ScanData").preview()).toBe("String back");
    });

    it("a field of any type takes a simple type, an array or a structure", async () => {
      let root = await load("Rfid");
      field(root, "ScanData").setMember(3);
      const custom = field(root, "ScanData", "Custom");
      expect(custom.shape).toBe("unset");
      const { now, more } = model.dataTypes.choices(custom.declared as any);
      const pick = async (name: string) => [...now, ...(await more!)].find((c) => c.name === name)!.load();
      custom.setType(await pick("Int32"), true);
      custom.addElement().text = "5";
      custom.addElement().text = "6";
      root = await writeBack("Rfid", root);
      expect(field(root, "ScanData", "Custom").typeLabel).toBe("Int32[]");
      expect(field(root, "ScanData").preview()).toBe("Custom [5, 6]");

      field(root, "ScanData", "Custom").setType(await pick("ScanSettings"), false);
      field(root, "ScanData", "Custom", "Cycles").text = "9";
      const inside = root.toVariant().value.scanData.custom as Variant;
      expect(inside.dataType).toBe(DataType.ExtensionObject);
      expect(inside.value.cycles).toBe(9);
      expect((await more!).map((c) => c.name)).not.toContain("ScanResult"); // abstract
    });

    it("adds and removes elements, simple and structured", async () => {
      let ints = await load("Ints");
      ints.removeElement(ints.children[0]);
      ints.addElement().text = "40";
      expect(ints.children.map((c) => c.name)).toEqual(["[0]", "[1]", "[2]"]);
      ints = await writeBack("Ints", ints);
      expect(ints.preview()).toBe("[2, 3, 40]");
      ints.children[1].text = "4.5";
      expect(ints.firstError()!.path).toBe("[1]");

      let root = await load("Rfid");
      const sighting = field(root, "Sighting");
      field(sighting.addElement(0), "Antenna").text = "9";
      root = await writeBack("Rfid", root);
      expect(field(root, "Sighting").children.map((c) => field(c, "Antenna").text)).toEqual(["1", "9", "2"]);
    });

    it("edits a matrix in place, an Int64 without loss, and a text in its language", async () => {
      const grid = await load("Grid");
      expect(grid.typeLabel).toBe("Double[2×3]");
      expect(grid.children.map((c) => c.name)).toEqual(["[0,0]", "[0,1]", "[0,2]", "[1,0]", "[1,1]", "[1,2]"]);
      expect(grid.canResize).toBe(false);
      grid.children[4].text = "55";
      const after = await writeBack("Grid", grid);
      expect(after.children.map((c) => c.text)).toEqual(["1", "2", "3", "4", "55", "6"]);
      expect(after.toVariant().arrayType).toBe(VariantArrayType.Matrix);

      expect((await load("Big")).text).toBe("9223372036854775807");

      const label = await load("Label");
      label.text = "salut";
      expect((await writeBack("Label", label)).toVariant().value).toMatchObject({ text: "salut", locale: "fr" });
    });
  });

  describe("the dialogs", () => {
    const session = () => {
      const screen = headlessScreen(130, 44);
      const press = (ch: string | undefined, name = ch!, full = name) =>
        screen.program.emit("keypress", ch, { name, full, sequence: ch, ctrl: full.startsWith("C-"), meta: false, shift: false });
      const key = (full: string) => press(undefined, full.replace("C-", ""), full);
      const type = (s: string) => [...s].forEach((ch) => press(ch));
      return { screen, press, key, type };
    };

    it("writes a simple value with Enter, and only once", async () => {
      const { screen, key, type } = session();
      const dialog = new WriteDialog(screen, model);
      const text = () => plain(dialog.lines(100, 30));
      const writes = vi.spyOn(model, "writeValue");
      try {
        await dialog.open(id("Speed"), "Speed");
        expect(text()).toMatch(/DataType Double\s+ValueRank Scalar/);
        expect(text()).toMatch(/Value\s+Double\s+12\.5/);
        type("abc");
        key("enter");
        expect(text()).toContain('✖ "abc" is not a number (Double)');
        expect(writes).not.toHaveBeenCalled();
        key("C-u");
        type("99.5");
        screen.program.input.emit("keypress", "\r", { name: "return", sequence: "\r", ctrl: false, meta: false, shift: false });
        await until(() => text().includes("✔ Good"));
        expect(writes).toHaveBeenCalledTimes(1);
        expect((await load("Speed")).text).toBe("99.5");
        key("escape");
        expect(dialog.isOpen).toBe(false);
        expect(screen.grabKeys).toBe(false);
      } finally {
        writes.mockRestore();
        screen.destroy();
      }
    });

    it("chooses an enumeration value, and reports a refusal", async () => {
      const { screen, key, type } = session();
      const dialog = new WriteDialog(screen, model);
      const text = () => plain(dialog.lines(100, 30));
      try {
        await dialog.open(id("State"));
        expect(text()).toContain("‹ Running ›");
        key("right");
        key("enter");
        await until(() => text().includes("✔ Good"));
        expect((await load("State")).text).toBe("Failed");
        dialog.close();

        await dialog.open(id("Locked"));
        expect(text()).toContain("the AccessLevel of this Variable does not allow writing");
        type("2");
        key("enter");
        await until(() => text().includes("✖ BadNotWritable"));
      } finally {
        screen.destroy();
      }
    });

    it("edits a structure held in a variable of an abstract type, all with the keyboard", async () => {
      const { screen, key, type, press } = session();
      const dialog = new WriteDialog(screen, model);
      const text = () => plain(dialog.lines(110, 34));
      try {
        await dialog.open(id("AnyScan"), "LastScanData");
        expect(text()).toMatch(/DataType BaseDataType\s+ValueRank Scalar/);
        expect(text()).toMatch(/▾ Value\s+RfidScanResult ▾\s+5 fields, 1 absent/);
        dialog.close();
        await dialog.open(id("SomeScan"), "LastScanData");
        expect(text()).toMatch(/DataType Structure\s+ValueRank Scalar/);
        expect(text()).toMatch(/▾ Value\s+RfidScanResult ▾\s+5 fields, 1 absent/);
        expect(text()).toMatch(/▶\s+CodeType\s+CodeTypeDataType\s+Code/);
        expect(text()).toMatch(/▸ ScanData\s+ScanData\s+String ▾\s+ABC-1/);
        expect(text()).toMatch(/☐ Location\s+Location\s+\(absent\)/);
        expect(text()).toMatch(/▸ Sighting\s+RfidSighting\[\]\s+2 elements/);

        type("EPC");
        key("enter"); // the next field
        key("enter"); // the member of the union
        expect(text()).toContain("Member of ScanData");
        expect(text()).toContain("(no member)");
        type("byt");
        key("enter");
        expect(text()).toMatch(/▶\s+ByteString\s+ByteString/);
        type("0xZZ");
        key("C-s");
        expect(text()).toContain("✖ ScanData.ByteString:");
        key("C-u");
        type("0x0aff");
        key("down");
        key("down");
        press(" "); // the optional field
        expect(text()).toMatch(/☑ Location\s+Location\s+\(no member\)/);
        key("C-d");
        expect(text()).toMatch(/☐ Location/);
        key("down");
        key("C-n");
        expect(text()).toMatch(/Sighting\s+RfidSighting\[\]\s+3 elements/);
        expect(text()).toMatch(/▶\s+▾ \[2\]/);
        key("C-d");
        key("C-d");
        expect(text()).toMatch(/Sighting\s+RfidSighting\[\]\s+1 element/);
        key("C-s");
        await until(() => text().includes("✔ Good"));

        const after = await load("SomeScan");
        expect(after.children.map((c) => c.preview(200))).toEqual([
          "EPC",
          expect.stringMatching(/^ByteString .*0aff/),
          "2026-12-23T11:39:22.125Z",
          "",
          "[{ Antenna: 1, Strength: -40, Timestamp: 2026-12-23T11:39:22.125Z, CurrentPowerLevel: 10 }]",
        ]);

        // changes can be forgotten
        type("x");
        key("C-r");
        await until(() => text().includes("the value of the server"));
        expect(text()).toMatch(/CodeType\s+CodeTypeDataType\s+EPC/);
      } finally {
        screen.destroy();
      }
    });

    it("calls a method with a structure, an array and a value of any type, and shows the structures it returns", async () => {
      const { screen, key, type, press } = session();
      const dialog = new MethodCallDialog(screen, model);
      const text = () => plain(dialog.lines(110, 40));
      try {
        await dialog.open(scanMethod);
        expect(text()).toMatch(/▶ Setting\s+ScanSettings\s+< Duration: 0, Cycles: 0, DataAvailable: false >\s+✔/);
        expect(text()).not.toContain("cannot build");
        key("right");
        expect(text()).toMatch(/▶\s+Duration\s+Duration\s+0/);
        type("250");
        key("down");
        type("3");
        key("down");
        key("right"); // true
        key("down");
        press(" ");
        expect(text()).toMatch(/☑ LocationType\s+LocationTypeEnumeration\s+‹ NMEA ›/);
        key("enter");
        type("wgs");
        key("enter");
        key("escape");
        expect(text()).toMatch(/Setting\s+ScanSettings\s+< Duration: 250, Cycles: 3, DataAvailable: true, LocationType: WGS84 >/);

        key("down");
        key("right");
        key("C-n");
        type("a, b");
        key("C-n");
        type("c");
        key("escape");
        expect(text()).toContain('["a, b","c"]');

        key("down");
        key("right");
        key("enter");
        expect(text()).toContain("Type of Extra");
        type("byte");
        key("enter");
        await until(() => text().includes("Byte ▾"));
        type("300");
        key("escape");
        key("enter");
        expect(text()).toContain("300 is out of range for Byte");
        key("right");
        key("C-u");
        type("30");
        key("escape");
        key("enter");
        await until(() => text().includes("✔ Good"));
        expect(received[0]).toMatchObject({ duration: 250, cycles: 3, dataAvailable: true, locationType: 2 });
        expect(received[1]).toEqual(["a, b", "c"]);
        expect(received[2]).toBe(30);
        expect(text()).toMatch(/Results\s+RfidScanResult\[\]\s+1 element/);
        expect(text()).toMatch(/ScanData\s+String\n\s+String\s+ABC-1/);
        expect(text()).toMatch(/Location\s+\(absent\)/);
      } finally {
        screen.destroy();
      }
    });
  });
});
