process.env.TERM = "ansi";
import fs from "fs";
import os from "os";
import path from "path";
import { describe, it, beforeAll, afterAll, expect } from "vitest";
import { makeRoles, OPCUACertificateManager, OPCUAServer } from "node-opcua";
import { ClientSession, MessageSecurityMode, OPCUAClient, SecurityPolicy, UserTokenType } from "node-opcua-client";
import { readCertificate } from "node-opcua-crypto";

import { Model } from "../lib/model/model.js";
import { makeCertificate } from "../lib/make_certificate.js";
import { certificateDetails } from "../lib/model/certificate_details.js";
import { ServerPanel } from "../lib/view/server_panel.js";
import { certificatePage, sessionPage, sessionsPage, userIdentity, validityText } from "../lib/view/server_pages.js";
import { layoutServerPanel } from "../lib/view/panel_layout.js";
import { headlessScreen } from "./headless_screen.js";

const plain = (s: string) => s.replace(/\x1b\[[0-9;]*m/g, "").replace(/\{[^}]*\}/g, "");
/** a page as the server view lays it out at 180 columns (the certificate page in two columns) */
const sectionsText = (page: any) => plain(layoutServerPanel(page.sections ?? page, 180, 3, -1, page.maxColumns).lines.join("\n"));

describe("who a session runs as", () => {
  it("never shows an empty user as anonymous", () => {
    expect(userIdentity({ clientUserIdOfSession: "bob", authenticationMechanism: "UserName" })).toEqual({ text: "bob", known: true });
    expect(userIdentity({ clientUserIdOfSession: "", authenticationMechanism: "Anonymous" })).toEqual({ text: "Anonymous", known: true });
    expect(userIdentity({ clientUserIdOfSession: "", authenticationMechanism: "" })).toMatchObject({ text: "—", known: false });
    expect(userIdentity(undefined)).toMatchObject({ text: "?", known: false });
  });
});

