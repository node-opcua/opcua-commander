/**
 * Security policy catalogue for opcua-commander.
 *
 * Knows every OPC UA SecurityPolicy a server may advertise (the RSA family, the
 * ECC family of OPC 10000-7 and the obsolete ones), which of them this client
 * can actually use, and how to explain them to a human.
 *
 * The ECC policies come from the package `node-opcua-security-ecc`: importing it
 * registers ECC_nistP256, ECC_nistP256_AesGcm and ECC_nistP256_ChaChaPoly.
 * It registers the P-384 policies too, and opcua-commander does not offer them.
 */
import "node-opcua-security-ecc";
import { eccSecurityPolicies, getCryptoFactory, MessageSecurityMode, SecurityPolicy } from "node-opcua-client";

/** "none" is SecurityPolicy None only; "unknown" is a policy whose name says nothing about its keys */
export type PolicyFamily = "none" | "rsa" | "ecc" | "pqc" | "unknown";
export type PolicyStatus = "insecure" | "deprecated" | "standard" | "recommended" | "experimental" | "unknown";

export interface PolicyInfo {
  /** the short name, e.g. `ECC_nistP256_AesGcm` */
  name: string;
  /** the full URI, e.g. `http://opcfoundation.org/UA/SecurityPolicy#ECC_nistP256_AesGcm` */
  uri: string;
  family: PolicyFamily;
  status: PolicyStatus;
  /** true when this build of opcua-commander can open a SecureChannel with it */
  supported: boolean;
  /** elliptic curve, for an ECC policy */
  curve?: string;
  signature?: string;
  keyExchange?: string;
  encryption?: string;
  /**
   * true when the details above are read from the policy name rather than known:
   * the post-quantum policies are not standardised by the OPC Foundation yet, so
   * each server names them its own way.
   */
  guessed?: boolean;
  /** for a post-quantum policy: what it protects against a quantum computer, and what not */
  postQuantum?: string;
}

const POLICY_URI_PREFIX = "http://opcfoundation.org/UA/SecurityPolicy#";

/** in the order of the help texts: node-opcua has no such order */
const RSA_POLICIES = ["Basic128Rsa15", "Basic256", "Basic256Sha256", "Aes128_Sha256_RsaOaep", "Aes256_Sha256_RsaPss"];

/** opcua-commander makes an ECC certificate on the curve P-256 only */
export const ECC_POLICIES: readonly string[] = eccSecurityPolicies
  .filter((policy) => getCryptoFactory(policy)?.certificateCurves?.includes("prime256v1"))
  .map(policyShortName);

/** The policies this client can use, in the order they are offered in help texts. */
export const SUPPORTED_POLICIES: readonly string[] = ["None", ...RSA_POLICIES, ...ECC_POLICIES];

/** The policy picked by `--ecc` when no ECC policy is named. */
export const DEFAULT_ECC_POLICY = "ECC_nistP256_AesGcm";

const CURVES: Record<string, string> = {
  nistP256: "NIST P-256 (secp256r1)",
  nistP384: "NIST P-384 (secp384r1)",
  brainpoolP256r1: "brainpoolP256r1",
  brainpoolP384r1: "brainpoolP384r1",
  curve25519: "Curve25519 (Ed25519/X25519)",
  curve448: "Curve448 (Ed448/X448)",
};

/**
 * "deprecated" when node-opcua calls the policy obsolete. For the RSA policies only:
 * node-opcua calls ECC_nistP256 obsolete too, and it stays "experimental" here.
 */
function statusOf(policy: SecurityPolicy, otherwise: PolicyStatus): PolicyStatus {
  return getCryptoFactory(policy)?.obsolete ? "deprecated" : otherwise;
}

