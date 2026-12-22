process.env.TERM = "ansi";
import fs from "fs";
import os from "os";
import path from "path";
import { describe, it, beforeAll, afterAll, expect, vi } from "vitest";
import { OPCUAServer, DataType as ServerDataType, standardUnits } from "node-opcua";
import { DataType, MessageSecurityMode, SecurityPolicy, UserTokenType, Variant, NodeId, resolveNodeId } from "node-opcua-client";

import { Model } from "../lib/model/model.js";
import { makeCertificate } from "../lib/make_certificate.js";
import { formatRangeCell, rangeGauge, withUnit } from "../lib/model/value_format.js";
import { ChoicePrompt } from "../lib/view/choice_prompt.js";
import { offerMonitorChildren } from "../lib/view/monitor_children.js";
import { headlessScreen } from "./headless_screen.js";

const tick = () => new Promise((resolve) => setTimeout(resolve, 20));
// eslint-disable-next-line no-control-regex
const strip = (s: string) => s.replace(/\{[^}]*\}/g, "").replace(/\x1b\[[0-9;]*m/g, "");

describe("unit and range display", () => {
  it("draws where the value sits in its range", () => {
    expect(rangeGauge(25, 0, 100, 8)).toBe(" ▕██      ▏ ");
    expect(rangeGauge(0, 0, 100, 4)).toBe(" ▕    ▏ ");
    expect(rangeGauge(100, 0, 100, 4)).toBe(" ▕████▏ ");
    expect(rangeGauge(31.25, 0, 100, 4)).toBe(" ▕█▎  ▏ ");
    expect(rangeGauge(-5, 0, 100, 4)).toBe("▼▕    ▏ ");
    expect(rangeGauge(150, 0, 100, 4)).toBe(" ▕████▏▲");
    expect(rangeGauge(5, 10, 10, 4)).toBe(""); // no usable range
  });

  it("adds the unit to the value and the gauge to the range column", () => {
    const eu = { unit: "°C", low: -20, high: 120 };
    expect(withUnit("23.500", eu)).toBe("23.500 °C");
    expect(withUnit("null", eu)).toBe("null");
    expect(withUnit("23.500", {})).toBe("23.500");
    const v = new Variant({ dataType: DataType.Double, value: 50 });
    expect(formatRangeCell(v, eu, 7)).toBe(" ▕███▌   ▏  -20 … 120");
    expect(formatRangeCell(null, eu)).toBe("-20 … 120");
    expect(formatRangeCell(v, { unit: "°C" })).toBe("");
  });
});

describe("monitoring the variables of an object", () => {
  let server: OPCUAServer;
  let tmp: string;
  let c: Awaited<ReturnType<typeof makeCertificate>>;
  let machineId: NodeId;
  const port = 4343;
  const endpointUrl = `opc.tcp://localhost:${port}`;

  beforeAll(async () => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), "opcua-commander-children-"));
    server = new OPCUAServer({ port });
    await server.initialize();
    const namespace = server.engine.addressSpace!.getOwnNamespace();
    const machine = namespace.addObject({ browseName: "Machine", organizedBy: server.engine.addressSpace!.rootFolder.objects });
    machineId = machine.nodeId;
    namespace.addAnalogDataItem({
      componentOf: machine,
      browseName: "Temperature",
      engineeringUnitsRange: { low: -20, high: 120 },
      engineeringUnits: standardUnits.degree_celsius,
      dataType: "Double",
      value: { get: () => new Variant({ dataType: ServerDataType.Double, value: 50 }) },
    });
    namespace.addVariable({ componentOf: machine, browseName: "Running", dataType: "Boolean", value: { dataType: ServerDataType.Boolean, value: true } });
    const pump = namespace.addObject({ browseName: "Pump", componentOf: machine });
    namespace.addVariable({ componentOf: pump, browseName: "Speed", dataType: "Double", value: { dataType: ServerDataType.Double, value: 1450 } });
    await server.start();
    c = await makeCertificate({ pkiFolder: path.join(tmp, "pki"), silent: true });
  }, 60000);

  afterAll(async () => {
    await server?.shutdown();
    await c?.clientCertificateManager.dispose();
    fs.rmSync(tmp, { recursive: true, force: true });
  });

  it("finds the object's own variables, then those of its sub-objects, without properties", async () => {
    const m = new Model();
    await m.initialize(endpointUrl, MessageSecurityMode.None, SecurityPolicy.None, c.certificateFile, c.clientCertificateManager, c.applicationName, c.applicationUri);
    expect((await m.doConnect(endpointUrl, { type: UserTokenType.Anonymous })).ok).toBe(true);

    const own = await m.findChildVariables(machineId);
    expect(own.variables.map((v) => v.displayName).sort()).toEqual(["Running", "Temperature"]);
    const all = await m.findChildVariables(machineId, { deep: true });
    expect(all.variables.map((v) => v.displayName).sort()).toEqual(["Pump.Speed", "Running", "Temperature"]);
    expect(all.truncated).toBe(false);
    expect((await m.findChildVariables(machineId, { deep: true, limit: 2 })).truncated).toBe(true);

    const rows: string[][][] = [];
    m.on("monitoredItemChanged", (list: string[][]) => rows.push(list.map((r) => [...r])));
    expect(await m.monitorVariables(all.variables)).toBe(3);
    expect(await m.monitorVariables(all.variables)).toBe(0); // already monitored

    for (let i = 0; i < 200 && !rows.at(-1)?.find((r) => r[0] === "Temperature" && r[2] !== "…"); i++) await tick();
    const temperature = rows.at(-1)!.find((r) => r[0] === "Temperature")!;
    expect(temperature[2]).toBe("50.000 °C");
    expect(temperature[3]).toMatch(/^ ▕█+.*▏  -20 … 120$/);
    await m.disconnect();
  }, 30000);
});

