process.env.TERM = "ansi";
import fs from "fs";
import net from "net";
import os from "os";
import path from "path";
import { describe, it, beforeAll, afterAll, afterEach, expect } from "vitest";
import { OPCUAServer, DataType as ServerDataType } from "node-opcua";
import { MessageSecurityMode, resolveNodeId, SecurityPolicy, UserTokenType } from "node-opcua-client";

import { Model } from "../lib/model/model.js";
import { makeCertificate } from "../lib/make_certificate.js";

const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));
const waitFor = async (what: string, test: () => boolean, ms = 15000) => {
  for (const end = Date.now() + ms; !test(); await pause(25)) if (Date.now() > end) throw new Error("never: " + what);
};

/** a network between the app and the server, that can lose what one side sends, or break */
class Network {
  public loseRequests = false;
  public loseReplies = false;
  private down = false;
  private sockets = new Set<net.Socket>();
  private relay: net.Server;
  constructor(port: number, serverPort: number) {
    this.relay = net.createServer((app) => {
      if (this.down) return void app.destroy();
      const server = net.connect(serverPort, "localhost");
      app.on("data", (data) => this.loseRequests || server.write(data));
      server.on("data", (data) => this.loseReplies || app.write(data));
      const close = () => [app, server].forEach((s) => (s.destroy(), this.sockets.delete(s)));
      for (const s of [app, server]) this.sockets.add(s.on("error", close).on("close", close));
    });
    this.relay.listen(port);
  }
  public break() {
    this.down = true;
    for (const s of [...this.sockets]) s.destroy();
  }
  public repair() {
    this.down = this.loseRequests = this.loseReplies = false;
  }
  public close() {
    this.break();
    this.relay.close();
  }
}

describe("monitored items after a connection loss", () => {
  let server: OPCUAServer;
  let network: Network;
  let tmp: string;
  let c: Awaited<ReturnType<typeof makeCertificate>>;
  let m: Model;
  let timer: NodeJS.Timeout;
  const variables: any[] = [];
  const serverPort = 4393;
  const port = 4394;
  const endpointUrl = `opc.tcp://localhost:${port}`;

  beforeAll(async () => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), "opcua-commander-loss-"));
    server = new OPCUAServer({ port: serverPort });
    await server.initialize();
    const addressSpace = server.engine.addressSpace!;
    for (const browseName of ["A", "B"]) {
      variables.push(
        addressSpace.getOwnNamespace().addVariable({
          organizedBy: addressSpace.rootFolder.objects,
          browseName,
          dataType: "Double",
          value: { dataType: ServerDataType.Double, value: 0 },
        })
      );
    }
    let n = 0;
    timer = setInterval(() => {
      n++;
      for (const v of variables) v.setValueFromSource({ dataType: ServerDataType.Double, value: n });
    }, 200);
    await server.start();
    network = new Network(port, serverPort);
    c = await makeCertificate({ pkiFolder: path.join(tmp, "pki"), silent: true });
  }, 60000);

  afterEach(async () => {
    network.repair();
    await m?.disconnect();
  });

  afterAll(async () => {
    clearInterval(timer);
    network?.close();
    await server?.shutdown();
    await c?.clientCertificateManager.dispose();
    fs.rmSync(tmp, { recursive: true, force: true });
  });

  const connect = async () => {
    m = new Model();
    await m.initialize(endpointUrl, MessageSecurityMode.None, SecurityPolicy.None, c.certificateFile, c.clientCertificateManager, c.applicationName, c.applicationUri);
    expect((await m.doConnect(endpointUrl, { type: UserTokenType.Anonymous })).ok).toBe(true);
  };
  // the DataType and the unit are known: the only request is the one that creates the item
  const monitor = (i: number) =>
    m.monitor_item({ node: { nodeId: variables[i].nodeId, displayName: "V" + i, dataTypeNodeId: resolveNodeId("Double"), eu: {} } } as any);
  const rows = () => m.monitoredItemsListData.map((row) => row[0]);
  const received = (i: number) => m.monitoredItemsListData.find((row) => row[0] === "V" + i)?.[2];
  /** the number of items the server has, the forgotten ones included */
  const onServer = () => server.engine.findSubscription((m as any).subscription.subscriptionId)?.monitoredItemCount;
  const outage = async () => {
    await pause(300);
    network.break();
    await waitFor("the loss is seen", () => m.connectionState.kind === "reconnecting");
  };
  const repair = async () => {
    network.repair();
    await waitFor("the connection is back", () => m.connectionState.kind === "connected");
  };

  it("deletes on the server an item removed while the network was down", async () => {
    await connect();
    await monitor(0);
    await monitor(1);
    await waitFor("both items", () => rows().length === 2 && onServer() === 2);
    network.loseRequests = true;
    m.unmonitorNodeId(variables[0].nodeId.toString());
    await outage();
    await repair();
    await waitFor("one item on the server", () => onServer() === 1);
    expect(rows()).toEqual(["V1"]);
    const before = received(1);
    await waitFor("the other one still changes", () => received(1) !== before);
  }, 40000);

  it("creates again an item whose creation was lost, once", async () => {
    await connect();
    await monitor(0);
    await waitFor("the first item", () => rows().length === 1);
    network.loseReplies = true;
    await monitor(1);
    await outage();
    expect(onServer()).toBe(2); // the server made it, the app does not know
    await repair();
    await waitFor("the second item", () => received(1) !== undefined && received(1) !== "…");
    await waitFor("no item is left over", () => onServer() === 2);
    await pause(1500);
    expect(onServer()).toBe(2);
    expect(rows()).toEqual(["V0", "V1"]);
  }, 40000);

  it("does not create it when the user gave it up meanwhile", async () => {
    await connect();
    await monitor(0);
    await waitFor("the first item", () => rows().length === 1);
    network.loseReplies = true;
    await monitor(1);
    await outage();
    m.unmonitorNodeId(variables[1].nodeId.toString());
    await repair();
    await waitFor("one item on the server", () => onServer() === 1);
    await pause(1500);
    expect(onServer()).toBe(1);
    expect(rows()).toEqual(["V0"]);
  }, 40000);

  it("does not create it either when the user gave it up before the loss was seen", async () => {
    await connect();
    await monitor(0);
    await waitFor("the first item", () => rows().length === 1);
    network.loseReplies = true;
    await monitor(1);
    await waitFor("the server made it", () => onServer() === 2);
    m.unmonitorNodeId(variables[1].nodeId.toString()); // its creation has no answer yet
    await outage();
    await repair();
    await waitFor("one item on the server", () => onServer() === 1);
    await pause(1500);
    expect(onServer()).toBe(1);
    expect(rows()).toEqual(["V0"]);
  }, 40000);

  it("forgets an item given up before the server answered", async () => {
    await connect();
    await monitor(0);
    await waitFor("the first item", () => rows().length === 1);
    await monitor(1);
    m.unmonitorNodeId(variables[1].nodeId.toString());
    await pause(1500);
    expect(onServer()).toBe(1);
    expect(rows()).toEqual(["V0"]);
  }, 40000);
});