const KNOWN: Record<string, Omit<PolicyInfo, "name" | "uri" | "supported">> = {
  None: { family: "none", status: "insecure", encryption: "none - messages are neither signed nor encrypted" },
  Basic128Rsa15: {
    family: "rsa",
    status: statusOf(SecurityPolicy.Basic128Rsa15, "standard"),
    signature: "RSA PKCS#1 v1.5 SHA-1",
    keyExchange: "RSA PKCS#1 v1.5",
    encryption: "AES-128-CBC + HMAC-SHA1",
  },
  Basic256: {
    family: "rsa",
    status: statusOf(SecurityPolicy.Basic256, "standard"),
    signature: "RSA PKCS#1 v1.5 SHA-1",
    keyExchange: "RSA-OAEP (SHA-1)",
    encryption: "AES-256-CBC + HMAC-SHA1",
  },
  Basic256Sha256: {
    family: "rsa",
    status: statusOf(SecurityPolicy.Basic256Sha256, "standard"),
    signature: "RSA PKCS#1 v1.5 SHA-256",
    keyExchange: "RSA-OAEP (SHA-1)",
    encryption: "AES-256-CBC + HMAC-SHA256",
  },
  Aes128_Sha256_RsaOaep: {
    family: "rsa",
    status: statusOf(SecurityPolicy.Aes128_Sha256_RsaOaep, "standard"),
    signature: "RSA PKCS#1 v1.5 SHA-256",
    keyExchange: "RSA-OAEP (SHA-1)",
    encryption: "AES-128-CBC + HMAC-SHA256",
  },
  Aes256_Sha256_RsaPss: {
    family: "rsa",
    status: statusOf(SecurityPolicy.Aes256_Sha256_RsaPss, "recommended"),
    signature: "RSA-PSS SHA-256",
    keyExchange: "RSA-OAEP (SHA-256)",
    encryption: "AES-256-CBC + HMAC-SHA256",
  },
};

function eccSymmetric(variant: string | undefined): string {
  switch (variant) {
    case "AesGcm":
      return "AES-128-GCM (AEAD)";
    case "ChaChaPoly":
      return "ChaCha20-Poly1305 (AEAD)";
    default:
      return "AES-128-CBC + HMAC-SHA256";
  }
}

/** anything in a policy name that says "post-quantum" */
const PQC_MARKERS = /ml[-_]?kem|kyber|ml[-_]?dsa|dilithium|slh[-_]?dsa|sphincs|falcon|frodo|hqc|mceliece|hybrid|pqc|post[-_]?quantum/i;

export function isPostQuantumName(name: string): boolean {
  return PQC_MARKERS.test(name);
}

function findCurve(name: string): { key: string; label: string } | undefined {
  const m = /(nistP256|nistP384|nistP521|brainpoolP256r1|brainpoolP384r1|curve25519|curve448|x25519|x448|p256|p384)/i.exec(name);
  if (!m) {
    return undefined;
  }
  const key = m[1];
  const aliases: Record<string, string> = {
    p256: "nistP256",
    p384: "nistP384",
    nistp521: "nistP521",
    x25519: "curve25519",
    x448: "curve448",
  };
  const canonical = aliases[key.toLowerCase()] ?? Object.keys(CURVES).find((k) => k.toLowerCase() === key.toLowerCase()) ?? key;
  return { key: canonical, label: CURVES[canonical] || (canonical === "nistP521" ? "NIST P-521 (secp521r1)" : canonical) };
}

function ecdhName(curve: { key: string; label: string }): string {
  if (curve.key === "curve25519") return "X25519";
  if (curve.key === "curve448") return "X448";
  return `ECDH ${curve.label.split(" (")[0]}`;
}

function ecdsaName(curve: { key: string; label: string }): string {
  if (curve.key === "curve25519") return "EdDSA (Ed25519)";
  if (curve.key === "curve448") return "EdDSA (Ed448)";
  return `ECDSA ${curve.label.split(" (")[0]}`;
}

