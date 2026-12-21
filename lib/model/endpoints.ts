/**
 * Endpoint discovery and description: what a server offers (security modes,
 * policies, RSA vs ECC, user tokens, server certificates) in a shape that the
 * endpoint viewer and the `--endpoints` listing can render.
 */
import { X509Certificate } from "crypto";
import { split_der } from "node-opcua-crypto";
import {
  EndpointDescription,
  MessageSecurityMode,
  OPCUAClient,
  UserTokenType,
} from "node-opcua-client";
import type { OPCUACertificateManager } from "node-opcua-certificate-manager";

import {
  ConnectionMode,
  DEFAULT_ECC_POLICY,
  describePolicy,
  EndpointFamily,
  PolicyInfo,
  securityModeName,
  SUPPORTED_POLICIES,
} from "../security/security.js";

export interface CertificateSummary {
  subject: string;
  commonName: string;
  issuer: string;
  selfSigned: boolean;
  validFrom: Date;
  validTo: Date;
  daysLeft: number;
  /** "rsa", "ec", "ed25519" ... */
  keyType: string;
  /** e.g. "RSA 2048 bits" or "EC prime256v1" */
  keyDescription: string;
  sha1Thumbprint: string;
  sha256Fingerprint: string;
  applicationUri?: string;
  dnsNames: string[];
  /** number of certificates in the chain sent by the server */
  chainLength: number;
}

export interface UserTokenSummary {
  type: string;
  policyId: string;
  securityPolicy?: string;
}

export interface EndpointSummary {
  index: number;
  endpointUrl: string;
  securityMode: MessageSecurityMode;
  securityModeName: string;
  policy: PolicyInfo;
  securityLevel: number;
  transportProfile: string;
  userTokens: UserTokenSummary[];
  serverCertificate?: CertificateSummary;
  serverCertificateError?: string;
}

export interface ServerSummary {
  applicationName: string;
  applicationUri: string;
  productUri: string;
  applicationType: string;
  discoveryUrls: string[];
}

export interface EndpointReport {
  endpointUrl: string;
  server?: ServerSummary;
  endpoints: EndpointSummary[];
  hasRsa: boolean;
  hasEcc: boolean;
  /** ECC policies offered by the server */
  eccPolicies: string[];
  hasPqc: boolean;
  /** post-quantum policies offered by the server (not standard yet: their details are guessed from their names) */
  pqcPolicies: string[];
  /** the endpoint `--mode auto` connects to */
  best?: EndpointSummary;
}

const KEY_CURVE_NAMES: Record<string, string> = {
  prime256v1: "prime256v1 / NIST P-256",
  secp384r1: "secp384r1 / NIST P-384",
  secp521r1: "secp521r1 / NIST P-521",
};

function formatFingerprint(fp: string): string {
  return fp.toUpperCase();
}

function extractCN(dn: string): string {
  const m = /(?:^|\n|,\s*)CN=([^\n,]+)/.exec(dn);
  return m ? m[1].trim() : dn.split("\n")[0];
}

/** Read a DER certificate (or a chain of DER certificates) into a summary. */
export function describeCertificate(der: Buffer | Uint8Array | null | undefined): CertificateSummary | undefined {
  if (!der || der.length === 0) {
    return undefined;
  }
  const buffer = Buffer.from(der);
  const chain = split_der(buffer);
  const x509 = new X509Certificate(chain[0]);

  const pk = x509.publicKey;
  const keyType = pk.asymmetricKeyType || "unknown";
  const details = pk.asymmetricKeyDetails || {};
  let keyDescription: string;
  if (keyType === "rsa" || keyType === "rsa-pss") {
    keyDescription = `${keyType.toUpperCase()} ${details.modulusLength ?? "?"} bits`;
  } else if (keyType === "ec") {
    const curve = details.namedCurve || "unknown curve";
    keyDescription = `EC ${KEY_CURVE_NAMES[curve] || curve}`;
  } else {
    keyDescription = keyType.toUpperCase();
  }

  const san = x509.subjectAltName || "";
  const uriMatch = /URI:([^,]+)/.exec(san);
  const dnsNames = [...san.matchAll(/DNS:([^,]+)/g)].map((m) => m[1].trim());

  const validFrom = new Date(x509.validFrom);
  const validTo = new Date(x509.validTo);
  const daysLeft = Math.floor((validTo.getTime() - Date.now()) / (24 * 3600 * 1000));

  return {
    subject: x509.subject.replace(/\n/g, ", "),
    commonName: extractCN(x509.subject),
    issuer: x509.issuer.replace(/\n/g, ", "),
    selfSigned: x509.subject === x509.issuer,
    validFrom,
    validTo,
    daysLeft,
    keyType,
    keyDescription,
    sha1Thumbprint: formatFingerprint(x509.fingerprint),
    sha256Fingerprint: formatFingerprint(x509.fingerprint256),
    applicationUri: uriMatch ? uriMatch[1].trim() : undefined,
    dnsNames,
    chainLength: chain.length,
  };
}

