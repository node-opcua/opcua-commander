import { describe, it, expect } from "vitest";
import { EndpointDescription, MessageSecurityMode, SecurityPolicy } from "node-opcua-client";
import { buildEndpointReport } from "../lib/model/endpoints.js";
import { endpointDetailLines, renderEndpointReport, tagPainter } from "../lib/view/endpoint_format.js";
import {
  describePolicy,
  parseSecurityMode,
  parseSecurityPolicy,
  resolveSecuritySettings,
  SUPPORTED_POLICIES,
} from "../lib/security/security.js";

describe("security policy catalogue", () => {
  const STATUS = {
    None: "insecure",
    Basic128Rsa15: "deprecated",
    Basic256: "deprecated",
    Basic256Sha256: "standard",
    Aes128_Sha256_RsaOaep: "standard",
    Aes256_Sha256_RsaPss: "recommended",
    ECC_nistP256: "experimental",
    ECC_nistP256_AesGcm: "experimental",
    ECC_nistP256_ChaChaPoly: "experimental",
  };

  it("offers these policies, in this order", () => {
    expect(SUPPORTED_POLICIES).toEqual(Object.keys(STATUS));
  });

  it("gives each policy its status", () => {
    expect(Object.fromEntries(SUPPORTED_POLICIES.map((name) => [name, describePolicy(name).status]))).toEqual(STATUS);
  });

  it("does not offer P-384: it has no certificate for this curve", () => {
    expect(describePolicy("ECC_nistP384_AesGcm").supported).toBe(false);
    expect(() => parseSecurityPolicy("ECC_nistP384_AesGcm")).toThrow(
      `Unknown security policy "ECC_nistP384_AesGcm".\nValid policies are: ${Object.keys(STATUS).join(", ")}`
    );
  });

  it("knows the ECC policies of node-opcua", () => {
    const p = describePolicy(SecurityPolicy.ECC_nistP256_ChaChaPoly);
    expect(p.family).toBe("ecc");
    expect(p.supported).toBe(true);
    expect(p.encryption).toMatch(/ChaCha20-Poly1305/);
    expect(p.curve).toMatch(/P-256/);
  });

  it("recognizes ECC policies this client cannot use", () => {
    const p = describePolicy("http://opcfoundation.org/UA/SecurityPolicy#ECC_brainpoolP384r1");
    expect(p.family).toBe("ecc");
    expect(p.supported).toBe(false);
    expect(p.signature).toBe("ECDSA-SHA384");

    const ed = describePolicy("ECC_curve25519_AesGcm");
    expect(ed.signature).toMatch(/Ed25519/);
    expect(ed.encryption).toMatch(/GCM/);
  });

  it("flags deprecated and insecure policies", () => {
    expect(describePolicy("Basic128Rsa15").status).toBe("deprecated");
    expect(describePolicy(SecurityPolicy.None).status).toBe("insecure");
    expect(describePolicy("Aes256_Sha256_RsaPss").family).toBe("rsa");
  });

  it("says that it does not know a policy, rather than calling it unsecured or standard", () => {
    expect(describePolicy("http://opcfoundation.org/UA/SecurityPolicy#Acme_2030")).toMatchObject({ family: "unknown", status: "unknown", supported: false });
    // the name tells the key family, and nothing more
    expect(describePolicy("RSA_DH_AesGcm")).toMatchObject({ family: "rsa", status: "unknown", supported: false });
    expect(describePolicy("ECC_nistP256_Acme")).toMatchObject({ family: "ecc", status: "unknown", supported: false });
    expect(describePolicy(undefined)).toMatchObject({ family: "none", status: "insecure" });
  });

  it("shows an unknown policy as unknown in the endpoint list, and never picks it", () => {
    const endpoint = (policy: string, securityMode: MessageSecurityMode, securityLevel: number) =>
      new EndpointDescription({ endpointUrl: "opc.tcp://localhost:4840", securityMode, securityPolicyUri: "http://opcfoundation.org/UA/SecurityPolicy#" + policy, securityLevel });
    const report = buildEndpointReport("opc.tcp://localhost:4840", [
      endpoint("None", MessageSecurityMode.None, 0),
      endpoint("Basic256Sha256", MessageSecurityMode.SignAndEncrypt, 50),
      endpoint("Acme_2030", MessageSecurityMode.SignAndEncrypt, 200),
    ]);
    const text = renderEndpointReport(report).replace(/\x1b\[[0-9;]*m/g, "");
    expect(text).toMatch(/1 NONE None +None /);
    expect(text).toMatch(/3 \?\?\? +Sign&Encrypt Acme_2030 /);
    expect(report.best?.policy.name).toBe("Basic256Sha256");

    const details = endpointDetailLines(report.endpoints[2], tagPainter, false, report).join("\n").replace(/\{[^}]*\}/g, "");
    expect(details).toContain("Acme_2030 unknown policy not supported by this client");
    expect(details).not.toContain("NONE");
  });

  it("parses policies case-insensitively, by name or URI", () => {
    expect(parseSecurityPolicy("ecc_nistp256_aesgcm")).toBe(SecurityPolicy.ECC_nistP256_AesGcm);
    expect(parseSecurityPolicy(SecurityPolicy.Basic256Sha256)).toBe(SecurityPolicy.Basic256Sha256);
    expect(parseSecurityPolicy(undefined)).toBeUndefined();
    expect(() => parseSecurityPolicy("Basic999")).toThrow(/ECC_nistP256/);
  });

  it("parses security modes", () => {
    expect(parseSecurityMode("signandencrypt")).toBe(MessageSecurityMode.SignAndEncrypt);
    expect(parseSecurityMode("Sign")).toBe(MessageSecurityMode.Sign);
    expect(() => parseSecurityMode("Encrypted!")).toThrow(/Valid modes/);
  });
});

