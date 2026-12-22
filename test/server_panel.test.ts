process.env.TERM = "ansi";
import fs from "fs";
import os from "os";
import path from "path";
import { describe, it, beforeAll, afterAll, expect } from "vitest";
import { OPCUAServer } from "node-opcua";
import { MessageSecurityMode, NodeId, ServerState, SecurityPolicy, UserTokenType, VariableIds, resolveNodeId } from "node-opcua-client";

import { Model } from "../lib/model/model.js";
import { makeCertificate } from "../lib/make_certificate.js";
import type { ServerSnapshot } from "../lib/model/server_info.js";
import { colorNamespace, NAMESPACE_PALETTE, sharesColorWith } from "../lib/view/namespace_colors.js";
import { NamespaceTable, namespaceTableLines, truncateMiddle } from "../lib/view/namespace_table.js";
import {
  columnsFor,
  groupDigits,
  layoutServerPanel,
  profileName,
  ServerPanel,
  serverPanelSections,
  splitInOrder,
  uptime,
} from "../lib/view/server_panel.js";
import { headlessScreen } from "./headless_screen.js";

const waitFor = async (test: () => boolean, ms = 10000) => {
  for (const end = Date.now() + ms; !test() && Date.now() < end; ) await new Promise((r) => setTimeout(r, 50));
};
const plain = (s: string) => s.replace(/\x1b\[[0-9;]*m/g, "").replace(/\{[^}]*\}/g, "");

const client = {
  user: "Anonymous",
  subscriptions: 1,
  monitoredItems: 312,
  transactionCount: 1284,
  sentBytes: 2000,
  receivedBytes: 50000,
  tokenRenewalCount: 0,
  reconnectionCount: 0,
};

function snapshot(values: ServerSnapshot["values"] = {}): ServerSnapshot {
  const start = new Date("2026-12-21T21:09:43Z");
  return {
    values: {
      status: { state: ServerState.Running, startTime: start, currentTime: new Date(start.getTime() + 63_120_000), secondsTillShutdown: 0, buildInfo: { productName: "Demo", softwareVersion: "1.0" } },
      serviceLevel: 255,
      diagnosticsEnabled: true,
      diagnostics: {
        currentSessionCount: 2,
        cumulatedSessionCount: 24,
        sessionTimeoutCount: 1,
        sessionAbortCount: 0,
        currentSubscriptionCount: 1,
        cumulatedSubscriptionCount: 22,
        rejectedRequestsCount: 3,
        securityRejectedRequestsCount: 0,
        rejectedSessionCount: 0,
        securityRejectedSessionCount: 0,
        serverViewCount: 0,
        publishingIntervalCount: 0,
      },
      maxSessions: 100,
      maxSubscriptions: 250,
      maxNodesPerRead: 1000,
      maxMonitoredItems: 0,
      profiles: ["http://opcfoundation.org/UA-Profile/Server/StandardUA2017", "http://opcfoundation.org/UA-Profile/External/Machinery/InfoModel"],
      locales: ["en-EN", "fr-FR"],
      ...values,
    },
    roundTripMs: 38,
    clockOffsetMs: 200,
    readAt: new Date(),
  };
}

describe("namespace colours", () => {
  it("keeps the 13 basic colours first, then gives up to 26 namespaces their own colour", () => {
    expect(colorNamespace(0, "x")).toBe("\x1b[38;5;7mx\x1b[39m");
    expect(colorNamespace(13, "x")).toBe("\x1b[38;5;208mx\x1b[39m");
    expect(new Set(NAMESPACE_PALETTE).size).toBe(NAMESPACE_PALETTE.length);
    expect(NAMESPACE_PALETTE.length).toBe(26);
    expect(sharesColorWith(17)).toBeUndefined();
    expect(sharesColorWith(27)).toBe(1);
  });

  it("lays out the namespace table, with version columns only when wide", () => {
    const namespaces = [
      { index: 0, uri: "http://opcfoundation.org/UA/", version: "1.05.03", publicationDate: new Date("2023-12-15T00:00:00Z") },
      { index: 1, uri: "urn:server" },
      { index: 27, uri: "http://example.com/{braces}/" },
    ];
    const wide = namespaceTableLines(namespaces, 100);
    expect(plain(wide.header)).toMatch(/ns\s+colour\s+URI\s+version\s+published/);
    expect(plain(wide.rows[0])).toMatch(/^\s+0\s+██ ns0\s+http:\/\/opcfoundation.org\/UA\/\s+1\.05\.03\s+2023-12-15$/);
    expect(plain(wide.rows[1])).toContain("(server)");
    expect(wide.rows[2]).toContain("{open}braces{close}"); // server text is escaped
    expect(plain(wide.rows[2])).toContain("≡ns1");
    expect(wide.rows[0]).toContain("\x1b[38;5;7m██ ns0");
    expect(plain(namespaceTableLines(namespaces, 60).header)).not.toContain("version");
    expect(truncateMiddle("http://opcfoundation.org/UA/Machinery/Jobs/", 20)).toBe("http://opc…ery/Jobs/");
  });
});

