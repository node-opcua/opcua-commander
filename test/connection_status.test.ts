process.env.TERM = "ansi";
import fs from "fs";
import os from "os";
import path from "path";
import { describe, it, afterAll, expect } from "vitest";
import { OPCUAServer } from "node-opcua";
import { MessageSecurityMode, SecurityPolicy, UserTokenType } from "node-opcua-client";

import { ConnectionState, Model } from "../lib/model/model.js";
import { makeCertificate } from "../lib/make_certificate.js";
import { connectionStatusTags, shortDuration, statusIsTicking } from "../lib/view/connection_status.js";

const strip = (s: string) => s.replace(/\{[^}]*\}/g, "");
const at = (kind: ConnectionState["kind"], attempts = 0, secondsAgo = 0): ConnectionState => ({
  kind,
  attempts,
  since: new Date(Date.UTC(2026, 0, 1, 12, 0, 0) - secondsAgo * 1000),
});
const now = new Date(Date.UTC(2026, 0, 1, 12, 0, 0));

describe("connection status dot", () => {
  it("shows a coloured dot and a few words", () => {
    expect(connectionStatusTags(at("connected"), now)).toMatch(/^\{green-fg\}●/);
    expect(strip(connectionStatusTags(at("connected"), now))).toBe("● connected");
    expect(strip(connectionStatusTags(at("connecting"), now))).toBe("● connecting…");
    expect(connectionStatusTags(at("reconnecting", 3, 75), now)).toMatch(/^\{#ff9900-fg\}●/);
    expect(strip(connectionStatusTags(at("reconnecting", 3, 75), now))).toBe("● reconnecting #3 1m15s");
    expect(strip(connectionStatusTags(at("reconnecting", 0, 4), now))).toBe("● reconnecting 4s");
    expect(strip(connectionStatusTags(at("no-keepalive", 0, 12), now))).toBe("● no answer 12s");
    expect(connectionStatusTags(at("disconnected"), now)).toMatch(/^\{red-fg\}●/);
    expect(statusIsTicking(at("reconnecting"))).toBe(true);
    expect(statusIsTicking(at("connected"))).toBe(false);
    expect(shortDuration(3 * 3600 * 1000 + 5 * 60 * 1000)).toBe("3h05m");
  });
});

describe("connection state from node-opcua's events", () => {
  let server: OPCUAServer | undefined;
  let tmp: string | undefined;
  const port = 4344;
  const endpointUrl = `opc.tcp://localhost:${port}`;

  afterAll(async () => {
    await server?.shutdown();
    if (tmp) fs.rmSync(tmp, { recursive: true, force: true });
  });

  it("goes connected → reconnecting (counting attempts) → connected when the server comes back", async () => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), "opcua-commander-status-"));
    const c = await makeCertificate({ pkiFolder: path.join(tmp, "pki"), silent: true });
    server = new OPCUAServer({ port });
    await server.start();

    const m = new Model();
    const kinds: string[] = [];
    m.on("connectionStateChanged", (state: ConnectionState) => kinds.push(state.kind + (state.attempts ? "#" + state.attempts : "")));
    await m.initialize(endpointUrl, MessageSecurityMode.None, SecurityPolicy.None, c.certificateFile, c.clientCertificateManager, c.applicationName, c.applicationUri);
    expect((await m.doConnect(endpointUrl, { type: UserTokenType.Anonymous })).ok).toBe(true);
    expect(m.connectionState.kind).toBe("connected");

    await server.shutdown();
    server = undefined;
    const waitFor = async (test: () => boolean, ms: number) => {
      for (const end = Date.now() + ms; !test() && Date.now() < end; ) await new Promise((r) => setTimeout(r, 50));
    };
    await waitFor(() => m.connectionState.kind === "reconnecting" && m.connectionState.attempts >= 1, 15000);
    expect(m.connectionState.kind).toBe("reconnecting");
    expect(m.connectionState.attempts).toBeGreaterThanOrEqual(1);

    server = new OPCUAServer({ port });
    await server.start();
    await waitFor(() => m.connectionState.kind === "connected", 30000);
    expect(m.connectionState.kind).toBe("connected");
    expect(kinds[0]).toBe("connecting");
    expect(kinds).toContain("reconnecting");

    await m.disconnect();
    expect(m.connectionState.kind).toBe("disconnected");
    await c.clientCertificateManager.dispose();
  }, 60000);
});
