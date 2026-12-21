process.env.TERM = "ansi";
import fs from "fs";
import os from "os";
import path from "path";
import { describe, it, beforeAll, afterAll, expect } from "vitest";
import { OPCUAServer, OPCUACertificateManager as ServerCertificateManager } from "node-opcua";
import { MessageSecurityMode, NodeClass, SecurityPolicy, UserTokenType } from "node-opcua-client";

import { Model } from "../lib/model/model.js";
import { makeCertificate } from "../lib/make_certificate.js";
import { chooseSecureEndpoint, discoverEndpoints, findMatchingEndpoint, modesPickingEndpoint } from "../lib/model/endpoints.js";
import { connectCommands, renderEndpointReport } from "../lib/view/endpoint_format.js";
import { describePolicy, isEccPolicy, resolveSecuritySettings } from "../lib/security/security.js";

const ECC_POLICIES = [SecurityPolicy.ECC_nistP256, SecurityPolicy.ECC_nistP256_AesGcm, SecurityPolicy.ECC_nistP256_ChaChaPoly];

describe("ECC (Elliptic Curve Cryptography) connectivity", () => {
  let server: OPCUAServer;
  let tmp: string;
  let serverCertificateManager: ServerCertificateManager;
  // every certificate manager watches its PKI folder: they must be disposed before the
  // folder is removed, or Windows reports EPERM from the watchers
  const managers: { dispose(): Promise<void> }[] = [];
  const cert = async (options: Parameters<typeof makeCertificate>[0]) => {
    const result = await makeCertificate(options);
    managers.push(result.clientCertificateManager);
    return result;
  };
  const port = 4336;
  const endpointUrl = `opc.tcp://localhost:${port}`;

  beforeAll(async () => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), "opcua-commander-ecc-"));
    serverCertificateManager = new ServerCertificateManager({
      rootFolder: path.join(tmp, "server-pki"),
      automaticallyAcceptUnknownCertificate: true,
    });
    await serverCertificateManager.initialize();

    server = new OPCUAServer({
      port,
      serverCertificateManager,
      securityModes: [MessageSecurityMode.None, MessageSecurityMode.SignAndEncrypt],
      securityPolicies: [SecurityPolicy.None, SecurityPolicy.Basic256Sha256, ...ECC_POLICIES],
    });
    await server.initialize();
    await server.start();
  }, 60000);

  afterAll(async () => {
    await server?.shutdown();
    await Promise.all([...managers, serverCertificateManager].filter(Boolean).map((m) => m.dispose()));
    fs.rmSync(tmp, { recursive: true, force: true });
  });

  it("makes an ECC P-256 client certificate next to the RSA one", async () => {
    const { certificates } = await cert({ pkiFolder: path.join(tmp, "client-pki"), silent: true });
    expect(certificates.map((c) => c.family)).toEqual(["rsa", "ecc"]);
    const ecc = certificates.find((c) => c.family === "ecc")!;
    expect(ecc.certificateType).toBe("EccNistP256");
    expect(fs.existsSync(ecc.certificateFile)).toBe(true);
  });

  it("discovers the ECC endpoints of the server and describes their certificates", async () => {
    const { clientCertificateManager, certificateFile, applicationName, applicationUri, certificates } = await cert({
      pkiFolder: path.join(tmp, "client-pki"),
      silent: true,
    });
    const report = await discoverEndpoints(endpointUrl, { clientCertificateManager, certificateFile, applicationName, applicationUri });

    expect(report.hasRsa).toBe(true);
    expect(report.hasEcc).toBe(true);
    expect(report.eccPolicies.sort()).toEqual(["ECC_nistP256", "ECC_nistP256_AesGcm", "ECC_nistP256_ChaChaPoly"]);

    const eccEndpoint = findMatchingEndpoint(report, MessageSecurityMode.SignAndEncrypt, SecurityPolicy.ECC_nistP256_AesGcm)!;
    expect(eccEndpoint).toBeDefined();
    expect(eccEndpoint.policy.family).toBe("ecc");
    expect(eccEndpoint.policy.curve).toMatch(/P-256/);
    // an ECC endpoint is served with the server's ECC certificate
    expect(eccEndpoint.serverCertificate?.keyType).toBe("ec");
    expect(eccEndpoint.serverCertificate?.keyDescription).toMatch(/prime256v1/);

    const rsaEndpoint = findMatchingEndpoint(report, MessageSecurityMode.SignAndEncrypt, SecurityPolicy.Basic256Sha256)!;
    expect(rsaEndpoint.serverCertificate?.keyType).toBe("rsa");

    // --mode auto prefers RSA, --mode ecc stays on ECC
    expect(chooseSecureEndpoint(report)!.endpoint.policy.family).toBe("rsa");
    const eccChoice = chooseSecureEndpoint(report, { family: "ecc" })!;
    expect(eccChoice.endpoint.policy.family).toBe("ecc");
    expect(eccChoice.endpoint.securityMode).toBe(MessageSecurityMode.SignAndEncrypt);

    const text = renderEndpointReport(report, certificates);
    expect(text).toContain("ECC_nistP256_ChaChaPoly");
    expect(text).toContain("--mode ecc");
    expect(text).toContain("--mode auto");

    // the viewer suggests --mode ecc for the ECC endpoint that --mode ecc picks
    expect(modesPickingEndpoint(report, eccEndpoint)).toEqual(["ecc"]);
    expect(connectCommands(report, eccEndpoint)[0]).toBe(`opcua-commander -e ${endpointUrl} --mode ecc`);
  }, 30000);

  for (const policy of ECC_POLICIES) {
    const name = describePolicy(policy).name;
    it(`connects, browses and reads over ${name}`, async () => {
      const { certificateFile, clientCertificateManager, applicationName, applicationUri, certificates } = await cert({
        pkiFolder: path.join(tmp, "client-pki"),
        silent: true,
      });
      const settings = resolveSecuritySettings({ ecc: true, P: name });
      expect(settings.securityMode).toBe(MessageSecurityMode.SignAndEncrypt);
      expect(isEccPolicy(settings.securityPolicy)).toBe(true);

      const model = new Model();
      model.clientCertificates = certificates;
      await model.initialize(
        endpointUrl,
        settings.securityMode,
        settings.securityPolicy,
        certificateFile,
        clientCertificateManager,
        applicationName,
        applicationUri
      );
      await model.doConnect(endpointUrl, { type: UserTokenType.Anonymous });
      try {
        expect(model.getConnectionInfo().connected).toBe(true);
        expect(model.isEcc()).toBe(true);
        expect(model.getActiveClientCertificateFile()).toContain("ecc");

        const children = await model.expand_opcua_node({ nodeId: "i=84" });
        expect(children.find((c) => c.displayName === "Objects")?.nodeClass).toBe(NodeClass.Object);

        // the endpoint viewer's data, fetched over the ECC channel itself
        const report = await model.getEndpointReport();
        expect(findMatchingEndpoint(report, MessageSecurityMode.SignAndEncrypt, policy)).toBeDefined();
      } finally {
        await model.disconnect();
      }
    }, 30000);
  }
});