describe("[m] on an object", () => {
  const variable = (name: string) => ({ nodeId: resolveNodeId("ns=1;s=" + name), displayName: name });

  it("asks which variables to monitor, then monitors them", async () => {
    const screen = headlessScreen();
    const prompt = new ChoicePrompt(screen);
    const own = [variable("Temperature"), variable("Running")];
    const all = [...own, variable("Pump.Speed")];
    const model = {
      findChildVariables: vi.fn(async (_id: NodeId, o?: { deep?: boolean }) => ({ variables: o?.deep ? all : own, truncated: false })),
      monitorVariables: vi.fn(async (v: unknown[]) => v.length),
    };
    await offerMonitorChildren(model as any, prompt, { nodeId: resolveNodeId("ns=1;s=Machine"), displayName: "Machine" });
    expect(prompt.isOpen).toBe(true);
    expect(strip(prompt.text)).toMatch(/Machine is an object/);
    expect(strip(prompt.text)).toMatch(/y its 2 variables\s+a 3 with sub-objects\s+n cancel/);

    screen.program.emit("keypress", "a", { name: "a", full: "a", sequence: "a" });
    await tick();
    expect(prompt.isOpen).toBe(false);
    expect(model.monitorVariables).toHaveBeenCalledWith(all);
    screen.destroy();
  });

  it("goes straight to the sub-objects when the object has no variables of its own", async () => {
    const screen = headlessScreen();
    const prompt = new ChoicePrompt(screen);
    const all = [variable("Pump.Speed")];
    const model = {
      findChildVariables: vi.fn(async (_id: NodeId, o?: { deep?: boolean }) => ({ variables: o?.deep ? all : [], truncated: false })),
      monitorVariables: vi.fn(async (v: unknown[]) => v.length),
    };
    await offerMonitorChildren(model as any, prompt, { nodeId: resolveNodeId("ns=1;s=Plant"), displayName: "Plant" });
    expect(strip(prompt.text)).not.toMatch(/ y /);
    expect(strip(prompt.text)).toMatch(/a 1 with sub-objects/);
    screen.program.emit("keypress", "n", { name: "n", full: "n", sequence: "n" });
    expect(prompt.isOpen).toBe(false);
    expect(model.monitorVariables).not.toHaveBeenCalled();
    screen.destroy();
  });
});
