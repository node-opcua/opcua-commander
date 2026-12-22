process.env.TERM = "ansi";
import fs from "fs";
import os from "os";
import path from "path";
import { describe, it, beforeAll, afterAll, expect, vi } from "vitest";
import { OPCUAServer, DataTypeIds, StatusCodes as ServerStatusCodes, Variant as ServerVariant } from "node-opcua";
import { DataType, MessageSecurityMode, NodeId, SecurityPolicy, StatusCodes, UserTokenType } from "node-opcua-client";

import { Model } from "../lib/model/model.js";
import { makeCertificate } from "../lib/make_certificate.js";
import { describeExpectedInput, formatVariant, parseValue } from "../lib/model/value_parser.js";
import { MethodCallDialog } from "../lib/view/method_call_dialog.js";
import { headlessScreen } from "./headless_screen.js";

describe("method call", () => {
  let server: OPCUAServer;
  let model: Model;
  let tmp: string;
  let objectId: NodeId;
  let methodId: NodeId;
  let disposeClientPki: () => Promise<void>;
  const port = 4337;
  const endpointUrl = `opc.tcp://localhost:${port}`;

  beforeAll(async () => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), "opcua-commander-method-"));
    server = new OPCUAServer({ port });
    await server.initialize();
    const addressSpace = server.engine.addressSpace!;
    const namespace = addressSpace.getOwnNamespace();
    const pump = namespace.addObject({ organizedBy: addressSpace.rootFolder.objects, browseName: "Pump" });
    const method = namespace.addMethod(pump, {
      browseName: "Configure",
      inputArguments: [
        { name: "Speed", description: { text: "rpm" }, dataType: DataType.Double },
        { name: "Count", dataType: DataType.Int32 },
        { name: "State", dataType: DataTypeIds.ServerState },
        { name: "Tags", dataType: DataType.String, valueRank: 1 },
      ],
      outputArguments: [
        { name: "Summary", dataType: DataType.String },
        { name: "Doubled", dataType: DataType.Double },
      ],
    });
    method.bindMethod(async (inputArguments, _context) => {
      const [speed, count, state, tags] = inputArguments.map((v) => v.value);
      if (speed < 0) {
        return { statusCode: ServerStatusCodes.BadOutOfRange };
      }
      return {
        statusCode: ServerStatusCodes.Good,
        outputArguments: [
          new ServerVariant({ dataType: DataType.String, value: `speed=${speed} count=${count} state=${state} tags=${tags.join("+")}` }),
          new ServerVariant({ dataType: DataType.Double, value: speed * 2 }),
        ],
      };
    });
    objectId = pump.nodeId;
    methodId = method.nodeId;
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

  it("describes the method: object, permissions, typed arguments and enumerations", async () => {
    const info = await model.getMethodInfo(methodId);
    expect(info.methodName).toBe("Configure");
    expect(info.objectName).toBe("Pump");
    expect(info.objectId!.toString()).toBe(objectId.toString());
    expect(info.executable).toBe(true);
    expect(info.inputArguments.map((a) => [a.name, a.dataTypeName, a.dataType, a.valueRank])).toEqual([
      ["Speed", "Double", DataType.Double, -1],
      ["Count", "Int32", DataType.Int32, -1],
      ["State", "ServerState", DataType.Int32, -1],
      ["Tags", "String", DataType.String, 1],
    ]);
    expect(info.inputArguments[0].description).toBe("rpm");
    expect(info.inputArguments[2].enumValues?.get(0)).toBe("Running");
    expect(info.outputArguments.map((a) => a.name)).toEqual(["Summary", "Doubled"]);
  });

  it("calls it with values typed by the user, an enumeration by name, and shows the outputs", async () => {
    const info = await model.getMethodInfo(methodId, objectId);
    const typed = ["2.5", "7", "Running", '["a", "b, c"]'];
    const variants = info.inputArguments.map((arg, i) => {
      const r = parseValue(typed[i], arg);
      if (!r.ok) throw new Error(r.error);
      return r.variant;
    });
    const outcome = await model.callMethod(info, variants);
    expect(outcome.statusCode.toString()).toMatch(/Good/);
    expect(formatVariant(outcome.outputArguments[0])).toBe("speed=2.5 count=7 state=0 tags=a+b, c");
    expect(formatVariant(outcome.outputArguments[1])).toBe("5");
  });

  it("the dialog checks each argument as it is typed, calls the method and shows the outputs", async () => {
    const screen = headlessScreen();
    const dialog = new MethodCallDialog(screen, model);
    const press = (ch: string, name = ch, full = name) => screen.program.emit("keypress", ch, { name, full, sequence: ch });
    const type = (s: string) => [...s].forEach((ch) => press(ch));
    const clear = () => press("u", "u", "C-u");
    const text = () => dialog.lines(100).join("\n").replace(/\{[^}]*\}/g, "");
    try {
      await dialog.open(methodId, objectId, "Configure");
      expect(dialog.isOpen).toBe(true);
      expect(text()).toMatch(/Speed\s+Double\s+0/);
      expect(text()).toMatch(/State\s+ServerState\s+Running/); // an enumeration starts at its first name

      type("x"); // the app's own keys (here none) do not act: the text goes to the field
      expect(text()).toContain('"0x" is not a number (Double)');
      clear();
      type("4");
      press("tab", "tab");
      clear();
      type("1.5");
      press("enter", "enter");
      expect(text()).toContain('"1.5" is not an integer (Int32)');
      expect(text()).toContain("fix 1 argument");

      clear();
      type("3");
      press("tab", "tab");
      clear();
      type("Failed");
      press("tab", "tab");
      clear();
      type("[x]");
      // a real Enter: the terminal sends "\r", which blessed turns into a "return" and an "enter" key event
      const calls = vi.spyOn(model, "callMethod");
      screen.program.input.emit("keypress", "\r", { name: "return", sequence: "\r", ctrl: false, meta: false, shift: false });
      await new Promise((r) => setTimeout(r, 500));
      expect(calls).toHaveBeenCalledTimes(1);
      calls.mockRestore();
      expect(text()).toContain("speed=4 count=3 state=1 tags=x");
      expect(text()).toMatch(/Doubled\s+Double\s+8/);
      expect(text()).toContain("✔ Good");

      press("escape", "escape");
      expect(dialog.isOpen).toBe(false);
      expect(screen.grabKeys).toBe(false);

      // the values are kept for the next time
      await dialog.open(methodId, objectId, "Configure");
      expect(text()).toMatch(/State\s+ServerState\s+Failed/);
      dialog.close();
    } finally {
      screen.destroy();
    }
  });

  it("reports a bad status from the server", async () => {
    const info = await model.getMethodInfo(methodId, objectId);
    const variants = ["-1", "0", "0", "[]"].map((t, i) => (parseValue(t, info.inputArguments[i]) as any).variant);
    const outcome = await model.callMethod(info, variants);
    expect(outcome.statusCode).toBe(StatusCodes.BadOutOfRange);
  });
});

