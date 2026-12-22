process.env.TERM = "ansi";
import fs from "fs";
import os from "os";
import path from "path";
import { describe, it, beforeAll, afterAll, expect } from "vitest";
import { OPCUAServer, DataType as ServerDataType } from "node-opcua";
import { ClientAlarm, MessageSecurityMode, SecurityPolicy, UserTokenType } from "node-opcua-client";

import { Model } from "../lib/model/model.js";
import { makeCertificate } from "../lib/make_certificate.js";
import blessed from "blessed";
import { alarmState, alarmStateText, availableAlarmActions, updateAlarmBox } from "../lib/view/alarm_box.js";
import { TextPrompt } from "../lib/view/text_prompt.js";
import { headlessScreen } from "./headless_screen.js";

const waitFor = async (test: () => boolean, ms = 10000) => {
  for (const end = Date.now() + ms; !test() && Date.now() < end; ) await new Promise((r) => setTimeout(r, 50));
};

describe("alarm states and actions", () => {
  const alarm = (fields: Record<string, boolean | undefined>) =>
    ({
      fields: Object.fromEntries(
        Object.entries(fields).map(([k, v]) => [k, v === undefined ? { value: null, id: { value: null } } : { value: String(v), id: { value: v } }])
      ),
    }) as unknown as ClientAlarm;

  it("offers what the state allows", () => {
    const unacked = alarm({ enabledState: true, activeState: true, ackedState: false, confirmedState: false });
    expect(availableAlarmActions(unacked)).toEqual(["acknowledge", "comment"]);
    expect(alarmStateText(alarmState(unacked))).toEqual({ text: "active · UNACKED", color: "light-red" });

    const acked = alarm({ enabledState: true, activeState: false, ackedState: true, confirmedState: false });
    expect(availableAlarmActions(acked)).toEqual(["confirm", "comment"]);
    expect(alarmStateText(alarmState(acked)).text).toBe("inactive · acked · UNCONFIRMED");

    const done = alarm({ enabledState: true, activeState: false, ackedState: true, confirmedState: true });
    expect(availableAlarmActions(done)).toEqual(["comment"]);
    expect(alarmStateText(alarmState(done)).color).toBe("gray");

    // no ConfirmedState: never offers confirm
    expect(availableAlarmActions(alarm({ enabledState: true, activeState: true, ackedState: true, confirmedState: undefined }))).toEqual(["comment"]);
    expect(availableAlarmActions(alarm({ enabledState: false, activeState: true, ackedState: false }))).toEqual([]);
  });

  it("the comment prompt sends what was typed on Enter, and refuses an empty required comment", async () => {
    const screen = headlessScreen();
    const prompt = new TextPrompt(screen);
    const sent: string[] = [];
    prompt.open({ title: "Comment", label: "Comment", required: true, onSubmit: (t) => void sent.push(t) });
    const realEnter = () => screen.program.input.emit("keypress", "\r", { name: "return", sequence: "\r", ctrl: false, meta: false, shift: false });
    realEnter();
    expect(prompt.isOpen).toBe(true); // empty: refused
    for (const ch of "valve closed") screen.program.emit("keypress", ch, { name: ch, full: ch, sequence: ch });
    realEnter();
    expect(prompt.isOpen).toBe(false);
    expect(sent).toEqual(["valve closed"]);
    expect(screen.grabKeys).toBe(false);
    screen.destroy();
  });
});