describe("resolveSecuritySettings", () => {
  it("defaults to an unsecured connection", () => {
    const s = resolveSecuritySettings({});
    expect(s.securityMode).toBe(MessageSecurityMode.None);
    expect(s.securityPolicy).toBe(SecurityPolicy.None);
  });

  it("--ecc means ECC_nistP256_AesGcm with SignAndEncrypt", () => {
    const s = resolveSecuritySettings({ ecc: true });
    expect(s.securityMode).toBe(MessageSecurityMode.SignAndEncrypt);
    expect(s.securityPolicy).toBe(SecurityPolicy.ECC_nistP256_AesGcm);
  });

  it("--ecc keeps an ECC policy and a mode that were named", () => {
    const s = resolveSecuritySettings({ ecc: true, P: "ECC_nistP256", securityMode: "Sign" });
    expect(s.securityMode).toBe(MessageSecurityMode.Sign);
    expect(s.securityPolicy).toBe(SecurityPolicy.ECC_nistP256);
  });

  it("--ecc refuses an RSA policy or mode None", () => {
    expect(() => resolveSecuritySettings({ ecc: true, securityPolicy: "Basic256Sha256" })).toThrow(/RSA/);
    expect(() => resolveSecuritySettings({ ecc: true, securityMode: "None" })).toThrow(/secure channel/);
  });

  it("a policy alone implies SignAndEncrypt", () => {
    const s = resolveSecuritySettings({ P: "Basic256Sha256" });
    expect(s.securityMode).toBe(MessageSecurityMode.SignAndEncrypt);
    expect(s.notes.length).toBe(1);
  });

  it("rejects a secure mode without a policy, and a policy with mode None", () => {
    expect(() => resolveSecuritySettings({ securityMode: "SignAndEncrypt" })).toThrow(/needs a security policy/);
    expect(() => resolveSecuritySettings({ securityMode: "None", P: "ECC_nistP256" })).toThrow(/cannot be used/);
  });
});