describe("value parser", () => {
  const int32 = { dataType: DataType.Int32, valueRank: -1 };
  it("is strict about numbers and ranges", () => {
    expect(parseValue("42", int32).ok).toBe(true);
    expect(parseValue("0x1F", int32)).toMatchObject({ ok: true });
    expect((parseValue("0x1F", int32) as any).variant.value).toBe(31);
    expect(parseValue("4.2", int32)).toMatchObject({ ok: false, error: expect.stringMatching(/not an integer/) });
    expect(parseValue("300", { dataType: DataType.Byte, valueRank: -1 })).toMatchObject({ ok: false, error: expect.stringMatching(/out of range.*0 … 255/) });
    expect(parseValue("abc", { dataType: DataType.Double, valueRank: -1 })).toMatchObject({ ok: false });
    expect((parseValue("1e3", { dataType: DataType.Double, valueRank: -1 }) as any).variant.value).toBe(1000);
  });

  it("parses booleans, dates, NodeIds, bytes and GUIDs", () => {
    expect((parseValue("yes", { dataType: DataType.Boolean, valueRank: -1 }) as any).variant.value).toBe(true);
    expect(parseValue("maybe", { dataType: DataType.Boolean, valueRank: -1 }).ok).toBe(false);
    expect((parseValue("2026-12-21T10:00:00Z", { dataType: DataType.DateTime, valueRank: -1 }) as any).variant.value.toISOString()).toBe("2026-12-21T10:00:00.000Z");
    expect((parseValue("ns=1;s=Pump", { dataType: DataType.NodeId, valueRank: -1 }) as any).variant.value.toString()).toBe("ns=1;s=Pump");
    expect((parseValue("0x01ff", { dataType: DataType.ByteString, valueRank: -1 }) as any).variant.value).toEqual(Buffer.from([1, 255]));
    expect(parseValue("not-a-guid", { dataType: DataType.Guid, valueRank: -1 }).ok).toBe(false);
  });

  it("parses arrays as JSON or comma separated, and says which element is wrong", () => {
    const ints = { dataType: DataType.Int32, valueRank: 1 };
    expect((parseValue("[1, 2, 3]", ints) as any).variant.value).toEqual(Int32Array.from([1, 2, 3]));
    expect((parseValue("1,2", ints) as any).variant.value).toEqual(Int32Array.from([1, 2]));
    expect(parseValue("[1, x]", ints)).toMatchObject({ ok: false, error: expect.stringMatching(/element 2/) });
    expect((parseValue("", ints) as any).variant.value).toEqual(new Int32Array(0));
  });

  it("accepts enumeration names or numbers", () => {
    const spec = { dataType: DataType.Int32, valueRank: -1, enumValues: new Map([[0, "Running"], [1, "Failed"]]) };
    expect((parseValue("failed", spec) as any).variant.value).toBe(1);
    expect(parseValue("9", spec)).toMatchObject({ ok: false });
    expect(describeExpectedInput(spec)).toBe("Running=0, Failed=1");
    expect(formatVariant((parseValue("1", spec) as any).variant, spec.enumValues)).toBe("Failed (1)");
  });

  it("refuses types it cannot build", () => {
    expect(parseValue("{}", { dataType: DataType.ExtensionObject, valueRank: -1 })).toMatchObject({ ok: false, error: expect.stringMatching(/cannot build ExtensionObject/) });
  });
});
