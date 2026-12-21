process.env.TERM = "ansi";
import { describe, it, expect } from "vitest";
import { EndpointDescription, MessageSecurityMode } from "node-opcua-client";

import { buildEndpointReport, endpointsOutrankingBest } from "../lib/model/endpoints.js";
import { cipherText, connectCommands, endpointDetailLines, reportHeaderLines, tagPainter } from "../lib/view/endpoint_format.js";
import { describePolicy, guessPostQuantumPolicy, parseSecurityPolicy } from "../lib/security/security.js";

const URI = "http://opcfoundation.org/UA/SecurityPolicy#";
const strip = (s: string) => s.replace(/\{[^}]*\}/g, "");

/** the post-quantum policies offered by opcuademo.sterfive.com:26545 */
const DEMO_PQC = [
  "nistP256_MlKem768_AesGcm",
  "nistP256_Hybrid_MlKem768_AesGcm",
  "ECC_ML_KEM_nistP256_AesGcm",
  "ECC_ML_KEM_nistP256_ChaChaPoly",
];

describe("post-quantum policies (guessed from their names)", () => {
  it("recognises them as PQC instead of NONE", () => {
    for (const name of DEMO_PQC) {
      const info = describePolicy(URI + name);
      expect(info.family, name).toBe("pqc");
      expect(info.guessed).toBe(true);
      expect(info.supported).toBe(false);
      expect(info.status).toBe("experimental");
    }
    // the ECC and RSA policies are unchanged
    expect(describePolicy("ECC_nistP256_AesGcm").family).toBe("ecc");
    expect(describePolicy("ECC_nistP256_AesGcm").guessed).toBeUndefined();
    expect(describePolicy("Aes256_Sha256_RsaPss").family).toBe("rsa");
    expect(describePolicy("None").family).toBe("none");
  });

  it("reads the algorithms from the name", () => {
    const plain = guessPostQuantumPolicy("nistP256_MlKem768_AesGcm");
    expect(plain.keyExchange).toBe("ML-KEM-768");
    expect(plain.signature).toBe("ECDSA NIST P-256");
    expect(plain.curve).toBe("NIST P-256 (secp256r1)");
    expect(plain.encryption).toBe("AES-GCM (AEAD)");
    expect(plain.postQuantum).toMatch(/signatures stay classical \(ECDSA NIST P-256\)/);

    const hybrid = guessPostQuantumPolicy("nistP256_Hybrid_MlKem768_AesGcm");
    expect(hybrid.keyExchange).toBe("ECDH NIST P-256 + ML-KEM-768 (hybrid)");

    // an ECC_ policy that adds ML-KEM keeps its ECDH: hybrid; no size named: ML-KEM-768
    const ecc = guessPostQuantumPolicy("ECC_ML_KEM_nistP256_ChaChaPoly");
    expect(ecc.keyExchange).toBe("ECDH NIST P-256 + ML-KEM-768 (hybrid)");
    expect(ecc.encryption).toBe("ChaCha20-Poly1305 (AEAD)");

    // other spellings
    expect(guessPostQuantumPolicy("X25519_MLKEM1024_Aes256Gcm").keyExchange).toBe("ML-KEM-1024");
    expect(guessPostQuantumPolicy("X25519_MLKEM1024_Aes256Gcm").encryption).toBe("AES-256-GCM (AEAD)");
    expect(guessPostQuantumPolicy("Hybrid_x25519_MlKem768_ChaChaPoly").keyExchange).toBe("X25519 + ML-KEM-768 (hybrid)");
    expect(guessPostQuantumPolicy("Kyber768_AesGcm").keyExchange).toBe("Kyber-768 (draft ML-KEM)");

    const full = guessPostQuantumPolicy("MlKem1024_MlDsa87_Aes256Gcm");
    expect(full.signature).toBe("ML-DSA-87");
    expect(full.postQuantum).toBe("key exchange and signatures are post-quantum");
    expect(guessPostQuantumPolicy("nistP384_Hybrid_MlKem1024_MlDsa87_AesGcm").signature).toBe(
      "ECDSA NIST P-384 + ML-DSA-87 (composite)"
    );
    expect(guessPostQuantumPolicy("SlhDsa_RsaOaep").postQuantum).toMatch(/post-quantum signatures/);
  });

  it("explains why -P refuses a post-quantum policy", () => {
    expect(() => parseSecurityPolicy("nistP256_Hybrid_MlKem768_AesGcm")).toThrow(/post-quantum security policy: opcua-commander cannot use it yet/);
    expect(() => parseSecurityPolicy("Foo")).toThrow(/Unknown security policy/);
  });

  describe("in an endpoint report", () => {
    const ep = (policy: string, mode: MessageSecurityMode, securityLevel: number) =>
      new EndpointDescription({
        endpointUrl: "opc.tcp://demo:26545",
        securityMode: mode,
        securityPolicyUri: URI + policy,
        securityLevel,
        server: { applicationUri: "urn:demo", applicationName: { text: "Demo" } },
      });
    const S = MessageSecurityMode.Sign;
    const SE = MessageSecurityMode.SignAndEncrypt;
    const report = buildEndpointReport("opc.tcp://demo:26545", [
      ep("None", MessageSecurityMode.None, 1),
      ep("ECC_nistP256_AesGcm", SE, 205),
      ep("Aes256_Sha256_RsaPss", SE, 207),
      ep("nistP256_MlKem768_AesGcm", S, 106),
      ep("nistP256_MlKem768_AesGcm", SE, 206),
      ep("nistP256_Hybrid_MlKem768_AesGcm", SE, 208),
      ep("ECC_ML_KEM_nistP256_AesGcm", SE, 208),
    ]);

    it("lists the PQC policies and keeps --mode auto on what the client supports", () => {
      expect(report.hasPqc).toBe(true);
      expect(report.pqcPolicies).toEqual(["nistP256_MlKem768_AesGcm", "nistP256_Hybrid_MlKem768_AesGcm", "ECC_ML_KEM_nistP256_AesGcm"]);
      expect(report.best?.policy.name).toBe("Aes256_Sha256_RsaPss");
      expect(endpointsOutrankingBest(report).map((e) => e.index)).toEqual([6, 7]);
    });

    it("says so in the header", () => {
      const text = reportHeaderLines(report, tagPainter).map(strip).join("\n");
      expect(text).toContain("✔ PQC (3 post-quantum policies)");
      expect(text).toContain("not standard yet: details guessed from the names");
      expect(text).toContain("the server ranks #6 nistP256_Hybrid_MlKem768_AesGcm (level 208) and 1 more higher, but this client cannot use them");
    });

    it("describes a PQC endpoint without offering a command that cannot work", () => {
      const hybrid = report.endpoints[5];
      expect(cipherText(hybrid)).toBe("~ ECDH NIST P-256 + ML-KEM-768 · AES-GCM (AEAD)");
      expect(connectCommands(report, hybrid)).toEqual([]);
      const text = endpointDetailLines(hybrid, tagPainter, false, report).map(strip).join("\n");
      expect(text).toContain("Endpoint #6  PQC");
      expect(text).toContain("Key exchange  ECDH NIST P-256 + ML-KEM-768 (hybrid)");
      expect(text).toContain("Quantum       post-quantum key exchange");
      expect(text).toContain("not standard yet: details guessed from the name");
      expect(text).toContain("opcua-commander does not support nistP256_Hybrid_MlKem768_AesGcm");
      expect(text).not.toContain("-P nistP256_Hybrid");
    });
  });
});
