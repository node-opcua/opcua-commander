import { describe, it, expect } from "vitest";
import { MessageSecurityMode, SecurityPolicy } from "node-opcua-client";
import {
  describePolicy,
  parseSecurityMode,
  parseSecurityPolicy,
  resolveSecuritySettings,
} from "../lib/security/security.js";

describe("security policy catalogue", () => {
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
