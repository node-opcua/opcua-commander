process.env.TERM = "ansi";
import fs from "fs";
import os from "os";
import path from "path";
import { describe, it, beforeAll, afterAll, expect, vi } from "vitest";
import { OPCUAServer } from "node-opcua";
import { EndpointDescription, MessageSecurityMode, SecurityPolicy, UserTokenType } from "node-opcua-client";

import { Model } from "../lib/model/model.js";
import { makeCertificate } from "../lib/make_certificate.js";
import { buildEndpointReport } from "../lib/model/endpoints.js";
import { EndpointViewer } from "../lib/view/endpoint_viewer.js";
import { headlessScreen } from "./headless_screen.js";

const URI = "http://opcfoundation.org/UA/SecurityPolicy#";
// eslint-disable-next-line no-control-regex
const strip = (s: string) => s.replace(/\{[^}]*\}/g, "").replace(/\x1b\[[0-9;]*m/g, "");
const tick = () => new Promise((resolve) => setTimeout(resolve, 20));

describe("switching endpoint from the endpoint viewer", () => {
  const ep = (policy: string, mode: MessageSecurityMode, securityLevel: number) =>
    new EndpointDescription({
      endpointUrl: "opc.tcp://demo:4840",
      securityMode: mode,
      securityPolicyUri: URI + policy,
      securityLevel,
      server: { applicationUri: "urn:demo", applicationName: { text: "Demo" } },
    });
  const SE = MessageSecurityMode.SignAndEncrypt;
  const report = buildEndpointReport("opc.tcp://demo:4840", [
    ep("None", MessageSecurityMode.None, 1),
    ep("Aes256_Sha256_RsaPss", SE, 207),
    ep("nistP256_MlKem768_AesGcm", SE, 206),
  ]);
  const indexOf = (policy: string) => report.endpoints.findIndex((e) => e.policy.name === policy);

  function setup(reconnectResult: any = { ok: true, restoredMonitoredItems: 2 }) {
    const screen = headlessScreen();
    const model = {
      getConnectionInfo: () => ({ endpointUrl: "opc.tcp://demo:4840", securityMode: MessageSecurityMode.None, securityPolicy: SecurityPolicy.None }),
      getEndpointReport: async () => report,
      reconnect: vi.fn(async () => reconnectResult),
      monitoredItemCount: 2,
      clientCertificates: [],
    };
    const callbacks = { onSwitched: vi.fn(), onSwitchFailed: vi.fn() };
    const viewer = new EndpointViewer(screen, model as any, callbacks);
    const press = (ch: string, name = ch) => screen.program.emit("keypress", ch, { name, full: name, sequence: ch });
    const footer = () => strip((viewer as any).footer?.getContent() ?? "");
    const select = (index: number) => (viewer as any).list.select(index);
    return { screen, model, callbacks, viewer, press, footer, select };
  }

  it("asks before switching, then reconnects to the selected endpoint", async () => {
    const t = setup();
    await t.viewer.open();
    t.select(indexOf("Aes256_Sha256_RsaPss"));
    t.press("enter", "enter");
    expect(t.footer()).toMatch(/Switch to #\d+ SignAndEncrypt · Aes256_Sha256_RsaPss\?/);
    expect(t.footer()).toMatch(/2 monitored items will be created again/);
    expect(t.model.reconnect).not.toHaveBeenCalled();

    t.press("y");
    await tick();
    expect(t.model.reconnect).toHaveBeenCalledWith({ securityMode: SE, securityPolicy: URI + "Aes256_Sha256_RsaPss" });
    expect(t.callbacks.onSwitched).toHaveBeenCalledTimes(1);
    expect(t.viewer.isOpen).toBe(false);
    t.screen.destroy();
  });

  it("cancels with n or Escape without closing the viewer", async () => {
    const t = setup();
    await t.viewer.open();
    t.select(indexOf("Aes256_Sha256_RsaPss"));
    t.press("enter", "enter");
    t.press("n");
    expect(t.footer()).toMatch(/Enter switch to endpoint/);
    t.press("enter", "enter");
    t.press("escape", "escape");
    expect(t.viewer.isOpen).toBe(true);
    t.press("y");
    await tick();
    expect(t.model.reconnect).not.toHaveBeenCalled();
    t.press("escape", "escape");
    expect(t.viewer.isOpen).toBe(false);
    t.screen.destroy();
  });

  it("says why it cannot switch to a post-quantum endpoint or to the current one", async () => {
    const t = setup();
    await t.viewer.open();
    t.select(indexOf("nistP256_MlKem768_AesGcm"));
    t.press("enter", "enter");
    expect(t.footer()).toMatch(/post-quantum: node-opcua has no post-quantum SecureChannel yet/);
    t.press("y");
    await tick();
    expect(t.model.reconnect).not.toHaveBeenCalled();

    t.select(indexOf("None"));
    t.press("enter", "enter");
    expect(t.footer()).toMatch(/already connected to #/);
    t.viewer.close();
    t.screen.destroy();
  });

  it("hands a failed switch to the recovery screen", async () => {
    const failure = { kind: "untrusted-client-certificate", title: "the server does not trust this client" };
    const t = setup({ ok: false, failure });
    await t.viewer.open();
    t.select(indexOf("Aes256_Sha256_RsaPss"));
    t.press("enter", "enter");
    t.press("y");
    await tick();
    expect(t.callbacks.onSwitchFailed).toHaveBeenCalledWith(failure);
    expect(t.callbacks.onSwitched).not.toHaveBeenCalled();
    t.screen.destroy();
  });
});

describe("monitored items across a reconnection", () => {
  let server: OPCUAServer;
  let tmp: string;
  let c: Awaited<ReturnType<typeof makeCertificate>>;
  const port = 4342;
  const endpointUrl = `opc.tcp://localhost:${port}`;

  beforeAll(async () => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), "opcua-commander-switch-"));
    server = new OPCUAServer({ port });
    await server.start();
    c = await makeCertificate({ pkiFolder: path.join(tmp, "pki"), silent: true });
  }, 60000);

  afterAll(async () => {
    await server?.shutdown();
    await c?.clientCertificateManager.dispose();
    fs.rmSync(tmp, { recursive: true, force: true });
  });

  it("creates the monitored items again on the new session, and unmonitors by NodeId", async () => {
    const m = new Model();
    await m.initialize(endpointUrl, MessageSecurityMode.None, SecurityPolicy.None, c.certificateFile, c.clientCertificateManager, c.applicationName, c.applicationUri);
    expect((await m.doConnect(endpointUrl, { type: UserTokenType.Anonymous })).ok).toBe(true);

    const lists: string[][][] = [];
    m.on("monitoredItemListUpdated", (rows: string[][]) => lists.push(rows.map((r) => [...r])));
    const waitForRows = async (n: number) => {
      for (let i = 0; i < 200 && (lists.at(-1)?.length ?? -1) !== n; i++) await tick();
      expect(lists.at(-1)?.length).toBe(n);
    };

    const currentTime = { nodeId: "ns=0;i=2258", displayName: "CurrentTime" };
    const state = { nodeId: "ns=0;i=2259", displayName: "State" };
    await m.monitor_item({ node: { ...currentTime, nodeId: (await m.parseNodeId(currentTime.nodeId)) } } as any);
    await m.monitor_item({ node: { ...state, nodeId: (await m.parseNodeId(state.nodeId)) } } as any);
    await waitForRows(2);
    expect(m.isMonitored("ns=0;i=2258")).toBe(true);
    expect(m.monitoredItemCount).toBe(2);

    const result = await m.reconnect({});
    expect(result).toMatchObject({ ok: true, restoredMonitoredItems: 2 });
    await waitForRows(2);
    expect(lists.at(-1)!.map((r) => r[1]).sort()).toEqual(["ns=0;i=2258", "ns=0;i=2259"]);
    expect(m.monitoredItemCount).toBe(2);

    expect(m.monitoredNodeIdAt(0)).toBeDefined();
    expect(m.unmonitorNodeId("ns=0;i=2258")).toBe(true);
    expect(m.unmonitorNodeId("ns=0;i=2258")).toBe(false);
    await waitForRows(1);
    expect(m.isMonitored("ns=0;i=2258")).toBe(false);
    await m.disconnect();
  }, 30000);
});
