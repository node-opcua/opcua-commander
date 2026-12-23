process.env.TERM = "xterm-256color";
import fs from "fs";
import os from "os";
import path from "path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { DataType as ServerDataType, OPCUAServer, standardUnits } from "node-opcua";
import {
  DataChangeTrigger,
  DataValue,
  DeadbandType,
  MessageSecurityMode,
  MonitoringMode,
  NodeId,
  SecurityPolicy,
  StatusCodes,
  UserTokenType,
} from "node-opcua-client";

import { Model } from "../lib/model/model.js";
import { makeCertificate } from "../lib/make_certificate.js";
import { DEFAULT_MONITORING_SETTINGS, formatDeadband, formatInterval, toMonitoringParameters } from "../lib/model/monitoring_settings.js";
import { formatTimestamp, monitoredLines, MonitoredNode } from "../lib/view/monitored_list.js";
import { MonitoringDialog, parseSetting } from "../lib/view/monitoring_dialog.js";
import { View } from "../lib/view/view.js";
import { screenText } from "../scripts/screenshots/screen_svg.js";
import { headlessScreen } from "./headless_screen.js";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const until = async (test: () => boolean, what: string, ms = 5000) => {
  for (const end = Date.now() + ms; !test(); await sleep(20)) if (Date.now() > end) throw new Error("never: " + what);
};
// eslint-disable-next-line no-control-regex
const plain = (s: string) => s.replace(/\x1b\[[\d;]*m/g, "").replace(/\{open\}/g, "<").replace(/\{close\}/g, ">").replace(/\{[^}]*\}/g, "");
const presser = (screen: any) => (name: string, ch: string | undefined = name.length === 1 ? name : undefined) =>
  screen.program.emit("keypress", ch, { name, full: name, sequence: ch ?? name, ctrl: false, meta: false, shift: false });

describe("the two lines of a monitored item", () => {
  const now = new Date(2026, 11, 23, 12, 0, 0);
  const node = (name: string, options: Partial<MonitoredNode> = {}, status = StatusCodes.Good): MonitoredNode => ({
    displayName: name,
    nodeId: `ns=1;s=${name}`,
    valueText: "84.655 °C",
    lastDataValue: new DataValue({
      statusCode: status,
      value: { dataType: "Double", value: 84.655 },
      sourceTimestamp: new Date(2026, 11, 21, 22, 9, 48, 60),
      serverTimestamp: new Date(2026, 11, 23, 11, 38, 24, 935),
    }),
    eu: { unit: "°C", low: 0, high: 120 },
    monitoredItem: { monitoringParameters: { samplingInterval: 250, queueSize: 10 } },
    ...options,
  });

  it("puts the NodeId, the status, the limits, the server time and the queue under the value", () => {
    const { header, lines } = monitoredLines([node("Temperature")], 100, now);
    expect(plain(header)).toMatch(/^Name \/ NodeId +Value \/ Status +Range +Source \/ Server +Sampling$/);
    expect(plain(lines[0])).toMatch(/^Temperature +84\.655 °C +▕███████ +▏ +12-21 22:09:48 +250 ms *$/);
    expect(plain(lines[1])).toMatch(/^ns=1;s=Temperature +● Good +0 … 120 +11:38:24\.935 +queue 10 *$/);
    expect(plain(lines[0]).indexOf("84.655")).toBe(plain(header).indexOf("Value"));
    expect(plain(monitoredLines([node("Temperature")], 130, now).lines[0])).toContain("2026-12-21 22:09:48.060");
  });

  it("shows a bad status, a deadband, a disabled item, and braces as text", () => {
    const settings = { ...DEFAULT_MONITORING_SETTINGS, deadbandType: DeadbandType.Percent, deadbandValue: 2 };
    const text = (n: MonitoredNode) => monitoredLines([n], 100, now).lines;
    expect(text(node("a", { valueText: "—" }, StatusCodes.BadSensorFailure))[1]).toMatch(/\{error-fg\}● BadSensorFailure/);
    expect(plain(text(node("a", { monitoring: settings }))[1])).toContain("queue 10 ±2%");
    expect(plain(text(node("a", { monitoring: { ...settings, monitoringMode: MonitoringMode.Disabled } }))[1])).toContain("◌ Disabled");
    expect(plain(text(node("a", { lastDataValue: undefined, valueText: undefined }))[1])).toContain("◌ waiting");
    expect(plain(text(node("{bold}x"))[0])).toContain("<bold>x");
  });

  it("fits any width: the range goes first, then the timestamps, then the sampling", () => {
    const nodes = [node("Temperature"), node("AVeryLongNameForAVariableOfAMachine")];
    for (const width of [150, 100, 84, 70, 55, 40, 25]) {
      const { header, lines } = monitoredLines(nodes, width, now);
      for (const line of [header, ...lines]) expect([...plain(line)].length, `${width}: ${plain(line)}`).toBeLessThanOrEqual(width);
    }
    const titles = (width: number) => plain(monitoredLines(nodes, width, now).header);
    expect(titles(100)).toContain("Range");
    expect(titles(70)).not.toContain("Range");
    expect(titles(70)).toContain("Source");
    expect(titles(55)).not.toContain("Source");
    expect(titles(55)).toContain("Sampling");
  });

  it("writes the time in the shortest form that is not ambiguous", () => {
    expect(formatTimestamp(new Date(2026, 11, 23, 9, 5, 1, 7), now, false)).toBe("09:05:01.007");
    expect(formatTimestamp(new Date(2025, 0, 2), now, false)).toBe("2025-01-02");
    expect(formatTimestamp(null, now, false)).toBe("—");
  });
});

