process.env.TERM = "ansi";
import fs from "fs";
import os from "os";
import path from "path";
import { describe, it, beforeAll, afterAll, afterEach, expect } from "vitest";
import { OPCUAServer, DataType as ServerDataType } from "node-opcua";
import { MessageSecurityMode, OPCUAClient, SecurityPolicy, UserTokenType } from "node-opcua-client";

import { Model } from "../lib/model/model.js";
import { makeCertificate } from "../lib/make_certificate.js";

const waitFor = async (what: string, test: () => boolean, ms = 10000) => {
  for (const end = Date.now() + ms; !test(); await new Promise((r) => setTimeout(r, 25))) if (Date.now() > end) throw new Error("never: " + what);
};

describe("one subscription for the whole app", () => {
  let server: OPCUAServer;
  let tmp: string;
  let c: Awaited<ReturnType<typeof makeCertificate>>;
  let models: Model[] = [];
  let level: any;
  const port = 4391;
  const endpointUrl = `opc.tcp://localhost:${port}`;
  const subscriptions = () => server.engine.currentSubscriptionCount;

  beforeAll(async () => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), "opcua-commander-subscription-"));
    // room for one subscription only: a second one would be refused
    server = new OPCUAServer({ port, serverCapabilities: { maxSubscriptions: 1, maxSessions: 10 } as any });
    await server.initialize();
    const addressSpace = server.engine.addressSpace!;
    addressSpace.installAlarmsAndConditionsService();
    const namespace = addressSpace.getOwnNamespace();
    const tank = namespace.addObject({
      browseName: "Tank",
      organizedBy: addressSpace.rootFolder.objects,
      eventNotifier: 1,
      eventSourceOf: addressSpace.rootFolder.objects.server,
    });
    level = namespace.addVariable({ componentOf: tank, browseName: "Level", dataType: "Double", value: { dataType: ServerDataType.Double, value: 50 } });
    const alarm = namespace.instantiateExclusiveLimitAlarm("ExclusiveLimitAlarmType", {
      componentOf: tank,
      conditionSource: tank,
      browseName: "LevelAlarm",
      inputNode: level,
      highLimit: 80,
      lowLimit: 10,
    });
    alarm.setEnabledState(true);
    level.setValueFromSource({ dataType: ServerDataType.Double, value: 95 });
    await server.start();
    c = await makeCertificate({ pkiFolder: path.join(tmp, "pki"), silent: true });
  }, 60000);

  afterEach(async () => {
    await Promise.all(models.map((m) => m.disconnect()));
    models = [];
    await waitFor("the server is empty again", () => subscriptions() === 0);
  });

  afterAll(async () => {
    await server?.shutdown();
    await c?.clientCertificateManager.dispose();
    fs.rmSync(tmp, { recursive: true, force: true });
  });

  const connect = async () => {
    const m = new Model();
    models.push(m);
    await m.initialize(endpointUrl, MessageSecurityMode.None, SecurityPolicy.None, c.certificateFile, c.clientCertificateManager, c.applicationName, c.applicationUri);
    expect((await m.doConnect(endpointUrl, { type: UserTokenType.Anonymous })).ok).toBe(true);
    return m;
  };
  const monitorLevel = (m: Model) => m.monitor_item({ node: { nodeId: level.nodeId, displayName: "Level" } } as any);

  it("carries the monitored items, the server view and the alarms, every 1000 ms", async () => {
    const m = await connect();
    await monitorLevel(m);
    const seen = new Set<string>();
    const stop = await m.watchServer((name) => seen.add(name));
    expect(await m.installAlarmMonitoring()).toBe(true);

    await waitFor("a value", () => m.changeCount > 0);
    await waitFor("a server variable", () => seen.size > 0);
    await waitFor("the alarm", () => m.alarms().length === 1);
    expect(subscriptions()).toBe(1);
    expect(m.publishingInterval).toBe(1000);
    await stop();
    expect(subscriptions()).toBe(1);
  });

  it("asks once when several parts need it at the same time", async () => {
    const m = await connect();
    const all = await Promise.all([m.create_subscription(), m.create_subscription(), m.installAlarmMonitoring(), m.installAlarmMonitoring()]);
    expect(all[0]).toBe(all[1]);
    expect(subscriptions()).toBe(1);
    await waitFor("the alarm", () => m.alarms().length === 1);
  });

  it("finds the alarms again on a new session", async () => {
    const m = await connect();
    await m.installAlarmMonitoring();
    await waitFor("the alarm", () => m.alarms().length === 1);
    expect((await m.reconnect()).ok).toBe(true);
    await waitFor("the alarm on the new session", () => m.alarms().length === 1);
    expect(subscriptions()).toBe(1);
  });

  it("goes on without a subscription when the server is full, and gets one when there is room", async () => {
    const other = OPCUAClient.create({ endpointMustExist: false });
    await other.connect(endpointUrl);
    const session = await other.createSession();
    await session.createSubscription2({ requestedPublishingInterval: 1000, requestedLifetimeCount: 6000, requestedMaxKeepAliveCount: 10, publishingEnabled: true });

    const m = await connect();
    expect(m.subscriptionFailure).toBe("BadTooManySubscriptions");
    expect(await m.installAlarmMonitoring()).toBe(false); // it used to stop the app
    await monitorLevel(m);
    expect(m.monitoredItemCount).toBe(0);

    await session.close();
    await other.disconnect();
    await monitorLevel(m);
    expect(m.subscriptionFailure).toBeUndefined();
    await waitFor("a value", () => m.changeCount > 0);
    expect(await m.installAlarmMonitoring()).toBe(true);
    await waitFor("the alarm", () => m.alarms().length === 1);
    expect(subscriptions()).toBe(1);
  });
});