describe("server panel layout", () => {
  it("formats numbers, durations and profiles", () => {
    expect(groupDigits(125000000)).toBe("125 000 000");
    expect(uptime(63_120_000)).toBe("17h 32m");
    expect(uptime(3 * 86400_000 + 4 * 3600_000)).toBe("3d 4h");
    expect(profileName("http://opcfoundation.org/UA-Profile/Server/StandardUA2017")).toBe("StandardUA2017");
    expect(profileName("http://opcfoundation.org/UA-Profile/External/Machinery/InfoModel")).toBe("External/Machinery/InfoModel");
  });

  it("splits sections into columns so the tallest is as short as can be", () => {
    expect(splitInOrder(["a", "b", "c", "d"], [10, 10, 10, 10], 2)).toEqual([["a", "b"], ["c", "d"]]);
    expect(splitInOrder(["a", "b", "c"], [5, 30, 5], 3)).toEqual([["a"], ["b"], ["c"]]);
    expect(splitInOrder(["a", "b", "c"], [5, 5, 5], 1)).toEqual([["a", "b", "c"]]);
  });

  it("shows more detail as the width grows, and marks what needs attention", () => {
    const sections = serverPanelSections({ snapshot: snapshot(), live: {}, client });
    expect(columnsFor(60)).toBe(1);
    expect(columnsFor(100)).toBe(2);
    expect(columnsFor(150)).toBe(3);

    const narrow = layoutServerPanel(sections, 60, 1);
    const narrowText = plain(narrow.lines.join("\n"));
    expect(narrowText).toMatch(/SERVERSTATUS/);
    expect(narrowText).toMatch(/State\s+Running/);
    expect(narrowText).toMatch(/\(Uptime\)\s+17h 32m/);
    expect(narrowText).toMatch(/CurrentSessionCount\s+2 of 100 ▸/);
    expect(narrowText).toMatch(/CurrentTime\s+\d\d:\d\d:\d\d/);
    expect(narrowText).toMatch(/\(ClockOffset\)\s+\+0\.2 s/);
    expect(narrowText).not.toContain("OPERATIONLIMITS");
    expect(narrow.hidden).toBeGreaterThan(10);

    const wide = layoutServerPanel(sections, 150, 3);
    const wideText = plain(wide.lines.join("\n"));
    expect(wideText).toContain("│");
    expect(wideText).toMatch(/MaxMonitoredItems\s+no limit/);
    expect(wideText).toMatch(/MaxNodesPerRead\s+1 000/);
    expect(wideText).toContain("External/Machinery/InfoModel");
    expect(wideText).toMatch(/LocaleIdArray\s+en-EN · fr-FR/);
    for (const title of ["SERVERSTATUS", "SERVERDIAGNOSTICSSUMMARY", "SERVERCAPABILITIES", "OPERATIONLIMITS", "BUILDINFO", "(THIS CLIENT)"]) expect(wideText).toContain(title);
    expect(wide.hidden).toBe(0);

    // the selected field is shown in inverse, and has its variable
    const selected = layoutServerPanel(sections, 60, 1, 0);
    expect(selected.lines.join("\n")).toContain("{inverse}");
    expect(selected.selectable[0].field.nodeId?.toString()).toBe(resolveNodeId(VariableIds.Server_ServerStatus_State).toString());

    // a rise of rejected requests since the panel opened, a stopped server, a skewed clock
    const alarming = serverPanelSections({
      snapshot: { ...snapshot(), clockOffsetMs: -5000 },
      live: {
        status: { ...snapshot().values.status, state: ServerState.Shutdown, secondsTillShutdown: 30, shutdownReason: { text: "update" } },
        diagnostics: { ...snapshot().values.diagnostics, rejectedRequestsCount: 5, securityRejectedRequestsCount: 1 },
        serviceLevel: 120,
      },
      client,
      baseline: { rejectedRequestsCount: 3, securityRejectedRequestsCount: 0, rejectedSessionCount: 0, securityRejectedSessionCount: 0 },
    });
    const lines = layoutServerPanel(alarming, 60, 1).lines.join("\n");
    expect(lines).toContain("{red-fg}Shutdown{/red-fg}");
    expect(plain(lines)).toMatch(/SecondsTillShutdown\s+30/);
    expect(plain(lines)).toMatch(/ShutdownReason\s+update/);
    expect(lines).toContain("{yellow-fg}5 ▲{/yellow-fg}");
    expect(lines).toContain("{red-fg}1 ▲{/red-fg}"); // security rejections show at every detail level once they rise
    expect(lines).toContain("{#ff9900-fg}120");
    expect(plain(lines)).toContain("degraded");
    expect(plain(lines)).toContain("−5.0 s");

    const off = serverPanelSections({ snapshot: snapshot({ diagnosticsEnabled: false }), live: {}, client });
    expect(plain(layoutServerPanel(off, 60, 1).lines.join("\n"))).toMatch(/EnabledFlag\s+false/);
  });
});