function userTokenTypeName(type: UserTokenType): string {
  switch (type) {
    case UserTokenType.Anonymous:
      return "Anonymous";
    case UserTokenType.UserName:
      return "UserName";
    case UserTokenType.Certificate:
      return "Certificate";
    case UserTokenType.IssuedToken:
      return "IssuedToken";
    default:
      return `Unknown(${type})`;
  }
}

function transportProfileName(uri: string | null | undefined): string {
  if (!uri) {
    return "";
  }
  const short = uri.substring(uri.lastIndexOf("/") + 1);
  return short.replace(/^uatcp-uasc-uabinary$/i, "UA-TCP · UA-SC · UA-Binary").replace(/^https-uabinary$/i, "HTTPS · UA-Binary");
}

export function summarizeEndpoint(endpoint: EndpointDescription, index: number): EndpointSummary {
  let serverCertificate: CertificateSummary | undefined;
  let serverCertificateError: string | undefined;
  try {
    serverCertificate = describeCertificate(endpoint.serverCertificate);
  } catch (err) {
    serverCertificateError = (err as Error).message;
  }
  return {
    index,
    endpointUrl: endpoint.endpointUrl || "",
    securityMode: endpoint.securityMode,
    securityModeName: securityModeName(endpoint.securityMode),
    policy: describePolicy(endpoint.securityPolicyUri),
    securityLevel: endpoint.securityLevel,
    transportProfile: transportProfileName(endpoint.transportProfileUri),
    userTokens: (endpoint.userIdentityTokens || []).map((t) => ({
      type: userTokenTypeName(t.tokenType),
      policyId: t.policyId || "",
      securityPolicy: t.securityPolicyUri ? describePolicy(t.securityPolicyUri).name : undefined,
    })),
    serverCertificate,
    serverCertificateError,
  };
}

const applicationTypeNames = ["Server", "Client", "ClientAndServer", "DiscoveryServer"];

export function buildEndpointReport(endpointUrl: string, endpoints: EndpointDescription[]): EndpointReport {
  const summaries = endpoints.map((e, i) => summarizeEndpoint(e, i + 1));
  const first = endpoints[0];
  const server: ServerSummary | undefined = first?.server
    ? {
        applicationName: first.server.applicationName?.text || "",
        applicationUri: first.server.applicationUri || "",
        productUri: first.server.productUri || "",
        applicationType: applicationTypeNames[first.server.applicationType] || `${first.server.applicationType}`,
        discoveryUrls: (first.server.discoveryUrls || []).filter((u): u is string => !!u),
      }
    : undefined;

  const policiesOf = (family: string) => [...new Set(summaries.filter((s) => s.policy.family === family).map((s) => s.policy.name))];
  const eccPolicies = policiesOf("ecc");
  const pqcPolicies = policiesOf("pqc");
  const report: EndpointReport = {
    endpointUrl,
    server,
    endpoints: summaries,
    hasRsa: summaries.some((s) => s.policy.family === "rsa"),
    hasEcc: eccPolicies.length > 0,
    eccPolicies,
    hasPqc: pqcPolicies.length > 0,
    pqcPolicies,
  };
  report.best = chooseSecureEndpoint(report)?.endpoint;
  return report;
}

export function findMatchingEndpoint(
  report: EndpointReport,
  securityMode: MessageSecurityMode,
  securityPolicyUri: string
): EndpointSummary | undefined {
  return report.endpoints.find((e) => e.securityMode === securityMode && e.policy.uri === securityPolicyUri);
}

export interface SecureChoice {
  endpoint: EndpointSummary;
  /** why this endpoint was picked, for the user */
  reason: string;
}

/**
 * The endpoint that `--mode auto|ecc|rsa` (and `--secure`) connects to: the most
 * secure endpoint that both the server and this client support.
 *
 * 1. a secured endpoint (Sign or SignAndEncrypt) whose policy this client supports;
 * 2. SignAndEncrypt rather than Sign, and a current policy rather than a deprecated one
 *    (Basic128Rsa15, Basic256), each only when there is a choice;
 * 3. RSA rather than ECC, because RSA is what every OPC UA stack speaks and the ECC
 *    policies are still experimental: ECC is picked only when the server offers nothing
 *    else. `family` "ecc" (`--mode ecc`) or "rsa" (`--mode rsa`) only considers that family;
 * 4. the highest SecurityLevel the server gives; on a tie, the stronger policy
 *    (Aes256_Sha256_RsaPss over Basic256Sha256, ECC_nistP256_AesGcm over ECC_nistP256).
 */
