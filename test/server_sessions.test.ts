process.env.TERM = "ansi";
import fs from "fs";
import os from "os";
import path from "path";
import { describe, it, beforeAll, afterAll, expect } from "vitest";
import { OPCUAServer } from "node-opcua";
import {
  AttributeIds,
  ClientSession,
  ClientSubscription,
  MessageSecurityMode,
  OPCUAClient,
  SecurityPolicy,
  TimestampsToReturn,
  UserTokenType,
} from "node-opcua-client";

import { Model } from "../lib/model/model.js";
import { makeCertificate } from "../lib/make_certificate.js";
import type { SessionsDiagnostics } from "../lib/model/server_info.js";
import { ServerPanel } from "../lib/view/server_panel.js";
import {
  camelWords,
  renderTable,
  sessionPage,
  sessionsPage,
  sessionStatus,
  subscriptionPage,
  subscriptionsPage,
  subscriptionStatus,
  wrapName,
} from "../lib/view/server_pages.js";
import { layoutServerPanel } from "../lib/view/panel_layout.js";
import { headlessScreen } from "./headless_screen.js";

const waitFor = async (test: () => boolean, ms = 10000) => {
  for (const end = Date.now() + ms; !test() && Date.now() < end; ) await new Promise((r) => setTimeout(r, 50));
};
const plain = (s: string) => s.replace(/\x1b\[[0-9;]*m/g, "").replace(/\{[^}]*\}/g, "");

describe("derived states and OPC UA headers", () => {
  const now = new Date("2026-12-22T15:00:00Z");
  const session = (ageMs: number, extra: object = {}) => ({
    actualSessionTimeout: 60000,
    clientLastContactTime: new Date(now.getTime() - ageMs),
    currentSubscriptionsCount: 1,
    currentPublishRequestsInQueue: 2,
    ...extra,
  });

  it("works out the state of a session from its last contact and its publish queue", () => {
    expect(sessionStatus(session(1000), now).text).toBe("active");
    expect(sessionStatus(session(35000), now).text).toBe("idle");
    expect(sessionStatus(session(55000), now).text).toBe("timing out");
    expect(sessionStatus(session(1000, { currentPublishRequestsInQueue: 0 }), now).text).toBe("no publish requests");
    expect(sessionStatus(session(1000, { currentSubscriptionsCount: 0, currentPublishRequestsInQueue: 0 }), now).text).toBe("active");
  });

  it("works out the state of a subscription from its lifetime counter and its losses", () => {
    const sub = { publishingEnabled: true, currentLifetimeCount: 0, maxLifetimeCount: 100, monitoringQueueOverflowCount: 0, discardedMessageCount: 0 };
    expect(subscriptionStatus(sub).text).toBe("ok");
    expect(subscriptionStatus({ ...sub, currentLifetimeCount: 3 }).text).toBe("late");
    expect(subscriptionStatus({ ...sub, currentLifetimeCount: 60 }).text).toBe("expiring");
    expect(subscriptionStatus({ ...sub, publishingEnabled: false }).text).toBe("disabled");
    expect(subscriptionStatus({ ...sub, monitoringQueueOverflowCount: 5 }, sub).text).toBe("losing data");
    expect(subscriptionStatus({ ...sub, monitoringQueueOverflowCount: 5 }, { ...sub, monitoringQueueOverflowCount: 5 }).text).toBe("ok");
  });

  it("keeps the exact OPC UA names in table headers, wrapped between their words", () => {
    expect(camelWords("CurrentPublishRequestsInQueue")).toEqual(["Current", "Publish", "Requests", "In", "Queue"]);
    expect(camelWords("(Status)")).toEqual(["(Status)"]);
    expect(wrapName("CurrentPublishRequestsInQueue", 8)).toEqual(["Current", "Publish", "Requests", "InQueue"]);
    const table = renderTable(
      [{ title: "SessionName" }, { title: "CurrentSubscriptionsCount", align: "right" }],
      [{ cells: ["a", "1"] }, { cells: ["b", "2"] }],
      80,
      1
    );
    // each header on as many lines as it needs, ending on the line above the rows
    const header = table.lines.slice(0, -2).map(plain);
    expect(header.at(-1)).toMatch(/^SessionName\s+Count$/);
    expect(header.join(" ")).toMatch(/Current.*Subscriptions/);
    expect(table.lines.at(-1)).toContain("{selection-bg}");
    expect(table.items.map((i) => i.line)).toEqual([table.lines.length - 2, table.lines.length - 1]);
  });
});

