/**
 * Turn a failed connection into something a person can act on: what happened,
 * in plain words, and how to fix it. The errors node-opcua raises are long and
 * technical ("The connection has been rejected by server: BadSecurityChecksFailed
 * (0x80130000)"); the recovery screen shows this diagnosis instead, with the raw
 * error underneath.
 */

export type ConnectionStage = "channel" | "session";

export type ConnectionFailureKind =
  | "unreachable"
  | "host-unknown"
  | "timeout"
  | "certificate-rejected"
  | "server-certificate-untrusted"
  | "endpoint-not-offered"
  | "identity-rejected"
  | "unknown";

export interface ConnectionContext {
  stage: ConnectionStage;
  endpointUrl: string;
  /** e.g. "SignAndEncrypt · Aes256_Sha256_RsaPss" or "None" */
  security: string;
  secure: boolean;
  /** "RSA" or "ECC" */
  certificateFamily?: string;
  /** "Anonymous", "UserName user1", "Certificate" */
  identity: string;
}

export interface ConnectionFailure {
  stage: ConnectionStage;
  kind: ConnectionFailureKind;
  /** one line: what went wrong */
  title: string;
  /** one or two sentences: why, in plain words */
  explanation: string;
  /** what to do, most likely first */
  fixes: string[];
  /** the OPC UA status or socket error found in the message, e.g. BadSecurityChecksFailed, ECONNREFUSED */
  code?: string;
  /** the error as node-opcua gave it, on one line */
  rawMessage: string;
}

function hostAndPort(endpointUrl: string): { host: string; port: string } {
  const m = /^opc\.tcp:\/\/(\[[^\]]+\]|[^:/]+)(?::(\d+))?/i.exec(endpointUrl);
  return { host: m?.[1] ?? endpointUrl, port: m?.[2] ?? "4840" };
}

function findCode(message: string): string | undefined {
  return (
    /\b(Bad[A-Z][A-Za-z]+)\b/.exec(message)?.[1] ??
    /\b(ECONNREFUSED|ENOTFOUND|EAI_AGAIN|ETIMEDOUT|EHOSTUNREACH|ENETUNREACH|ECONNRESET)\b/.exec(message)?.[1]
  );
}

export function diagnoseConnectionError(err: unknown, ctx: ConnectionContext): ConnectionFailure {
  const message = err instanceof Error ? err.message : String(err);
  const rawMessage = message.replace(/\s*\n\s*/g, " ").trim();
  const code = findCode(message);
  const { host, port } = hostAndPort(ctx.endpointUrl);
  const base = { stage: ctx.stage, code, rawMessage };

  if (ctx.stage === "session" && /BadUserAccessDenied|BadIdentityToken(Invalid|Rejected)|BadUserSignatureInvalid/.test(message)) {
    return {
      ...base,
      kind: "identity-rejected",
      title: `The server refused the user (${ctx.identity})`,
      explanation: "The secure channel is open, but the server did not accept these credentials to open a session.",
      fixes: [
        "check the user name and password (-u / -p)",
        "check that this user may log in on the server",
        "or try again without a user name: [a] connects anonymously, if the server allows it",
      ],
    };
  }
  if (/ENOTFOUND|EAI_AGAIN/.test(message)) {
    return {
      ...base,
      kind: "host-unknown",
      title: `The host name "${host}" cannot be resolved`,
      explanation: "No DNS server knows this name, so no connection was attempted.",
      fixes: ["check the spelling of the host name in the URL", "or use the server's IP address: opc.tcp://<ip>:" + port],
    };
  }
  if (/ECONNREFUSED|cannot be established/.test(message)) {
    return {
      ...base,
      kind: "unreachable",
      title: `No OPC UA server answers at ${host}:${port}`,
      explanation: "The machine refused the connection: no server is running there, it listens on another port, or a firewall blocks it.",
      fixes: [
        `check that the OPC UA server is running and listens on port ${port}`,
        "check the endpoint URL (opc.tcp://host:port)",
        "then press [r] to try again",
      ],
    };
  }
  if (/ETIMEDOUT|EHOSTUNREACH|ENETUNREACH|BadTimeout|timeout/i.test(message)) {
    return {
      ...base,
      kind: "timeout",
      title: `${host}:${port} did not answer in time`,
      explanation: "The network did not reach the server, or the server is too busy to answer.",
      fixes: ["check the network path and firewalls to the server", "then press [r] to try again"],
    };
  }
  if (/server Certificate verification failed|BadCertificate.*server certificate/i.test(message)) {
    return {
      ...base,
      kind: "server-certificate-untrusted",
      title: "opcua-commander does not trust the server's certificate",
      explanation: "The server presented a certificate that the client could not verify.",
      fixes: [
        "check the server certificate (validity dates, host name, issuer) in the endpoint list below",
        "trust it by copying it into the trusted/certs folder of opcua-commander's PKI",
      ],
    };
  }
  if (/BadSecurityChecksFailed|BadCertificate[A-Za-z]*|rejected by server/.test(message) && ctx.secure) {
    return {
      ...base,
      kind: "certificate-rejected",
      title: "The server does not trust opcua-commander's certificate",
      explanation: `The server refused the ${ctx.security} secure channel: it does not (yet) trust the ${ctx.certificateFamily ?? ""} certificate opcua-commander presented.`.replace("  ", " "),
      fixes: [
        "trust the certificate shown below on the server (its admin page, or its PKI folder)",
        "a node-opcua server keeps it in pki/rejected: move it to pki/trusted/certs",
        "then press [r] to try again, or pick an endpoint below",
      ],
    };
  }
  if (/Cannot find an Endpoint matching|BadSecurityPolicyRejected|BadSecurityModeRejected/.test(message)) {
    return {
      ...base,
      kind: "endpoint-not-offered",
      title: `The server does not offer ${ctx.security}`,
      explanation: "No endpoint of the server has this security mode and policy.",
      fixes: ["pick one of the endpoints the server offers below and press Enter"],
    };
  }
  return {
    ...base,
    kind: "unknown",
    title: ctx.stage === "session" ? "The server refused to open a session" : "The connection failed",
    explanation: rawMessage,
    fixes: ["press [r] to try again, or pick another endpoint below"],
  };
}
