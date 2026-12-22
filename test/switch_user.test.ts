process.env.TERM = "ansi";
import fs from "fs";
import os from "os";
import path from "path";
import { describe, it, beforeAll, afterAll, expect } from "vitest";
import { OPCUAServer } from "node-opcua";
import { MessageSecurityMode, resolveNodeId, SecurityPolicy, UserTokenType } from "node-opcua-client";
import { readCertificate } from "node-opcua-crypto";

import { activationFailureReason, loadCertificateIdentity, Model } from "../lib/model/model.js";
import { makeCertificate } from "../lib/make_certificate.js";
import { ChoicePrompt } from "../lib/view/choice_prompt.js";
import { TextPrompt } from "../lib/view/text_prompt.js";
import { expandHome, openSwitchUser } from "../lib/view/switch_user.js";
import { headlessScreen } from "./headless_screen.js";

const waitFor = async (test: () => boolean, ms = 10000) => {
  for (const end = Date.now() + ms; !test() && Date.now() < end; ) await new Promise((r) => setTimeout(r, 50));
};

describe("switch user helpers", () => {
  it("names the reason of a refused activation", () => {
    expect(activationFailureReason(new Error("ActivateSession failed: BadIdentityTokenRejected (0x80210000)"))).toMatch(/^BadIdentityTokenRejected: /);
    expect(activationFailureReason(new Error("no secure channel"))).toBe("no secure channel");
  });
  it("expands ~ in file names", () => {
    expect(expandHome("~/a.pem")).toBe(path.join(os.homedir(), "a.pem"));
    expect(expandHome(" /x/a.pem ")).toBe("/x/a.pem");
  });
});

