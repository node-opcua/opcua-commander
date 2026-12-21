import { describe, it, expect } from "vitest";
import { MessageSecurityMode } from "node-opcua-client";
import { chooseSecureEndpoint, EndpointReport, EndpointSummary, modesPickingEndpoint } from "../lib/model/endpoints.js";
import { connectCommands } from "../lib/view/endpoint_format.js";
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
    expect(chooseSecureEndpoint(r, { family: "ecc" })!.endpoint.index).toBe(2);
    expect(chooseSecureEndpoint(report(ep(1, SignAndEncrypt, "Basic256Sha256", 1)), { family: "ecc" })).toBeUndefined();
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

describe("--mode rsa", () => {
  it("only considers RSA endpoints, even when an ECC one has a higher level", () => {
    const r = report(ep(1, SignAndEncrypt, "ECC_nistP256_AesGcm", 250), ep(2, Sign, "Basic256Sha256", 100), ep(3, SignAndEncrypt, "Aes128_Sha256_RsaOaep", 200));
    expect(chooseSecureEndpoint(r, { family: "rsa" })!.endpoint.index).toBe(3);
    expect(chooseSecureEndpoint(report(ep(1, SignAndEncrypt, "ECC_nistP256", 9)), { family: "rsa" })).toBeUndefined();
  });
});

describe("--mode: command line", () => {
  it("auto, ecc and rsa defer the choice to the server's endpoints", () => {
    expect(resolveSecuritySettings({ mode: "auto" }).auto).toEqual({ family: "any", option: "--mode auto" });
    expect(resolveSecuritySettings({ mode: "ECC" }).auto).toEqual({ family: "ecc", option: "--mode ecc" });
    expect(resolveSecuritySettings({ mode: "rsa" }).auto).toEqual({ family: "rsa", option: "--mode rsa" });
  });
  it("none means no security, without asking the server", () => {
    const s = resolveSecuritySettings({ mode: "none" });
    expect(s.auto).toBeUndefined();
    expect(s.securityMode).toBe(None);
  });
  it("rejects an unknown mode, and the options it replaces", () => {
    expect(() => resolveSecuritySettings({ mode: "fast" })).toThrow(/auto, ecc, rsa, none/);
    expect(() => resolveSecuritySettings({ mode: "rsa", P: "Basic256Sha256" })).toThrow(/-P/);
    expect(() => resolveSecuritySettings({ mode: "auto", securityMode: "Sign" })).toThrow(/-s/);
    expect(() => resolveSecuritySettings({ mode: "ecc", ecc: true })).toThrow(/--ecc/);
    expect(() => resolveSecuritySettings({ mode: "auto", secure: true })).toThrow(/--secure/);
  });
});

describe("--secure: command line", () => {
  it("is --mode auto, and --mode ecc with --ecc", () => {
    expect(resolveSecuritySettings({ secure: true }).auto).toEqual({ family: "any", option: "--secure" });
    expect(resolveSecuritySettings({ secure: true, ecc: true }).auto).toEqual({ family: "ecc", option: "--secure --ecc" });
  });
  it("refuses an explicit policy or mode", () => {
    expect(() => resolveSecuritySettings({ secure: true, P: "Basic256Sha256" })).toThrow(/--secure/);
    expect(() => resolveSecuritySettings({ secure: true, securityMode: "Sign" })).toThrow(/--secure/);
  });
});

describe("connect commands of the endpoint viewer", () => {
  const r = report(
    ep(1, None, "None", 1),
    ep(2, SignAndEncrypt, "Basic256Sha256", 206),
    ep(3, SignAndEncrypt, "Aes256_Sha256_RsaPss", 207),
    ep(4, SignAndEncrypt, "ECC_nistP256_AesGcm", 205),
    ep(5, SignAndEncrypt, "ECC_nistP256", 205)
  );
  const [none, basic, pss, eccGcm, ecc] = r.endpoints;

  it("lists the --mode values that reach each endpoint", () => {
    expect(modesPickingEndpoint(r, pss)).toEqual(["auto", "rsa"]);
    expect(modesPickingEndpoint(r, eccGcm)).toEqual(["ecc"]);
    expect(modesPickingEndpoint(r, none)).toEqual(["none"]);
    expect(modesPickingEndpoint(r, basic)).toEqual([]);
    expect(modesPickingEndpoint(r, ecc)).toEqual([]);
  });

  it("puts the --mode commands first, then the exact command", () => {
    expect(connectCommands(r, pss)).toEqual([
      "opcua-commander -e opc.tcp://server:4840 --mode auto",
      "opcua-commander -e opc.tcp://server:4840 --mode rsa",
      "opcua-commander -e opc.tcp://server:4840 -s SignAndEncrypt -P Aes256_Sha256_RsaPss",
    ]);
    expect(connectCommands(r, none)).toEqual(["opcua-commander -e opc.tcp://server:4840 --mode none"]);
    expect(connectCommands(r, basic)).toEqual(["opcua-commander -e opc.tcp://server:4840 -s SignAndEncrypt -P Basic256Sha256"]);
  });
});
