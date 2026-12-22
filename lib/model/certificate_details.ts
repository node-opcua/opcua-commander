import { X509Certificate } from "crypto";
import { exploreCertificate, split_der, toPem } from "node-opcua-crypto";

import { CertificateSummary, describeCertificate } from "./endpoints.js";

/** everything a certificate says about who it belongs to and what it may do */
export interface CertificateDetails extends CertificateSummary {
  serialNumber: string;
  signatureAlgorithm: string;
  /** "CA" or "end entity", from BasicConstraints */
  ca: boolean;
  keyUsage: string[];
  extendedKeyUsage: string[];
  ipAddresses: string[];
  subjectKeyIdentifier?: string;
  authorityKeyIdentifier?: string;
  /** the subjects of the certificates that come with it (its issuers), when the client sent a chain */
  chainSubjects: string[];
  /** the file name an OPC UA certificate store gives it: "<CommonName>[<sha1 thumbprint>].pem" */
  pkiFileName: string;
  pem: string;
}

const EXTENDED_KEY_USAGE_NAMES: Record<string, string> = {
  "1.3.6.1.5.5.7.3.1": "serverAuth",
  "1.3.6.1.5.5.7.3.2": "clientAuth",
  "1.3.6.1.5.5.7.3.3": "codeSigning",
  "1.3.6.1.5.5.7.3.4": "emailProtection",
  "1.3.6.1.5.5.7.3.8": "timeStamping",
  "1.3.6.1.5.5.7.3.9": "OCSPSigning",
};

/** "a:b:c" or "abc" → "AB:C…" pairs, upper case */
const colonHex = (value: string) =>
  value
    .replace(/:/g, "")
    .toUpperCase()
    .replace(/(..)(?=.)/g, "$1:");

/** the characters a file name cannot hold, on any platform */
const safeFileName = (text: string) => text.replace(/[\\/:*?"<>|\x00-\x1f]/g, "_").trim() || "certificate";

/** read a DER certificate, or a chain of them, sent by an OPC UA client or server */
export function certificateDetails(der: Buffer | Uint8Array | null | undefined): CertificateDetails | undefined {
  const summary = describeCertificate(der);
  if (!summary) return undefined;
  const chain = split_der(Buffer.from(der!));
  const x509 = new X509Certificate(chain[0]);
  let extensions: any = {};
  let signatureAlgorithm = (x509 as any).signatureAlgorithm as string | undefined;
  try {
    const explored = exploreCertificate(chain[0]);
    extensions = explored.tbsCertificate.extensions ?? {};
    signatureAlgorithm ??= explored.signatureAlgorithm?.identifier;
  } catch {
    // an extension node-opcua-crypto cannot read: keep what Node's X509 parser gives
  }
  const flags = (record: Record<string, boolean> | undefined) =>
    Object.entries(record ?? {})
      .filter(([, on]) => on === true)
      .map(([name]) => name);
  const extendedKeyUsage = extensions.extKeyUsage
    ? flags(extensions.extKeyUsage)
    : ((x509.keyUsage ?? []) as string[]).map((oid) => EXTENDED_KEY_USAGE_NAMES[oid] ?? oid);
  const san = x509.subjectAltName ?? "";
  const ipAddresses = [...san.matchAll(/IP Address:([^,]+)/g)].map((m) => m[1].trim());
  const thumbprint = summary.sha1Thumbprint.replace(/:/g, "").toLowerCase();
  // most specific first, as certificates are usually written (RFC 4514): "CN=…, O=…, L=…"
  const rfc4514 = (dn: string) => dn.split("\n").reverse().join(", ");
  return {
    ...summary,
    subject: rfc4514(x509.subject),
    issuer: rfc4514(x509.issuer),
    serialNumber: colonHex(x509.serialNumber),
    signatureAlgorithm: signatureAlgorithm ?? "?",
    ca: x509.ca,
    keyUsage: flags(extensions.keyUsage),
    extendedKeyUsage,
    ipAddresses,
    subjectKeyIdentifier: extensions.subjectKeyIdentifier || undefined,
    authorityKeyIdentifier: extensions.authorityKeyIdentifier?.keyIdentifier || undefined,
    chainSubjects: chain.slice(1).map((c) => {
      try {
        return new X509Certificate(c).subject.replace(/\n/g, ", ");
      } catch {
        return "(unreadable certificate)";
      }
    }),
    pkiFileName: `${safeFileName(summary.commonName)}[${thumbprint}].pem`,
    pem: chain.map((c) => toPem(c, "CERTIFICATE")).join("\n"),
  };
}