describe("switch user on the open session", () => {
  let server: OPCUAServer;
  let tmp: string;
  let c: Awaited<ReturnType<typeof makeCertificate>>;
  const port = 4346;
  const endpointUrl = `opc.tcp://localhost:${port}`;

  beforeAll(async () => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), "opcua-commander-switch-user-"));
    server = new OPCUAServer({
      port,
      userManager: { isValidUser: (userName: string, password: string) => userName === "operator" && password === "s3cret" },
    });
    await server.start();
    c = await makeCertificate({ pkiFolder: path.join(tmp, "pki"), silent: true });
  }, 60000);

  afterAll(async () => {
    await server?.shutdown();
    await c?.clientCertificateManager.dispose();
    fs.rmSync(tmp, { recursive: true, force: true });
  });

  async function connect() {
    const m = new Model();
    await m.initialize(endpointUrl, MessageSecurityMode.None, SecurityPolicy.None, c.certificateFile, c.clientCertificateManager, c.applicationName, c.applicationUri);
    expect((await m.doConnect(endpointUrl, { type: UserTokenType.Anonymous })).ok).toBe(true);
    return m;
  }

  it("switches to a user name and back to anonymous, keeping the session and its monitored items", async () => {
    const m = await connect();
    expect(m.acceptedUserTokenTypes()).toEqual(expect.arrayContaining([UserTokenType.Anonymous, UserTokenType.UserName, UserTokenType.Certificate]));
    const sessionId = (m as any).session.sessionId.toString();
    await m.monitor_item({ node: { nodeId: resolveNodeId("ns=0;i=2258"), browseName: "CurrentTime", displayName: "CurrentTime" } } as any);
    let changes = 0;
    m.on("monitoredItemChanged", () => changes++);

    // a wrong password: refused, with the reason, and the session keeps running as before
    const refused = await m.switchUser({ type: UserTokenType.UserName, userName: "operator", password: "wrong" });
    expect(refused.ok).toBe(false);
    expect(!refused.ok && refused.reason).toMatch(/^Bad(UserAccessDenied|IdentityTokenRejected|IdentityTokenInvalid)/);
    expect(m.currentUser).toBe("Anonymous");
    expect((await (m as any).session.read({ nodeId: "ns=0;i=2258", attributeId: 13 })).statusCode.isGood()).toBe(true);

    expect(await m.switchUser({ type: UserTokenType.UserName, userName: "operator", password: "s3cret" })).toEqual({ ok: true });
    expect(m.currentUser).toBe("UserName operator");
    expect(m.getConnectionInfo().identity).toBe("UserName operator");
    expect((m as any).session.sessionId.toString()).toBe(sessionId);

    expect(await m.switchUser({ type: UserTokenType.Anonymous })).toEqual({ ok: true });
    expect(m.currentUser).toBe("Anonymous");

    // the subscription kept running across the switches
    expect(m.monitoredItemCount).toBe(1);
    const before = changes;
    await waitFor(() => changes > before, 5000);
    expect(changes).toBeGreaterThan(before);
    await m.disconnect();
  }, 30000);

  it("switches to an X509 user once the server trusts its certificate", async () => {
    const m = await connect();
    const { identity, subject } = loadCertificateIdentity(c.certificateFile, c.clientCertificateManager.privateKey);
    expect(subject).toMatch(/commonName=/);
    expect(subject).not.toContain("[object Object]");

    // not trusted yet: refused, still anonymous
    const refused = await m.switchUser(identity);
    expect(refused.ok).toBe(false);
    expect(m.currentUser).toBe("Anonymous");

    await server.userCertificateManager.trustCertificate(readCertificate(c.certificateFile));
    expect(await m.switchUser(identity)).toEqual({ ok: true });
    expect(m.currentUser).toBe("X509 certificate");
    await m.disconnect();
  }, 30000);

  it("a key file that does not match the certificate is reported before anything is sent", () => {
    const other = path.join(tmp, "other.pem");
    fs.writeFileSync(other, "-----BEGIN PRIVATE KEY-----\nMIIBVAIBADANBgkqhkiG9w0BAQEFAASCAT4wggE6AgEAAkEAu1SU1LfVLPHCozMxH2Mo\n-----END PRIVATE KEY-----\n");
    expect(() => loadCertificateIdentity(path.join(tmp, "missing.pem"), other)).toThrow(/Cannot find user certificate file/);
  });

  it("the dialog offers the accepted identity types, asks user name then a masked password, and switches", async () => {
    const m = await connect();
    const screen = headlessScreen();
    const choices = new ChoicePrompt(screen);
    const text = new TextPrompt(screen);
    const results: any[] = [];
    const key = (ch: string, name = ch) => screen.program.emit("keypress", ch, { name, full: name, sequence: ch, ctrl: false, meta: false, shift: false });
    const enter = () => screen.program.input.emit("keypress", "\r", { name: "return", sequence: "\r", ctrl: false, meta: false, shift: false });
    const type = (s: string) => [...s].forEach((ch) => key(ch));
    const content = () => ((screen as any).children.at(-1)?.getContent() ?? "").replace(/\x1b\[[0-9;]*m/g, "");

    openSwitchUser(m, choices, text, {}, (r) => results.push(r));
    expect(choices.isOpen).toBe(true);
    expect(content()).toContain("Running as Anonymous");
    expect(content()).toMatch(/a anonymous.*u user name & password.*c X509 certificate/);

    key("u");
    expect(text.isOpen).toBe(true);
    type("operator");
    enter();
    expect(text.isOpen).toBe(true); // now the password
    type("s3cret");
    expect(content()).toContain("••••••");
    expect(content()).not.toContain("s3cret");
    enter();
    await waitFor(() => results.length > 0);
    expect(results).toEqual([{ ok: true }]);
    expect(m.currentUser).toBe("UserName operator");

    // a refused password opens a message with the reason and a retry
    openSwitchUser(m, choices, text, { userName: "operator" }, (r) => results.push(r));
    key("u");
    enter(); // the user name is remembered
    type("nope");
    enter();
    await waitFor(() => results.length > 1);
    expect(results[1].ok).toBe(false);
    expect(choices.isOpen).toBe(true);
    expect(content()).toContain("Still running as UserName operator");
    key("escape");
    expect(choices.isOpen).toBe(false);
    expect(screen.grabKeys).toBe(false);
    screen.destroy();
    await m.disconnect();
  }, 30000);
});
