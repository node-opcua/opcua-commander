import { describe, it, expect } from "vitest";
import { MessageSecurityMode } from "node-opcua-client";
import { chooseSecureEndpoint, EndpointReport, EndpointSummary } from "../lib/model/endpoints.js";
import { describePolicy, resolveSecuritySettings, securityModeName } from "../lib/security/security.js";

function ep(index: number, mode: MessageSecurityMode, policy: string, securityLevel: number): EndpointSummary {
  return {
    index,
    endpointUrl: "opc.tcp://server:4840",
    securityMode: mode,
    securityModeName: securityModeName(mode),
    policy: describePolicy(policy),
    securityLevel,
    transportProfile: "",
    userTokens: [],
  };
}
function report(...endpoints: EndpointSummary[]): EndpointReport {
  return { endpointUrl: "opc.tcp://server:4840", endpoints, hasRsa: true, hasEcc: true, eccPolicies: [] };
}
const { None, Sign, SignAndEncrypt } = MessageSecurityMode;

describe("--secure: chooseSecureEndpoint", () => {
  it("picks the highest level SignAndEncrypt RSA endpoint, never None", () => {
    const r = report(ep(1, None, "None", 255), ep(2, Sign, "Aes256_Sha256_RsaPss", 107), ep(3, SignAndEncrypt, "Basic256Sha256", 206), ep(4, SignAndEncrypt, "Aes256_Sha256_RsaPss", 207));
    expect(chooseSecureEndpoint(r)!.endpoint.index).toBe(4);
  });

  it("prefers RSA over ECC even when ECC has a higher level", () => {
    const r = report(ep(1, SignAndEncrypt, "Basic256Sha256", 100), ep(2, SignAndEncrypt, "ECC_nistP256_AesGcm", 200));
    expect(chooseSecureEndpoint(r)!.endpoint.policy.name).toBe("Basic256Sha256");
  });

  it("uses ECC when the server offers nothing else", () => {
    const r = report(ep(1, None, "None", 0), ep(2, SignAndEncrypt, "ECC_nistP256", 205), ep(3, SignAndEncrypt, "ECC_nistP256_AesGcm", 205));
    const choice = chooseSecureEndpoint(r)!;
    expect(choice.endpoint.policy.name).toBe("ECC_nistP256_AesGcm"); // the tie goes to the AEAD policy
    expect(choice.reason).toMatch(/no RSA endpoint/);
  });

  it("with --ecc, only considers ECC endpoints", () => {
    const r = report(ep(1, SignAndEncrypt, "Aes256_Sha256_RsaPss", 250), ep(2, SignAndEncrypt, "ECC_nistP256_ChaChaPoly", 205));
    expect(chooseSecureEndpoint(r, { eccOnly: true })!.endpoint.index).toBe(2);
    expect(chooseSecureEndpoint(report(ep(1, SignAndEncrypt, "Basic256Sha256", 1)), { eccOnly: true })).toBeUndefined();
  });

  it("avoids deprecated policies and Sign-only endpoints when there is a choice", () => {
    const r = report(ep(1, SignAndEncrypt, "Basic128Rsa15", 250), ep(2, Sign, "Basic256Sha256", 240), ep(3, SignAndEncrypt, "Basic256Sha256", 10));
    expect(chooseSecureEndpoint(r)!.endpoint.index).toBe(3);
  });

  it("falls back to Sign, then to deprecated, and says so", () => {
    const c = chooseSecureEndpoint(report(ep(1, Sign, "Basic256", 5)))!;
    expect(c.endpoint.index).toBe(1);
    expect(c.reason).toMatch(/no SignAndEncrypt/);
    expect(c.reason).toMatch(/deprecated/);
  });

  it("skips policies this client cannot use, and gives up when nothing secure is left", () => {
    expect(chooseSecureEndpoint(report(ep(1, SignAndEncrypt, "ECC_brainpoolP384r1", 250), ep(2, SignAndEncrypt, "Basic256Sha256", 1)))!.endpoint.index).toBe(2);
    expect(chooseSecureEndpoint(report(ep(1, None, "None", 1)))).toBeUndefined();
  });
});

describe("--secure: command line", () => {
  it("defers the choice to the server's endpoints", () => {
    expect(resolveSecuritySettings({ secure: true }).auto).toEqual({ eccOnly: false });
    expect(resolveSecuritySettings({ secure: true, ecc: true }).auto).toEqual({ eccOnly: true });
  });
  it("refuses an explicit policy or mode", () => {
    expect(() => resolveSecuritySettings({ secure: true, P: "Basic256Sha256" })).toThrow(/--secure/);
    expect(() => resolveSecuritySettings({ secure: true, securityMode: "Sign" })).toThrow(/--secure/);
  });
});