describe("against a server", () => {
  let server: OPCUAServer;
  let tmp: string;
  let c: Awaited<ReturnType<typeof makeCertificate>>;
  let m: Model;
  const port = 4347;
  const endpointUrl = `opc.tcp://localhost:${port}`;

  beforeAll(async () => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), "opcua-commander-server-panel-"));
    server = new OPCUAServer({ port, serverCapabilities: { maxSessions: 42 } as any });
    await server.start();
    c = await makeCertificate({ pkiFolder: path.join(tmp, "pki"), silent: true });
    m = new Model();
    await m.initialize(endpointUrl, MessageSecurityMode.None, SecurityPolicy.None, c.certificateFile, c.clientCertificateManager, c.applicationName, c.applicationUri);
    expect((await m.doConnect(endpointUrl, { type: UserTokenType.Anonymous })).ok).toBe(true);
  }, 60000);

  afterAll(async () => {
    await m?.disconnect();
    await server?.shutdown();
    await c?.clientCertificateManager.dispose();
    fs.rmSync(tmp, { recursive: true, force: true });
  });

  it("reads the namespace table with the metadata of the standard namespace", async () => {
    const namespaces = await m.readNamespaces();
    expect(namespaces[0]).toMatchObject({ index: 0, uri: "http://opcfoundation.org/UA/" });
    expect(namespaces[0].version).toMatch(/^1\.0/);
    expect(namespaces[0].metadataNodeId).toBeInstanceOf(NodeId);
    expect(namespaces[1].uri).toBe(server.engine.addressSpace!.getOwnNamespace().namespaceUri);
  });

  it("reads the server snapshot in one request, and follows the live values", async () => {
    const snap = (await m.readServerSnapshot())!;
    expect(snap.values.status.state).toBe(ServerState.Running);
    expect(snap.values.maxSessions).toBe(42);
    expect(typeof snap.values.maxNodesPerRead).toBe("number");
    expect(snap.roundTripMs).toBeGreaterThanOrEqual(0);
    expect(Math.abs(snap.clockOffsetMs!)).toBeLessThan(2000);

    const seen = new Set<string>();
    const stop = await m.watchServer((name) => seen.add(name));
    await waitFor(() => seen.has("status") && seen.has("diagnostics"));
    await stop();
    expect([...seen]).toEqual(expect.arrayContaining(["status", "serviceLevel", "diagnostics"]));
  });

  it("the panel opens, follows the server, changes detail with + / -, and Enter goes to the variable", async () => {
    const screen = headlessScreen(60, 40);
    const went: NodeId[] = [];
    const panel = new ServerPanel(screen, screen, { top: 0, left: 0, width: "100%", height: "100%" }, m, (n) => went.push(n));
    panel.mode = "docked"; // the whole test screen, and Enter on a variable keeps the view open
    const key = (ch: string, name = ch) => screen.program.emit("keypress", ch, { name, full: name, sequence: ch, ctrl: false, meta: false, shift: false });
    await panel.open();
    expect(panel.detail).toBe(1);
    expect(panel.text).toMatch(/State\s+Running/);
    expect(panel.text).toMatch(/CurrentSessionCount\s+1 of 42/);
    expect(panel.text).not.toContain("OPERATIONLIMITS");
    const clock = () => panel.text.match(/CurrentTime\s+(\S+)/)?.[1];
    const first = clock();
    await waitFor(() => clock() !== first, 4000);
    expect(clock()).not.toBe(first); // live

    key("+");
    expect(panel.detail).toBe(2);
    expect(panel.text).toMatch(/MaxSessions\s+42/);
    key("-");
    key("-");
    expect(panel.detail).toBe(1);

    key("down", "down");
    key("g");
    expect(went.map((n) => n.toString())).toEqual([resolveNodeId(VariableIds.Server_ServiceLevel).toString()]);
    expect(panel.isOpen).toBe(true);
    await panel.close();
    screen.destroy();
  }, 30000);

  it("the namespace table opens on the real table, and Enter goes to the metadata object", async () => {
    const screen = headlessScreen(130, 40);
    const went: NodeId[] = [];
    const table = new NamespaceTable(screen, () => m.readNamespaces(), (n) => went.push(n));
    await table.open();
    expect(screen.grabKeys).toBe(true);
    const rows = ((table as any).list.ritems as string[]).map(plain);
    expect(rows[0]).toMatch(/0\s+██ ns0\s+http:\/\/opcfoundation.org\/UA\//);
    expect(table.selected?.index).toBe(0);
    screen.program.input.emit("keypress", "\r", { name: "return", sequence: "\r", ctrl: false, meta: false, shift: false });
    expect(went).toHaveLength(1);
    expect(table.isOpen).toBe(false);
    expect(screen.grabKeys).toBe(false);
    screen.destroy();
  });
});
