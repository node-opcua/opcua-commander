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

describe("a server that refuses a subscription, or gets a new session", () => {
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
    // room for the two subscriptions of the app: monitored items, and alarms
    server = new OPCUAServer({ port, serverCapabilities: { maxSubscriptions: 2, maxSessions: 10 } as any });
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

  /** another client that holds `count` subscriptions of the server */
  const hold = async (count: number) => {
    const other = OPCUAClient.create({ endpointMustExist: false });
    await other.connect(endpointUrl);
    const session = await other.createSession();
    for (let i = 0; i < count; i++) {
      await session.createSubscription2({ requestedPublishingInterval: 1000, requestedLifetimeCount: 6000, requestedMaxKeepAliveCount: 10, publishingEnabled: true });
    }
    return async () => {
      await session.close();
      await other.disconnect();
    };
  };

  it("says why a monitored item has no subscription, and asks again at the next one", async () => {
    const release = await hold(2);
    const m = await connect();
    expect(m.subscriptionFailure).toBe("BadTooManySubscriptions");
    await monitorLevel(m);
    expect(m.monitoredItemCount).toBe(0);

    await release();
    await monitorLevel(m);
    expect(m.subscriptionFailure).toBeUndefined();
    await waitFor("a value", () => m.changeCount > 0);
  });

  it("says why there are no alarms, and asks again at the next call", async () => {
    const release = await hold(1);
    const m = await connect(); // takes the last one
    expect(m.subscriptionFailure).toBeUndefined();
    expect(await m.installAlarmMonitoring()).toBe(false); // it used to stop the app
    expect(m.alarmsFailure).toBe("BadTooManySubscriptions");

    await release();
    expect(await m.installAlarmMonitoring()).toBe(true);
    expect(m.alarmsFailure).toBeUndefined();
    await waitFor("the alarm", () => m.alarms().length === 1);
  });

  it("asks once when several parts need a subscription at the same time", async () => {
    const m = await connect();
    await Promise.all([m.create_subscription(), m.create_subscription(), m.installAlarmMonitoring(), m.installAlarmMonitoring()]);
    expect(subscriptions()).toBe(2);
    await waitFor("the alarm", () => m.alarms().length === 1);
  });

  it("follows the alarms again on a new session", async () => {
    const m = await connect();
    await m.installAlarmMonitoring();
    await waitFor("the alarm", () => m.alarms().length === 1);
    let changes = 0;
    m.on("alarmChanged", () => changes++);
    expect((await m.reconnect()).ok).toBe(true);
    await waitFor("the alarm on the new session", () => m.alarms().length === 1 && changes > 1);
    expect(subscriptions()).toBe(2);
  });

  it("does not follow the alarms on a new session when nobody asked for them", async () => {
    const m = await connect();
    expect((await m.reconnect()).ok).toBe(true);
    expect(subscriptions()).toBe(1);
  });
});