/**
 * Best guess at a post-quantum policy from its name alone, e.g.
 * `nistP256_Hybrid_MlKem768_AesGcm` or `ECC_ML_KEM_nistP256_ChaChaPoly`.
 *
 * - `MlKem768`, `ML_KEM_1024`, `Kyber512`: the key encapsulation (FIPS 203); ML-KEM-768
 *   when no parameter set is named, the usual choice.
 * - `Hybrid`, or an `ECC_` policy that adds ML-KEM: ECDH on the named curve combined
 *   with ML-KEM, so the channel stays safe if either one is broken.
 * - `MlDsa65`, `SlhDsa`, `Falcon`: a post-quantum signature; otherwise the signature is
 *   the classical one of the named curve (ECDSA) or RSA.
 * - `AesGcm`, `Aes256Gcm`, `ChaChaPoly`: the symmetric cipher.
 */
export function guessPostQuantumPolicy(name: string): Omit<PolicyInfo, "name" | "uri" | "supported"> {
  const curve = findCurve(name);

  let kem: string | undefined;
  const mlkem = /ml[-_]?kem[-_]?(512|768|1024)?/i.exec(name);
  const kyber = /kyber[-_]?(512|768|1024)?/i.exec(name);
  if (mlkem) {
    kem = `ML-KEM-${mlkem[1] ?? "768"}`;
  } else if (kyber) {
    kem = `Kyber-${kyber[1] ?? "768"} (draft ML-KEM)`;
  } else if (/frodo/i.test(name)) {
    kem = "FrodoKEM";
  } else if (/hqc/i.test(name)) {
    kem = "HQC";
  } else if (/mceliece/i.test(name)) {
    kem = "Classic McEliece";
  }

  let pqSignature: string | undefined;
  const mldsa = /ml[-_]?dsa[-_]?(44|65|87)?/i.exec(name);
  const dilithium = /dilithium[-_]?(2|3|5)?/i.exec(name);
  const falcon = /falcon[-_]?(512|1024)?/i.exec(name);
  if (mldsa) {
    pqSignature = `ML-DSA-${mldsa[1] ?? "65"}`;
  } else if (dilithium) {
    pqSignature = `Dilithium${dilithium[1] ?? "3"} (draft ML-DSA)`;
  } else if (/slh[-_]?dsa|sphincs/i.test(name)) {
    pqSignature = "SLH-DSA (SPHINCS+)";
  } else if (falcon) {
    pqSignature = `Falcon-${falcon[1] ?? "512"}`;
  }

  const hybrid = /hybrid/i.test(name) || (/^ECC_/i.test(name) && !!kem && !!curve);

  const classicalSignature = curve ? ecdsaName(curve) : /rsa/i.test(name) ? "RSA" : undefined;
  let signature: string | undefined;
  if (pqSignature && classicalSignature && hybrid) {
    signature = `${classicalSignature} + ${pqSignature} (composite)`;
  } else {
    signature = pqSignature ?? classicalSignature;
  }

  let keyExchange: string | undefined;
  if (kem && curve && hybrid) {
    keyExchange = `${ecdhName(curve)} + ${kem} (hybrid)`;
  } else if (kem) {
    keyExchange = kem;
  } else if (curve) {
    keyExchange = `${ecdhName(curve)} (ephemeral keys)`;
  }

  let encryption: string | undefined;
  const aesGcm = /aes[-_]?(128|192|256)?[-_]?gcm/i.exec(name);
  if (aesGcm) {
    encryption = `AES${aesGcm[1] ? "-" + aesGcm[1] : ""}-GCM (AEAD)`;
  } else if (/chacha/i.test(name)) {
    encryption = "ChaCha20-Poly1305 (AEAD)";
  } else if (/aes[-_]?(128|256)?[-_]?cbc/i.test(name)) {
    encryption = "AES-CBC + HMAC";
  }

  let postQuantum: string;
  if (kem && pqSignature) {
    postQuantum = "key exchange and signatures are post-quantum";
  } else if (kem) {
    postQuantum =
      "post-quantum key exchange: recorded traffic stays secret against a future quantum computer; " +
      `the signatures stay classical${signature ? " (" + signature + ")" : ""}`;
  } else if (pqSignature) {
    postQuantum = "post-quantum signatures; the key exchange stays classical";
  } else {
    postQuantum = "named as post-quantum, but the name does not say which algorithms";
  }

  return {
    family: "pqc",
    status: "experimental",
    guessed: true,
    curve: curve?.label,
    signature,
    keyExchange,
    encryption,
    postQuantum,
  };
}