export function chooseSecureEndpoint(report: EndpointReport, options: { family?: EndpointFamily } = {}): SecureChoice | undefined {
  const family = options.family ?? "any";
  let candidates = report.endpoints.filter(
    (e) =>
      e.policy.supported &&
      e.policy.family !== "none" &&
      (e.securityMode === MessageSecurityMode.Sign || e.securityMode === MessageSecurityMode.SignAndEncrypt)
  );
  if (family !== "any") {
    candidates = candidates.filter((e) => e.policy.family === family);
  }
  if (candidates.length === 0) {
    return undefined;
  }
  const notes: string[] = [];
  const narrow = (keep: (e: EndpointSummary) => boolean, otherwise: string) => {
    const kept = candidates.filter(keep);
    if (kept.length > 0) {
      candidates = kept;
    } else {
      notes.push(otherwise);
    }
  };
  narrow((e) => e.securityMode === MessageSecurityMode.SignAndEncrypt, "the server offers no SignAndEncrypt endpoint: messages are signed, not encrypted");
  narrow((e) => e.policy.status !== "deprecated", "the server only offers deprecated policies");
  if (family === "any") {
    narrow((e) => e.policy.family === "rsa", "the server offers no RSA endpoint: using ECC");
  }

  const strength = (e: EndpointSummary) =>
    e.policy.name === DEFAULT_ECC_POLICY ? SUPPORTED_POLICIES.length : SUPPORTED_POLICIES.indexOf(e.policy.name);
  const best = candidates.reduce((acc, e) =>
    e.securityLevel > acc.securityLevel || (e.securityLevel === acc.securityLevel && strength(e) > strength(acc)) ? e : acc
  );

  const familyName = best.policy.family === "ecc" ? "ECC" : "RSA";
  const reason =
    `highest security level (${best.securityLevel}) among ${candidates.length} compatible ${familyName} ${best.securityModeName} endpoint` +
    (candidates.length > 1 ? "s" : "") +
    (notes.length ? `; ${notes.join("; ")}` : "");
  return { endpoint: best, reason };
}

/**
 * The endpoint each `--mode` would connect to on this server. `none` stands for any
 * unsecured endpoint: `--mode none` does not look at the endpoints.
 */
export function endpointPickedByMode(report: EndpointReport, mode: ConnectionMode): EndpointSummary | undefined {
  if (mode === "none") {
    return report.endpoints.find((e) => e.securityMode === MessageSecurityMode.None);
  }
  return chooseSecureEndpoint(report, { family: mode === "auto" ? "any" : mode })?.endpoint;
}

/** the modes of `--mode` that connect to this endpoint, in the order auto, ecc, rsa, none */
export function modesPickingEndpoint(report: EndpointReport, endpoint: EndpointSummary): ConnectionMode[] {
  const modes: ConnectionMode[] = ["auto", "ecc", "rsa", "none"];
  return modes.filter((mode) => {
    if (mode === "none") {
      return endpoint.securityMode === MessageSecurityMode.None;
    }
    return endpointPickedByMode(report, mode)?.index === endpoint.index;
  });
}

/**
 * The secured endpoints the server ranks above the one `--mode auto` picks, but that
 * this client cannot use (post-quantum policies, for instance), highest level first.
 */
export function endpointsOutrankingBest(report: EndpointReport): EndpointSummary[] {
  const best = report.best;
  if (!best) {
    return [];
  }
  return report.endpoints
    .filter((e) => !e.policy.supported && e.securityMode !== MessageSecurityMode.None && e.securityLevel > best.securityLevel)
    .sort((a, b) => b.securityLevel - a.securityLevel);
}

export interface DiscoverOptions {
  clientCertificateManager?: OPCUACertificateManager;
  certificateFile?: string;
  applicationName?: string;
  applicationUri?: string;
  /** give up after this many milliseconds */
  timeout?: number;
}

/**
 * Ask a server for its endpoints, over an unsecured channel (GetEndpoints is
 * always allowed on SecurityPolicy None).
 */
export async function discoverEndpoints(endpointUrl: string, options: DiscoverOptions = {}): Promise<EndpointReport> {
  const client = OPCUAClient.create({
    endpointMustExist: false,
    connectionStrategy: { maxRetry: 0, initialDelay: 100, maxDelay: 200 },
    clientCertificateManager: options.clientCertificateManager,
    certificateFile: options.certificateFile,
    applicationName: options.applicationName,
    applicationUri: options.applicationUri,
    clientName: "opcua-commander-discovery",
  });
  const timeout = options.timeout ?? 10000;
  let timer: NodeJS.Timeout | undefined;
  try {
    const work = (async () => {
      await client.connect(endpointUrl);
      return await client.getEndpoints();
    })();
    const endpoints = await Promise.race([
      work,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error(`no answer from ${endpointUrl} after ${timeout} ms`)), timeout);
      }),
    ]);
    return buildEndpointReport(endpointUrl, endpoints);
  } finally {
    if (timer) {
      clearTimeout(timer);
    }
    await client.disconnect().catch(() => undefined);
  }
}