describe("acknowledge, confirm and comment against a server", () => {
  let server: OPCUAServer;
  let tmp: string;
  let c: Awaited<ReturnType<typeof makeCertificate>>;
  let alarmNodeId = "";
  const port = 4345;
  const endpointUrl = `opc.tcp://localhost:${port}`;

  beforeAll(async () => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), "opcua-commander-alarms-"));
    server = new OPCUAServer({ port });
    await server.initialize();
    const addressSpace = server.engine.addressSpace!;
    addressSpace.installAlarmsAndConditionsService(); // ConditionRefresh, Acknowledge, Confirm, AddComment
    const namespace = addressSpace.getOwnNamespace();
    const tank = namespace.addObject({
      browseName: "Tank",
      organizedBy: addressSpace.rootFolder.objects,
      eventNotifier: 1,
      eventSourceOf: addressSpace.rootFolder.objects.server,
    });
    const level = namespace.addVariable({ componentOf: tank, browseName: "Level", dataType: "Double", value: { dataType: ServerDataType.Double, value: 50 } });
    const alarm = namespace.instantiateExclusiveLimitAlarm("ExclusiveLimitAlarmType", {
      componentOf: tank,
      conditionSource: tank,
      browseName: "LevelAlarm",
      inputNode: level,
      highLimit: 80,
      lowLimit: 10,
      optionals: ["ConfirmedState", "Confirm"],
    });
    alarm.setEnabledState(true);
    alarmNodeId = alarm.nodeId.toString();
    level.setValueFromSource({ dataType: ServerDataType.Double, value: 95 }); // above highLimit: the alarm is active
    await server.start();
    c = await makeCertificate({ pkiFolder: path.join(tmp, "pki"), silent: true });
  }, 60000);

  afterAll(async () => {
    await server?.shutdown();
    await c?.clientCertificateManager.dispose();
    fs.rmSync(tmp, { recursive: true, force: true });
  });

  it("receives the alarm, then acknowledges, confirms and comments it", async () => {
    const m = new Model();
    await m.initialize(endpointUrl, MessageSecurityMode.None, SecurityPolicy.None, c.certificateFile, c.clientCertificateManager, c.applicationName, c.applicationUri);
    expect((await m.doConnect(endpointUrl, { type: UserTokenType.Anonymous })).ok).toBe(true);
    await m.installAlarmMonitoring();

    const find = () => m.alarms().find((a) => a.conditionId.toString() === alarmNodeId);
    await waitFor(() => !!find());
    let alarm = find()!;
    expect(alarm).toBeDefined();
    expect(alarmState(alarm)).toMatchObject({ enabled: true, active: true, hasAck: true, acked: false, hasConfirm: true });
    expect(availableAlarmActions(alarm)).toEqual(["acknowledge", "comment"]);

    // the panel: one row per alarm, names resolved, the state in words
    const screen = headlessScreen(160, 30);
    const table = blessed.listtable({ parent: screen, width: 150, height: 10, tags: true, keys: true, border: "line", align: "left" } as any) as any;
    const rows = await updateAlarmBox(m.alarms(), table, m);
    expect(rows).toHaveLength(1);
    // blessed tags and the namespace colour codes
    const line = table.ritems[1].replace(/\{[^}]*\}/g, "").replace(/\x1b\[[0-9;]*m/g, "");
    expect(line).toMatch(/ExclusiveLimitAlarmType\s+LevelAlarm\s+(1:)?Tank\s+Condition is 95/);
    expect(line).toContain("active · UNACKED");
    expect(line).not.toContain("locale=null");
    screen.destroy();

    expect((await m.alarmAction(alarm, "acknowledge", "seen")).name).toBe("Good");
    await waitFor(() => alarmState(find()!).acked);
    alarm = find()!;
    expect(availableAlarmActions(alarm)).toEqual(["confirm", "comment"]);
    // acknowledging twice is refused by the server, and the status says why
    expect((await m.alarmAction(alarm, "acknowledge", "again")).name).toBe("BadConditionBranchAlreadyAcked");

    expect((await m.alarmAction(alarm, "confirm", "valve closed")).name).toBe("Good");
    await waitFor(() => alarmState(find()!).confirmed);
    alarm = find()!;
    expect((alarm.fields as any).comment.value.text).toBe("valve closed");

    expect((await m.alarmAction(alarm, "comment", "follow-up booked")).name).toBe("Good");
    await waitFor(() => (find()!.fields as any).comment.value.text === "follow-up booked");
    expect((find()!.fields as any).comment.value.text).toBe("follow-up booked");
    await m.disconnect();
  }, 30000);
});