export function policyShortName(uriOrName: string | undefined | null): string {
  if (!uriOrName) {
    return "None";
  }
  const hash = uriOrName.lastIndexOf("#");
  return hash >= 0 ? uriOrName.substring(hash + 1) : uriOrName;
}

/** Everything opcua-commander knows about a policy, from its URI or short name. */
export function describePolicy(uriOrName: string | undefined | null): PolicyInfo {
  const name = policyShortName(uriOrName);
  const uri = POLICY_URI_PREFIX + name;
  const supported = SUPPORTED_POLICIES.includes(name);

  const known = KNOWN[name];
  if (known) {
    return { name, uri, supported, ...known };
  }

  // not standard yet: each server names them its own way, so read what the name says
  if (isPostQuantumName(name)) {
    return { name, uri, supported, ...guessPostQuantumPolicy(name) };
  }

  // ECC_<curve>[_<variant>] : ECC_nistP256, ECC_brainpoolP384r1_AesGcm, ECC_curve25519_ChaChaPoly ...
  const ecc = /^ECC_([A-Za-z0-9]+?)(?:_(AesGcm|ChaChaPoly))?$/.exec(name);
  if (ecc) {
    const [, curveKey, variant] = ecc;
    const isEdwards = curveKey === "curve25519" || curveKey === "curve448";
    return {
      name,
      uri,
      supported,
      family: "ecc",
      status: "experimental",
      curve: CURVES[curveKey] || curveKey,
      signature: isEdwards ? (curveKey === "curve25519" ? "EdDSA (Ed25519)" : "EdDSA (Ed448)") : `ECDSA-${curveKey.includes("384") ? "SHA384" : "SHA256"}`,
      keyExchange: `ECDH (ephemeral keys) + HKDF`,
      encryption: eccSymmetric(variant),
    };
  }

  // not in the catalogue: the name may still tell the key family (RSA_DH_AesGcm), nothing else is known
  const family = /^basic|rsa/i.test(name) ? "rsa" : /^ecc_/i.test(name) ? "ecc" : "unknown";
  return { name, uri, supported, family, status: "unknown" };
}

export function isEccPolicy(uriOrName: string | undefined | null): boolean {
  return describePolicy(uriOrName).family === "ecc";
}

/**
 * Turn what the user typed into a SecurityPolicy. Case does not matter, and the
 * full URI is accepted too. Throws a helpful error for anything unknown.
 */
export function parseSecurityPolicy(input: string | undefined | null): SecurityPolicy | undefined {
  if (input === undefined || input === null || `${input}`.trim() === "") {
    return undefined;
  }
  const wanted = policyShortName(`${input}`.trim()).toLowerCase();
  const name = SUPPORTED_POLICIES.find((n) => n.toLowerCase() === wanted);
  if (!name && isPostQuantumName(wanted)) {
    throw new Error(
      `"${input}" is a post-quantum security policy: opcua-commander cannot use it yet, ` +
        `node-opcua has no post-quantum SecureChannel.\n` +
        `Valid policies are: ${SUPPORTED_POLICIES.join(", ")}`
    );
  }
  if (!name) {
    throw new Error(
      `Unknown security policy "${input}".\n` + `Valid policies are: ${SUPPORTED_POLICIES.join(", ")}`
    );
  }
  return SecurityPolicy[name as keyof typeof SecurityPolicy];
}