describe("the monitoring settings", () => {
  it("checks what is typed", () => {
    const at = (text: string) => parseSetting("samplingInterval", text, DeadbandType.None);
    expect([at("250"), at("250 ms"), at("2s"), at("-1"), at("0")]).toEqual([{ value: 250 }, { value: 250 }, { value: 2000 }, { value: -1 }, { value: 0 }]);
    for (const bad of ["", "abc", "-5", "1e999"]) expect(at(bad)).toHaveProperty("error");
    expect(parseSetting("queueSize", "1.5", DeadbandType.None)).toHaveProperty("error");
    expect(parseSetting("queueSize", "10ms", DeadbandType.None)).toHaveProperty("error");
    expect(parseSetting("deadbandValue", "0,5", DeadbandType.Absolute)).toEqual({ value: 0.5 });
    expect(parseSetting("deadbandValue", "101", DeadbandType.Percent)).toHaveProperty("error");
    expect(parseSetting("deadbandValue", "101", DeadbandType.Absolute)).toEqual({ value: 101 });
  });

  it("sends a filter only when there is something to filter, or one to take away", () => {
    expect(toMonitoringParameters({ ...DEFAULT_MONITORING_SETTINGS }).filter).toBeUndefined();
    expect(toMonitoringParameters({ ...DEFAULT_MONITORING_SETTINGS }, true).filter).toBeDefined();
    const filter = toMonitoringParameters({ ...DEFAULT_MONITORING_SETTINGS, trigger: DataChangeTrigger.Status }).filter as any;
    expect(filter.trigger).toBe(DataChangeTrigger.Status);
    expect([formatInterval(0), formatInterval(-1), formatInterval(250)]).toEqual(["fastest", "publishing", "250 ms"]);
    expect(formatDeadband({ ...DEFAULT_MONITORING_SETTINGS })).toBe("");
  });
});

