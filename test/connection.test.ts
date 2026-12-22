process.env.TERM = "ansi";
import fs from "fs";
import os from "os";
import path from "path";
import { describe, it, beforeAll, afterAll, expect } from "vitest";
import { OPCUAServer } from "node-opcua";
import { MessageSecurityMode, SecurityPolicy, UserTokenType } from "node-opcua-client";

import { Model } from "../lib/model/model.js";
import { makeCertificate } from "../lib/make_certificate.js";
import { ConnectionContext, diagnoseConnectionError } from "../lib/model/connection_diagnosis.js";
import { wrap } from "../lib/view/connection_recovery.js";

const ctx: ConnectionContext = {
  stage: "channel",
  endpointUrl: "opc.tcp://plc-line3:4840",
  security: "SignAndEncrypt · Aes256_Sha256_RsaPss",
  secure: true,
  certificateFamily: "RSA",
  identity: "Anonymous",
};

describe("connection diagnosis (with the messages node-opcua 2.197 gives)", () => {
  it("nothing listens on the port", () => {
    const d = diagnoseConnectionError(
      new Error(
        "The connection cannot be established with server opc.tcp://plc-line3:4840 .\nPlease check that the server is up and running or your network configuration.\nErr = (connect ECONNREFUSED ::1:4840\nconnect ECONNREFUSED 127.0.0.1:4840)"
      ),
      ctx
    );
    expect(d).toMatchObject({ kind: "unreachable", code: "ECONNREFUSED", title: "No OPC UA server answers at plc-line3:4840" });
    expect(d.rawMessage).not.toContain("\n");
  });

  it("unknown host name", () => {
    const d = diagnoseConnectionError(new Error("The connection may have been rejected by server,\n Err = (getaddrinfo ENOTFOUND plc-line3)"), ctx);
    expect(d).toMatchObject({ kind: "host-unknown", title: 'The host name "plc-line3" cannot be resolved' });
  });

  it("the server does not trust our certificate", () => {
    const d = diagnoseConnectionError(new Error("The connection has been rejected by server: BadSecurityChecksFailed (0x80130000)"), ctx);
    expect(d).toMatchObject({ kind: "certificate-rejected", code: "BadSecurityChecksFailed" });
    expect(d.explanation).toContain("RSA certificate");
  });

  it("we do not trust the server's certificate", () => {
    const d = diagnoseConnectionError(new Error("server Certificate verification failed with err BadCertificateUntrusted (0x801a0000)"), ctx);
    expect(d.kind).toBe("server-certificate-untrusted");
  });

  it("the endpoint is not offered", () => {
    const d = diagnoseConnectionError(
      new Error("Cannot find an Endpoint matching  security mode: 3 policy: http://opcfoundation.org/UA/SecurityPolicy#Basic128Rsa15"),
      ctx
    );
    expect(d).toMatchObject({ kind: "endpoint-not-offered", title: "The server does not offer SignAndEncrypt · Aes256_Sha256_RsaPss" });
  });

  it("the user is refused", () => {
    const d = diagnoseConnectionError(new Error("BadUserAccessDenied (0x801f0000)"), { ...ctx, stage: "session", identity: "UserName user1" });
    expect(d).toMatchObject({ kind: "identity-rejected", stage: "session", title: "The server refused the user (UserName user1)" });
    expect(d.fixes.join(" ")).toContain("[a]");
  });

  it("anything else keeps the raw message", () => {
    const d = diagnoseConnectionError(new Error("BadTooManySessions (0x80560000)"), { ...ctx, stage: "session" });
    expect(d).toMatchObject({ kind: "unknown", code: "BadTooManySessions", explanation: "BadTooManySessions (0x80560000)" });
  });

  it("wraps text for the screen", () => {
    expect(wrap("one two three four", 9)).toEqual(["one two", "three", "four"]);
  });
});

describe("connecting and recovering", () => {
  let server: OPCUAServer;
  let tmp: string;
  let c: Awaited<ReturnType<typeof makeCertificate>>;
  const port = 4340;
  const endpointUrl = `opc.tcp://localhost:${port}`;

  beforeAll(async () => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), "opcua-commander-connection-"));
    server = new OPCUAServer({
      port,
      userManager: { isValidUser: (userName: string, password: string) => userName === "admin" && password === "secret" },
    });
    await server.start();
    c = await makeCertificate({ pkiFolder: path.join(tmp, "pki"), silent: true });
  }, 60000);

  afterAll(async () => {
    await server?.shutdown();
    await c?.clientCertificateManager.dispose();
    fs.rmSync(tmp, { recursive: true, force: true });
  });

  async function model(url: string) {
    const m = new Model();
    await m.initialize(url, MessageSecurityMode.None, SecurityPolicy.None, c.certificateFile, c.clientCertificateManager, c.applicationName, c.applicationUri);
    return m;
  }

  it("gives up on a closed port within seconds instead of retrying forever", async () => {
    const m = await model("opc.tcp://localhost:4341");
    const started = Date.now();
    const result = await m.doConnect("opc.tcp://localhost:4341", { type: UserTokenType.Anonymous });
    expect(Date.now() - started).toBeLessThan(15000);
    expect(result.ok).toBe(false);
    expect(!result.ok && result.failure.kind).toBe("unreachable");
    expect(m.getConnectionInfo().connected).toBe(false);
    await m.disconnect();
  }, 30000);

  it("reports a refused user without exiting, then connects anonymously", async () => {
    const m = await model(endpointUrl);
    const result = await m.doConnect(endpointUrl, { type: UserTokenType.UserName, userName: "admin", password: "wrong" });
    expect(!result.ok && result.failure.kind).toBe("identity-rejected");
    expect(m.lastFailure?.stage).toBe("session");

    const again = await m.reconnect({ userIdentity: { type: UserTokenType.Anonymous } });
    expect(again.ok).toBe(true);
    expect(m.getConnectionInfo()).toMatchObject({ connected: true, identity: "Anonymous" });
    expect(m.lastFailure).toBeUndefined();

    // and with the right password
    const admin = await m.reconnect({ userIdentity: { type: UserTokenType.UserName, userName: "admin", password: "secret" } });
    expect(admin.ok).toBe(true);
    expect(m.getConnectionInfo().identity).toBe("UserName admin");
    await m.disconnect();
  }, 30000);

  it("lists the server's endpoints when the connection failed", async () => {
    const m = await model(endpointUrl);
    await m.doConnect(endpointUrl, { type: UserTokenType.UserName, userName: "x", password: "y" });
    const report = await m.discoverServerEndpoints();
    expect(report.endpoints.length).toBeGreaterThan(0);
    await m.disconnect();
  }, 30000);
});