const MODES: Record<string, MessageSecurityMode> = {
  none: MessageSecurityMode.None,
  sign: MessageSecurityMode.Sign,
  signandencrypt: MessageSecurityMode.SignAndEncrypt,
  // friendly aliases
  "sign&encrypt": MessageSecurityMode.SignAndEncrypt,
  "sign+encrypt": MessageSecurityMode.SignAndEncrypt,
  encrypt: MessageSecurityMode.SignAndEncrypt,
};

export function parseSecurityMode(input: string | undefined | null): MessageSecurityMode | undefined {
  if (input === undefined || input === null || `${input}`.trim() === "") {
    return undefined;
  }
  const mode = MODES[`${input}`.trim().toLowerCase()];
  if (mode === undefined) {
    throw new Error(`Unknown security mode "${input}".\nValid modes are: None, Sign, SignAndEncrypt`);
  }
  return mode;
}

export function securityModeName(mode: MessageSecurityMode | number | string | undefined): string {
  if (typeof mode === "string") {
    return mode;
  }
  switch (mode) {
    case MessageSecurityMode.None:
      return "None";
    case MessageSecurityMode.Sign:
      return "Sign";
    case MessageSecurityMode.SignAndEncrypt:
      return "SignAndEncrypt";
    default:
      return "Invalid";
  }
}

export interface SecurityOptions {
  securityMode?: string;
  securityPolicy?: string;
  P?: string;
  ecc?: boolean;
  /** pick the mode and policy from what the server offers (= `--mode auto`) */
  secure?: boolean;
  /** `--mode auto|ecc|rsa|none` */
  mode?: string;
}

/**
 * `--mode`: which security opcua-commander should use, without naming a policy.
 * - `auto`: the most secure endpoint both sides support, RSA first, ECC when there is nothing else
 * - `ecc`:  the most secure ECC endpoint (Elliptic Curve Cryptography)
 * - `rsa`:  the most secure RSA endpoint
 * - `none`: no security (SecurityPolicy None, MessageSecurityMode None)
 */
export type ConnectionMode = "auto" | "ecc" | "rsa" | "none";
export const CONNECTION_MODES: readonly ConnectionMode[] = ["auto", "ecc", "rsa", "none"];

/** the key family `--mode` restricts the choice of endpoint to */
export type EndpointFamily = "any" | "rsa" | "ecc";

export function parseConnectionMode(input: string | undefined | null): ConnectionMode | undefined {
  if (input === undefined || input === null || `${input}`.trim() === "") {
    return undefined;
  }
  const mode = `${input}`.trim().toLowerCase() as ConnectionMode;
  if (!CONNECTION_MODES.includes(mode)) {
    throw new Error(`Unknown --mode "${input}".\nValid modes are: ${CONNECTION_MODES.join(", ")}`);
  }
  return mode;
}

export interface SecuritySettings {
  securityMode: MessageSecurityMode;
  securityPolicy: SecurityPolicy;
  /** notes worth showing to the user, e.g. a mode that was picked for them */
  notes: string[];
  /**
   * set by `--mode auto|ecc|rsa` (or `--secure [--ecc]`): the mode and policy are not
   * known yet, they are chosen from the server's endpoints (see chooseSecureEndpoint).
   * `option` is what the user typed, for messages.
   */
  auto?: { family: EndpointFamily; option: string };
}

/**
 * Work out the security mode and policy from the command line.
 *
 * - `--ecc` asks for an ECC SecureChannel: ECC_nistP256_AesGcm and SignAndEncrypt,
 *   unless another ECC policy or mode is named.
 * - a security policy without a mode means SignAndEncrypt.
 * - contradictions (a secure mode without a policy, `--ecc` with an RSA policy ...)
 *   are reported instead of silently falling back to an insecure connection.
 */