describe("changing a monitored item on a server", () => {
  const port = 4361;
  const endpointUrl = `opc.tcp://localhost:${port}`;
  let server: OPCUAServer;
  let model: Model;
  let tmp: string;
  let temperature: any;
  let ids: { temperature: NodeId; name: NodeId };
  const monitor = (nodeId: NodeId, displayName: string) => model.monitor_item({ node: { nodeId, displayName } } as any);
  const change = (nodeId: NodeId, settings: object) => model.modifyMonitoredItem(nodeId.toString(), { ...model.monitoredItemDetails(nodeId.toString())!.settings, ...settings });

  beforeAll(async () => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), "opcua-commander-monitoring-"));
    server = new OPCUAServer({ port });
    await server.initialize();
    const namespace = server.engine.addressSpace!.getOwnNamespace();
    const machine = namespace.addObject({ browseName: "Machine", organizedBy: server.engine.addressSpace!.rootFolder.objects });
    temperature = namespace.addAnalogDataItem({
      componentOf: machine,
      browseName: "Temperature",
      engineeringUnits: standardUnits.degree_celsius,
      engineeringUnitsRange: { low: 0, high: 100 },
      dataType: "Double",
      minimumSamplingInterval: 100,
      value: { dataType: ServerDataType.Double, value: 20 },
    } as any);
    const name = namespace.addVariable({ componentOf: machine, browseName: "Name", dataType: "String", value: { dataType: ServerDataType.String, value: "press" } } as any);
    ids = { temperature: temperature.nodeId as any, name: name.nodeId as any };
    await server.start();
    const c = await makeCertificate(tmp);
    model = new Model();
    await model.initialize(endpointUrl, MessageSecurityMode.None, SecurityPolicy.None, c.certificateFile, c.clientCertificateManager, c.applicationName, c.applicationUri);
    expect((await model.doConnect(endpointUrl, { type: UserTokenType.Anonymous })).ok).toBe(true);
    await monitor(ids.temperature, "Temperature");
    await monitor(ids.name, "Name");
    await until(() => model.monitoredList().length === 2 && model.monitoredList().every((n) => n.lastDataValue), "both values");
  }, 60000);
  afterAll(async () => {
    await model?.disconnect();
    await server?.shutdown();
    fs.rmSync(tmp, { recursive: true, force: true });
  });

  it("applies a deadband: small changes are not reported any more, then are again without it", async () => {
    const values = () => model.monitoredList()[0].lastDataValue.value.value;
    const set = (value: number) => temperature.setValueFromSource({ dataType: ServerDataType.Double, value });
    const result = await change(ids.temperature, { samplingInterval: 100, queueSize: 5, deadbandType: DeadbandType.Absolute, deadbandValue: 5 });
    expect(result).toMatchObject({ ok: true, details: { revised: { queueSize: 5 }, settings: { deadbandValue: 5 }, unit: "°C" } });
    set(40);
    await until(() => values() === 40, "40 reported");
    set(41);
    await sleep(900);
    expect(values()).toBe(40);
    set(50);
    await until(() => values() === 50, "50 reported");
    expect((await change(ids.temperature, { deadbandType: DeadbandType.None })).ok).toBe(true);
    set(51);
    await until(() => values() === 51, "51 reported without the deadband");
  }, 20000);

  it("says why the server refuses, and keeps the settings in use", async () => {
    const refused = await change(ids.name, { samplingInterval: 333, deadbandType: DeadbandType.Absolute, deadbandValue: 1 });
    expect(refused).toEqual({ ok: false, reason: expect.stringMatching(/not a number \(BadFilterNotAllowed\)/) });
    expect(model.monitoredItemDetails(ids.name.toString())!.settings).toEqual(DEFAULT_MONITORING_SETTINGS);
    expect(await model.readMinimumSamplingInterval(ids.temperature.toString())).toBe(100);
  });

  it("stops the values with Disabled, and starts them again", async () => {
    const values = () => model.monitoredList()[0].lastDataValue.value.value;
    expect((await change(ids.temperature, { monitoringMode: MonitoringMode.Disabled })).ok).toBe(true);
    temperature.setValueFromSource({ dataType: ServerDataType.Double, value: 70 });
    await sleep(900);
    expect(values()).toBe(51);
    expect((await change(ids.temperature, { monitoringMode: MonitoringMode.Reporting })).ok).toBe(true);
    await until(() => values() === 70, "70 reported");
  }, 20000);

  it("changes them from the dialog, keyboard only", async () => {
    const screen = headlessScreen(120, 40);
    const dialog = new MonitoringDialog(screen, model);
    const press = presser(screen);
    const shown = () => (screen.render(), screenText(screen));
    dialog.open(ids.temperature.toString());
    expect(shown()).toMatch(/SubscriptionId \d+ +PublishingInterval 1000 ms/);
    await until(() => shown().includes("every 100 ms at best"), "the minimum sampling interval");
    // the first key replaces the text of the field
    for (const c of "abc") press(c);
    expect(shown()).toMatch(/SamplingInterval +abc +.*✖ a number of ms/);
    press("enter"); // nothing is sent while a field is wrong
    expect(shown()).not.toContain("accepted");
    press("C-u", undefined);
    for (const c of "500") press(c);
    for (let i = 0; i < 5; i++) press("down");
    press("right"); // None → Absolute
    press("right"); // → Percent
    press("down"); // DeadbandValue appears
    for (const c of "2") press(c);
    press("enter");
    await until(() => shown().includes("the server accepted the settings"), "accepted");
    expect(model.monitoredItemDetails(ids.temperature.toString())!.settings).toMatchObject({ samplingInterval: 500, deadbandType: DeadbandType.Percent, deadbandValue: 2 });
    expect(shown()).toMatch(/DeadbandValue +2 +2 %/);
    press("escape");
    expect(dialog.isOpen).toBe(false);
    screen.destroy();
  });

  it("keeps the settings when the session is created again", async () => {
    expect((await model.reconnect()).ok).toBe(true);
    await until(() => model.monitoredList().length === 2, "both restored");
    const details = model.monitoredItemDetails(ids.temperature.toString())!;
    expect(details.settings).toMatchObject({ samplingInterval: 500, deadbandType: DeadbandType.Percent });
    expect(details.revised.samplingInterval).toBe(500);
    expect((model.monitoredList().find((n) => n.displayName === "Temperature").monitoredItem.monitoringParameters.filter as any).deadbandValue).toBe(2);
  }, 20000);

  it("moves by item in the list, and p opens the settings of the one under the cursor", async () => {
    const screen = headlessScreen(140, 44);
    const view = new View(model, screen) as any;
    const press = presser(screen);
    const shown = () => (screen.render(), screenText(screen));
    view._refreshMonitoredList();
    expect(shown()).toMatch(/Monitored Items 2 · 1000 ms · \d+ changes/);
    const list = view.monitoredItemsList;
    list.focus();
    expect(list.selected).toBe(0);
    press("down");
    expect(list.selected).toBe(2);
    press("down");
    expect(list.selected).toBe(2);
    press("up");
    expect(list.selected).toBe(0);
    press("down");
    const second = model.monitoredList()[1].displayName;
    press("p");
    expect(shown()).toContain(`Monitored item ${second}`);
    press("escape");
    // the cursor stays on its item when the one above goes
    model.unmonitorNodeId(model.monitoredList()[0].nodeId.toString());
    view._refreshMonitoredList();
    expect(list.selected).toBe(0);
    press("p");
    expect(shown()).toContain(`Monitored item ${second}`);
    press("escape");
    screen.destroy();
  });
});