describe("session security, against a server", () => {
  let server: OPCUAServer;
  let serverCertificateManager: OPCUACertificateManager;
  let tmp: string;
  let c: Awaited<ReturnType<typeof makeCertificate>>;
  let admin: Model;
  let bob: OPCUAClient;
  let bobSession: ClientSession;
  let anonymous: OPCUAClient;
  let anonymousSession: ClientSession;
  const port = 4349;
  const endpointUrl = `opc.tcp://localhost:${port}`;

  beforeAll(async () => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), "opcua-commander-session-security-"));
    serverCertificateManager = new OPCUACertificateManager({ rootFolder: path.join(tmp, "server-pki"), automaticallyAcceptUnknownCertificate: true });
    server = new OPCUAServer({
      port,
      serverCertificateManager,
      userManager: {
        isValidUser: (user: string, password: string) => (user === "admin" && password === "a") || (user === "bob" && password === "b"),
        getUserRoles: (user: string) => makeRoles(user === "admin" ? "AuthenticatedUser;SecurityAdmin" : "AuthenticatedUser;Operator"),
      } as any,
    });
    await server.start();
    c = await makeCertificate({ pkiFolder: path.join(tmp, "pki"), silent: true });
    c.clientCertificateManager.automaticallyAcceptUnknownCertificate = true;

    // bob signs but does not encrypt, with the certificate of opcua-commander (so its URI is not BobApp's)
    bob = OPCUAClient.create({
      clientName: "Bob",
      applicationName: "BobApp",
      endpointMustExist: false,
      securityMode: MessageSecurityMode.Sign,
      securityPolicy: SecurityPolicy.Basic256Sha256,
      clientCertificateManager: c.clientCertificateManager,
      certificateFile: c.certificateFile,
      privateKeyFile: c.clientCertificateManager.privateKey,
    });
    await bob.connect(endpointUrl);
    bobSession = await bob.createSession({ type: UserTokenType.UserName, userName: "bob", password: "b" } as any);
    anonymous = OPCUAClient.create({ clientName: "Anon", endpointMustExist: false, clientCertificateManager: c.clientCertificateManager });
    await anonymous.connect(endpointUrl);
    anonymousSession = await anonymous.createSession();

    admin = new Model();
    await admin.initialize(endpointUrl, MessageSecurityMode.SignAndEncrypt, SecurityPolicy.Basic256Sha256, c.certificateFile, c.clientCertificateManager, c.applicationName, c.applicationUri);
    expect((await admin.doConnect(endpointUrl, { type: UserTokenType.UserName, userName: "admin", password: "a" } as any)).ok).toBe(true);
  }, 60000);

  afterAll(async () => {
    await bobSession?.close().catch(() => undefined);
    await bob?.disconnect();
    await anonymousSession?.close().catch(() => undefined);
    await anonymous?.disconnect();
    await admin?.disconnect();
    await server?.shutdown();
    await c?.clientCertificateManager.dispose();
    await serverCertificateManager?.dispose();
    fs.rmSync(tmp, { recursive: true, force: true });
  });

  const ourId = () => admin.clientStatistics().sessionId!;
  const bobId = () => bobSession.sessionId.toString();

  it("reads every certificate field the client sent", () => {
    const cert = certificateDetails(readCertificate(c.certificateFile))!;
    expect(cert.commonName).toBe("OPCUA-COMMANDER");
    expect(cert.applicationUri).toBe(c.applicationUri);
    expect(cert.keyUsage).toEqual(expect.arrayContaining(["digitalSignature", "keyEncipherment"]));
    expect(cert.extendedKeyUsage).toEqual(expect.arrayContaining(["clientAuth"]));
    expect(cert.ca).toBe(false);
    expect(cert.signatureAlgorithm).toMatch(/sha256/i);
    expect(cert.serialNumber).toMatch(/^[0-9A-F]{2}(:[0-9A-F]{2})+$/);
    expect(cert.pkiFileName).toBe(`OPCUA-COMMANDER[${cert.sha1Thumbprint.replace(/:/g, "").toLowerCase()}].pem`);
    expect(cert.pem).toMatch(/^-----BEGIN CERTIFICATE-----/);
    expect(validityText(cert, new Date(cert.validTo.getTime() + 5 * 86400000))).toBe("EXPIRED 5 days ago");
    expect(validityText(cert, new Date(cert.validTo.getTime() - 10.5 * 86400000))).toBe("expires in 10 days");
  });

  it("an admin on an encrypted channel sees the security mode of every session", async () => {
    const diag = (await admin.readSessionsDiagnostics())!;
    expect(diag.security.ok).toBe(true);
    const text = sessionsPage(diag, ourId(), 240, 0).lines.map(plain);
    expect(text.join("\n")).toContain("SecurityMode");
    expect(text.find((l) => l.startsWith("●"))).toContain("SignAndEncrypt · Basic256Sha256");
    expect(text.find((l) => l.includes("BobApp"))).toContain("Sign · Basic256Sha256");
    expect(text.find((l) => /Anon\d/.test(l))).toMatch(/\bNone\b/);
    // node-opcua leaves ClientUserIdOfSession empty: "—", never "anonymous"
    const bobRow = text.find((l) => l.includes("BobApp"))!;
    expect(bobRow).toMatch(/\bbob\b|—/);
    expect(bobRow).not.toMatch(/anonymous/i);
  });

  it("shows the identity and the certificate of another session, and its URI mismatch", async () => {
    const diag = (await admin.readSessionsDiagnostics())!;
    const text = sectionsText(sessionPage(diag, bobId(), ourId()).sections);
    expect(text).toMatch(/SESSIONSECURITYDIAGNOSTICS/);
    expect(text).toMatch(/SecurityMode\s+Sign\b/);
    expect(text).toMatch(/ClientCertificate\s+OPCUA-COMMANDER · \d+ (years|days) left ▸/);
    // the node-opcua client takes its ApplicationUri from its certificate: they match
    expect(text).not.toContain("(UriMismatch)");

    const page = sectionsText(certificatePage(diag, bobId()));
    expect(page).toMatch(/Subject\s+CN=OPCUA-COMMANDER, O=Sterfive/);
    expect(page).toMatch(/PublicKey\s+RSA 2048 bits/);
    expect(page).toMatch(/\(ApplicationUri\)\s+✔ the same as ClientDescription.ApplicationUri/);

    // a client whose ApplicationUri is not the one of its certificate: flagged on both pages
    const sessions = (diag.sessions as any).value as any[];
    const lying: any = {
      ...diag,
      sessions: {
        ok: true,
        value: sessions.map((s) =>
          s.sessionId.toString() === bobId() ? { ...s, clientDescription: { ...s.clientDescription, applicationUri: "urn:somewhere:else" } } : s
        ),
      },
    };
    expect(sectionsText(sessionPage(lying, bobId(), ourId()).sections)).toMatch(/\(UriMismatch\)\s+✘ certificate ≠ ApplicationUri ▸/);
    expect(sectionsText(certificatePage(lying, bobId()))).toMatch(/\(ApplicationUri\)\s+✘ ClientDescription.ApplicationUri is urn:somewhere:else/);
    expect(page).toMatch(/ExtendedKeyUsage\s+.*clientAuth/);
    expect(page).toMatch(/SHA-1\s+[0-9A-F:]{59}/);

    // over None: node-opcua reports the certificate of CreateSession since 2.199.0
    const anonymousId = anonymousSession.sessionId.toString();
    expect(sectionsText(sessionPage(diag, anonymousId, ourId()).sections)).toMatch(/ClientCertificate\s+NodeOPCUA-Client@/);

    // other servers report none
    const security = (diag.security as any).value as any[];
    const without: any = {
      ...diag,
      security: {
        ok: true,
        value: security.map((s) => (s.sessionId.toString() === anonymousId ? { ...s, clientCertificate: null } : s)),
      },
    };
    expect(sectionsText(sessionPage(without, anonymousId, ourId()).sections)).toMatch(/ClientCertificate\s+none/);
    expect(sectionsText(certificatePage(without, anonymousId))).toMatch(/SecurityMode None/);
  });

  it("this client knows its own user, and its certificate matches its ApplicationUri", async () => {
    const diag = (await admin.readSessionsDiagnostics())!;
    expect(sectionsText(sessionPage(diag, ourId(), ourId(), new Date(), admin.clientStatistics().user).sections)).toMatch(/\(User\)\s+UserName admin \(this client\)/);
    expect(sectionsText(certificatePage(diag, ourId()))).toMatch(/\(ApplicationUri\)\s+✔ the same/);
  });

  it("a user without the rights is told why", async () => {
    const m = new Model();
    await m.initialize(endpointUrl, MessageSecurityMode.SignAndEncrypt, SecurityPolicy.Basic256Sha256, c.certificateFile, c.clientCertificateManager, c.applicationName, c.applicationUri);
    expect((await m.doConnect(endpointUrl, { type: UserTokenType.UserName, userName: "bob", password: "b" } as any)).ok).toBe(true);
    const diag = (await m.readSessionsDiagnostics())!;
    expect(diag.security.ok).toBe(false);
    const text = sessionsPage(diag, m.clientStatistics().sessionId, 240, 0).lines.map(plain).join("\n");
    expect(text).not.toContain("SecurityMode");
    expect(text).toMatch(/SessionSecurityDiagnosticsArray \(BadUserAccessDenied\): the users, security modes and certificates stay hidden/);
    expect(text).toMatch(/Needs a user with the rights: \[i\] switch user/);
    await m.disconnect();
  });

  it("[w] writes the certificate to a PEM file named as a PKI store names it", async () => {
    const screen = headlessScreen(200, 50);
    const panel = new ServerPanel(screen, screen, { top: 0, left: 0, width: "100%", height: "100%" }, admin, () => {});
    panel.certificateFolder = tmp;
    await panel.open();
    await panel.openPage({ kind: "session", sessionId: bobId() });
    await panel.openPage({ kind: "certificate", sessionId: bobId() });
    expect(panel.text).toMatch(/Subject\s+CN=OPCUA-COMMANDER/);
    screen.program.emit("keypress", "w", { name: "w", full: "w", sequence: "w", ctrl: false, meta: false, shift: false });
    const written = fs.readdirSync(tmp).find((f) => /^OPCUA-COMMANDER\[[0-9a-f]{40}\]\.pem$/.test(f));
    expect(written).toBeDefined();
    expect(fs.readFileSync(path.join(tmp, written!), "utf8")).toBe(fs.readFileSync(c.certificateFile, "utf8").trim() === "" ? "" : certificateDetails(readCertificate(c.certificateFile))!.pem);
    expect(panel.text).toContain("✔ written to");
    await panel.close();
    screen.destroy();
  }, 30000);
});