describe("who is connected, against a server", () => {
  let server: OPCUAServer;
  let tmp: string;
  let c: Awaited<ReturnType<typeof makeCertificate>>;
  let m: Model;
  let other: OPCUAClient;
  let otherSession: ClientSession;
  let otherSubscription: ClientSubscription;
  let idle: OPCUAClient;
  let idleSession: ClientSession;
  const port = 4348;
  const endpointUrl = `opc.tcp://localhost:${port}`;

  beforeAll(async () => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), "opcua-commander-sessions-"));
    server = new OPCUAServer({ port });
    await server.start();
    c = await makeCertificate({ pkiFolder: path.join(tmp, "pki"), silent: true });
    m = new Model();
    await m.initialize(endpointUrl, MessageSecurityMode.None, SecurityPolicy.None, c.certificateFile, c.clientCertificateManager, c.applicationName, c.applicationUri);
    expect((await m.doConnect(endpointUrl, { type: UserTokenType.Anonymous })).ok).toBe(true);

    // another client with a subscription of 3 monitored items, and an idle one
    // the session name is the client name and a counter: "OtherClient1"
    other = OPCUAClient.create({ applicationName: "OtherApp", clientName: "OtherClient", endpointMustExist: false, clientCertificateManager: c.clientCertificateManager });
    await other.connect(endpointUrl);
    otherSession = await other.createSession();
    otherSubscription = await otherSession.createSubscription2({ requestedPublishingInterval: 200, publishingEnabled: true, maxNotificationsPerPublish: 10, priority: 3 });
    for (const i of [2258, 2259, 2256]) {
      await otherSubscription.monitor({ nodeId: `ns=0;i=${i}`, attributeId: AttributeIds.Value }, { samplingInterval: 200, queueSize: 1 }, TimestampsToReturn.Both);
    }
    idle = OPCUAClient.create({ applicationName: "IdleApp", clientName: "Idle", endpointMustExist: false, clientCertificateManager: c.clientCertificateManager });
    await idle.connect(endpointUrl);
    idleSession = await idle.createSession();
  }, 60000);

  afterAll(async () => {
    await otherSession?.close().catch(() => undefined);
    await other?.disconnect();
    await idleSession?.close().catch(() => undefined);
    await idle?.disconnect();
    await m?.disconnect();
    await server?.shutdown();
    await c?.clientCertificateManager.dispose();
    fs.rmSync(tmp, { recursive: true, force: true });
  });

  /** the diagnostics, once the other client's 3 monitored items show in them (the server updates its counters as it goes) */
  async function diagnostics(): Promise<SessionsDiagnostics> {
    let diag = (await m.readSessionsDiagnostics())!;
    for (let i = 0; i < 40; i++) {
      const otherRow = diag.sessions.ok ? diag.sessions.value.find((s) => String(s.sessionName).startsWith("OtherClient")) : undefined;
      if (Number(otherRow?.currentMonitoredItemsCount) === 3) break;
      await new Promise((r) => setTimeout(r, 100));
      diag = (await m.readSessionsDiagnostics())!;
    }
    return diag;
  }
  const ourId = () => m.clientStatistics().sessionId;
  const otherId = () => otherSession.sessionId.toString();

  it("lists every session, this client first, with what each does", async () => {
    const diag = await diagnostics();
    expect(diag.sessions.ok).toBe(true);
    const page = sessionsPage(diag, ourId(), 200, 0);
    expect(page.title).toBe("SessionDiagnosticsArray (3)");
    const text = page.lines.map(plain);
    const rows = text.filter((l) => /OPCUA-COMMANDER|OtherApp|IdleApp/.test(l));
    expect(rows).toHaveLength(3);
    expect(rows[0]).toMatch(/^●/); // this client first
    expect(text.find((l) => l.includes("OtherClient"))).toMatch(/OtherApp.*active\s+1\s+3\s+\d+/);
    expect(text.find((l) => l.includes("IdleApp"))).toMatch(/—\s+active\s+0\s+0/); // no contact since it was created
    expect(text.join("\n")).toContain("Current");
    expect(page.items[1].drill).toEqual({ kind: "session", sessionId: expect.any(String) });
    // without a secure session, the server keeps the users to itself: the page says why and what to do
    expect(diag.security.ok).toBe(false);
    expect(text.join("\n")).toMatch(/SessionSecurityDiagnosticsArray \(BadSecurityModeInsufficient\): the users, security modes and certificates stay hidden/);
    expect(text.join("\n")).toMatch(/Needs a SignAndEncrypt session: \[e\] endpoints, and an admin user: \[i\] switch user\./);
  });

  it("shows one session and its subscriptions, in the SessionDiagnostics names", async () => {
    const diag = await diagnostics();
    const page = sessionPage(diag, otherId(), ourId());
    const text = plain(layoutServerPanel(page.sections, 160, 3).lines.join("\n"));
    expect(text).toMatch(/SESSIONDIAGNOSTICS/);
    expect(text).toMatch(/SessionName\s+OtherClient1/);
    expect(text).toMatch(/ApplicationName\s+OtherApp/);
    expect(text).toMatch(/CurrentSubscriptionsCount\s+1 ▸/);
    expect(text).toMatch(/CurrentMonitoredItemsCount\s+3/);
    expect(text).toMatch(/CreateMonitoredItemsCount\s+3/);
    expect(text).toMatch(/\(Status\)\s+active/);
    // the status of the read that failed is in the title, what to do under it
    expect(text).toContain("SESSIONSECURITYDIAGNOSTICS");
    expect(text).toContain("(BadSecurityModeInsufficient)"); // whole: after the title, or under it when the column is narrow
    expect(text).toMatch(/Needs a SignAndEncrypt session: \[e\] endpoints,/);

    const subs = subscriptionsPage(diag, otherId(), ourId(), 200, 0);
    expect(subs.title).toBe("OtherClient1 › SubscriptionDiagnosticsArray (1)");
    const row = subs.lines.map(plain).find((l) => l.includes("OtherClient"))!;
    expect(row).toMatch(/200 ms\s+3\s+\d+\s+\d+\s+\d+\s+\d+\s+3/); // interval, priority, keep-alive, lifetime, items
    expect(row).toMatch(/\bok\s*$/);

    const id = (subs.items[0].drill as any).subscriptionId;
    const sub = plain(layoutServerPanel(subscriptionPage(diag, id).sections, 160, 3).lines.join("\n"));
    expect(sub).toMatch(/PublishingInterval\s+200 ms/);
    expect(sub).toMatch(/Priority\s+3/);
    expect(sub).toMatch(/MonitoredItemCount\s+3/);
    expect(sub).toMatch(/SessionId\s+OtherClient1 ▸/);
  });

  it("every page fits the box at every width: no line wrapped, the label on one line", async () => {
    const diag = await diagnostics();
    const otherSubscription = (diag.subscriptions as any).value.find((s: any) => s.sessionId.toString() === otherId());
    const pages: any[] = [
      { kind: "overview" },
      { kind: "sessions" },
      { kind: "session", sessionId: otherId() },
      { kind: "session", sessionId: ourId()! },
      { kind: "subscriptions" },
      { kind: "subscription", subscriptionId: Number(otherSubscription.subscriptionId) },
      { kind: "certificate", sessionId: otherId() },
      { kind: "rejected" },
      { kind: "limits" },
      { kind: "profiles" },
    ];
    for (const width of [50, 60, 80, 100, 125, 136, 150, 200]) {
      const screen = headlessScreen(width, 50);
      const panel = new ServerPanel(screen, screen, { top: 0, left: 0, width: "100%", height: "100%" }, m, () => {});
      await panel.open();
      for (const page of pages) {
        if (page.kind !== "overview") await panel.openPage(page);
        const box = (panel as any).box;
        const lines = (panel as any).lines as string[];
        expect(box._clines.length, `${page.kind} at ${width} columns: a line wraps`).toBe(lines.length);
        expect(box._label._clines.length, `${page.kind} at ${width} columns: the label wraps`).toBe(1);
        expect(box._label.getText().length, `${page.kind} at ${width} columns: the label is too wide`).toBeLessThanOrEqual((box.width as number) - 2);
        if (page.kind !== "overview") await panel.back();
      }
      await panel.close();
      screen.destroy();
    }
  }, 60000);

  it("the server view: popup, Enter into the sessions, a session, its subscriptions, Backspace, dock", async () => {
    const screen = headlessScreen(200, 50);
    const panel = new ServerPanel(screen, screen, { top: 0, left: 0, width: "100%", height: "100%" }, m, () => {});
    const key = (name: string) => screen.program.emit("keypress", name.length === 1 ? name : undefined, { name, full: name, sequence: name, ctrl: false, meta: false, shift: false });
    const enter = () => screen.program.input.emit("keypress", "\r", { name: "return", sequence: "\r", ctrl: false, meta: false, shift: false });
    /** move the selection to the line that matches */
    const select = (pattern: RegExp) => {
      const p = panel as any;
      const index = p.items.findIndex((i: any) => pattern.test(plain(p.lines[i.line])));
      expect(index, `no selectable line matches ${pattern}`).toBeGreaterThanOrEqual(0);
      key("home");
      for (let i = 0; i < index; i++) key("down");
    };

    await panel.open();
    expect(panel.mode).toBe("popup");
    expect(screen.grabKeys).toBe(true);
    expect(panel.text).toMatch(/CurrentSessionCount\s+3/);

    select(/CurrentSessionCount/);
    enter();
    await waitFor(() => panel.page.kind === "sessions" && panel.text.includes("OtherClient"));
    expect(panel.text).toContain("IdleApp");

    select(/OtherClient/);
    enter();
    await waitFor(() => panel.page.kind === "session");
    expect(panel.text).toMatch(/SessionName\s+OtherClient1/);

    select(/CurrentSubscriptionsCount/);
    enter();
    await waitFor(() => panel.page.kind === "subscriptions");
    expect(panel.text).toMatch(/200 ms/);

    key("backspace");
    await waitFor(() => panel.page.kind === "session");
    key("backspace");
    await waitFor(() => panel.page.kind === "sessions");

    // the list follows the server: a session that closes leaves it
    await idleSession.close();
    await waitFor(() => !panel.text.includes("IdleApp"), 5000);
    expect(panel.text).not.toContain("IdleApp");

    // docked: same page, no longer holding the keys, in the Tab cycle
    key("d");
    expect(panel.mode).toBe("docked");
    expect(screen.grabKeys).toBe(false);
    expect(panel.dockedElement).toBeDefined();
    expect(panel.page.kind).toBe("sessions");
    key("d");
    expect(panel.mode).toBe("popup");
    expect(panel.dockedElement).toBeUndefined();
    key("s"); // closes the popup
    await waitFor(() => !panel.isOpen);
    expect(panel.isOpen).toBe(false);
    expect(screen.grabKeys).toBe(false);
    screen.destroy();
  }, 30000);
});