export function resolveSecuritySettings(argv: SecurityOptions): SecuritySettings {
  const notes: string[] = [];
  const policyInput = argv.securityPolicy ?? argv.P;
  let policy = parseSecurityPolicy(policyInput);
  let mode = parseSecurityMode(argv.securityMode);

  const connectionMode = parseConnectionMode(argv.mode);
  if (connectionMode !== undefined) {
    const others = [
      argv.secure && "--secure",
      argv.ecc && "--ecc",
      policy !== undefined && "-P / -y",
      mode !== undefined && "-s",
    ].filter(Boolean);
    if (others.length) {
      throw new Error(
        `--mode ${connectionMode} cannot be combined with ${others.join(", ")}: --mode picks the security mode and policy itself.\n` +
          `To choose a policy yourself, use -P (and -s) without --mode.`
      );
    }
    if (connectionMode === "none") {
      return { securityMode: MessageSecurityMode.None, securityPolicy: SecurityPolicy.None, notes };
    }
    return {
      securityMode: MessageSecurityMode.None,
      securityPolicy: SecurityPolicy.None,
      notes,
      auto: { family: connectionMode === "auto" ? "any" : connectionMode, option: `--mode ${connectionMode}` },
    };
  }

  if (argv.secure) {
    if (policy !== undefined || mode !== undefined) {
      throw new Error(`--secure picks the security mode and policy from what the server offers: drop -s / -P / -y, or drop --secure.`);
    }
    return {
      securityMode: MessageSecurityMode.None,
      securityPolicy: SecurityPolicy.None,
      notes,
      auto: argv.ecc ? { family: "ecc", option: "--secure --ecc" } : { family: "any", option: "--secure" },
    };
  }

  if (argv.ecc) {
    if (policy === undefined) {
      policy = SecurityPolicy[DEFAULT_ECC_POLICY as keyof typeof SecurityPolicy];
    } else if (!isEccPolicy(policy)) {
      throw new Error(
        `--ecc cannot be combined with the RSA security policy ${policyShortName(policy)}.\n` +
          `ECC policies are: ${ECC_POLICIES.join(", ")}`
      );
    }
    if (mode === MessageSecurityMode.None) {
      throw new Error(`--ecc needs a secure channel: use -s Sign or -s SignAndEncrypt (not None)`);
    }
  }

  if (policy !== undefined && policy !== SecurityPolicy.None && mode === undefined) {
    mode = MessageSecurityMode.SignAndEncrypt;
    if (!argv.ecc) {
      notes.push(`security mode not specified: using SignAndEncrypt with ${policyShortName(policy)}`);
    }
  }

  mode = mode ?? MessageSecurityMode.None;
  policy = policy ?? SecurityPolicy.None;

  if (mode !== MessageSecurityMode.None && policy === SecurityPolicy.None) {
    throw new Error(
      `Security mode ${securityModeName(mode)} needs a security policy.\n` +
        `Try -P Basic256Sha256, -P Aes256_Sha256_RsaPss or --ecc (ECC_nistP256_AesGcm).`
    );
  }
  if (mode === MessageSecurityMode.None && policy !== SecurityPolicy.None) {
    throw new Error(
      `Security policy ${policyShortName(policy)} cannot be used with security mode None.\n` + `Use -s Sign or -s SignAndEncrypt.`
    );
  }
  return { securityMode: mode, securityPolicy: policy, notes };
}

/** A one-line description of a connection's security, with blessed tags. */
export function securityBadgeTags(mode: MessageSecurityMode, policy: string): string {
  const info = describePolicy(policy);
  const family =
    info.family === "pqc"
      ? "{accent-fg}{bold} PQC {/bold}{/accent-fg}"
      : info.family === "ecc"
      ? "{ecc-fg}{bold} ECC {/bold}{/ecc-fg}"
      : info.family === "rsa"
        ? "{rsa-fg}{bold} RSA {/bold}{/rsa-fg}"
        : info.family === "unknown"
        ? "{warn-fg}{bold} UNKNOWN {/bold}{/warn-fg}"
        : "{error-fg}{bold} UNSECURED {/bold}{/error-fg}";
  if (info.family === "none") {
    return family;
  }
  return `${family}{text-fg}${securityModeName(mode)} · ${info.name}{/text-fg}`;
}
