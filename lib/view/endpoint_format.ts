/**
 * Shared rendering of endpoint reports, for the terminal (chalk) and for the
 * blessed endpoint viewer (tags). Both go through a small "painter" so the two
 * views always say the same thing.
 */
import chalk from "chalk";
import { MessageSecurityMode } from "node-opcua-client";
import { endpointPickedByMode, endpointsOutrankingBest, modesPickingEndpoint } from "../model/endpoints.js";
import type { CertificateSummary, EndpointReport, EndpointSummary } from "../model/endpoints.js";
import type { ClientCertificateInfo } from "../make_certificate.js";
import { CONNECTION_MODES, DEFAULT_ECC_POLICY, type PolicyInfo } from "../security/security.js";

export interface Painter {
  bold(s: string): string;
  dim(s: string): string;
  red(s: string): string;
  green(s: string): string;
  yellow(s: string): string;
  blue(s: string): string;
  magenta(s: string): string;
  cyan(s: string): string;
  /** plain text that must not be interpreted as markup */
  text(s: string): string;
}

export const chalkPainter: Painter = {
  bold: (s) => chalk.bold(s),
  dim: (s) => chalk.gray(s),
  red: (s) => chalk.red(s),
  green: (s) => chalk.green(s),
  yellow: (s) => chalk.yellow(s),
  blue: (s) => chalk.blueBright(s),
  magenta: (s) => chalk.magentaBright(s),
  cyan: (s) => chalk.cyan(s),
  text: (s) => s,
};

function escapeTags(s: string): string {
  return s.replace(/[{}]/g, (c) => (c === "{" ? "{open}" : "{close}"));
}

export const tagPainter: Painter = {
  bold: (s) => `{bold}${s}{/bold}`,
  dim: (s) => `{muted-fg}${s}{/muted-fg}`,
  red: (s) => `{error-fg}${s}{/error-fg}`,
  green: (s) => `{ok-fg}${s}{/ok-fg}`,
  yellow: (s) => `{warn-fg}${s}{/warn-fg}`,
  blue: (s) => `{rsa-fg}${s}{/rsa-fg}`,
  magenta: (s) => `{ecc-fg}${s}{/ecc-fg}`,
  cyan: (s) => `{accent-fg}${s}{/accent-fg}`,
  text: escapeTags,
};

function pad(s: string, n: number): string {
  return s.length >= n ? s : s + " ".repeat(n - s.length);
}

/** pad to n characters, cutting a longer text with "…" so the columns stay aligned */
function fit(s: string, n: number): string {
  return s.length > n ? s.substring(0, n - 1) + "…" : pad(s, n);
}

/** what the CIPHER column says about an endpoint */
export function cipherText(ep: EndpointSummary): string {
  if (ep.securityMode === MessageSecurityMode.None) {
    return "";
  }
  if (ep.policy.family === "pqc") {
    const kem = ep.policy.keyExchange?.replace(/ \(hybrid\)$/, "") ?? "?";
    return `~ ${kem} · ${ep.policy.encryption ?? "?"}`;
  }
  return ep.policy.encryption || "";
}

export function familyBadge(policy: PolicyInfo, p: Painter): string {
  switch (policy.family) {
    case "ecc":
      return p.bold(p.magenta("ECC "));
    case "rsa":
      return p.bold(p.blue("RSA "));
    case "pqc":
      return p.bold(p.cyan("PQC "));
    case "unknown":
      return p.yellow("??? ");
    default:
      return p.red("NONE");
  }
}

export function modeShort(mode: MessageSecurityMode): string {
  switch (mode) {
    case MessageSecurityMode.None:
      return "None";
    case MessageSecurityMode.Sign:
      return "Sign";
    case MessageSecurityMode.SignAndEncrypt:
      return "Sign&Encrypt";
    default:
      return "Invalid";
  }
}

function modeColored(mode: MessageSecurityMode, p: Painter, width = 12): string {
  const s = pad(modeShort(mode), width);
  switch (mode) {
    case MessageSecurityMode.SignAndEncrypt:
      return p.green(s);
    case MessageSecurityMode.Sign:
      return p.yellow(s);
    default:
      return p.red(s);
  }
}

function statusTag(policy: PolicyInfo, p: Painter): string {
  const tags: string[] = [];
  switch (policy.status) {
    case "deprecated":
      tags.push(p.yellow("deprecated"));
      break;
    case "insecure":
      tags.push(p.red("insecure"));
      break;
    case "experimental":
      tags.push(p.magenta("experimental"));
      break;
    case "recommended":
      tags.push(p.green("recommended"));
      break;
    case "unknown":
      tags.push(p.yellow("unknown policy"));
      break;
  }
  if (policy.guessed) {
    tags.push(p.yellow("not standard yet: details guessed from the name"));
  }
  if (!policy.supported) {
    tags.push(p.red("not supported by this client"));
  }
  return tags.join(" ");
}

/**
 * The SecurityLevel is relative: each server picks its own scale (node-opcua
 * goes up to ~200), so the bar is drawn against the highest level of the server.
 */
export function levelBar(level: number, p: Painter, maxLevel: number, width = 10): string {
  const ratio = maxLevel > 0 ? Math.max(0, Math.min(1, level / maxLevel)) : 0;
  const n = level > 0 ? Math.max(1, Math.round(ratio * width)) : 0;
  const bar = "■".repeat(n) + "·".repeat(width - n);
  const colored = ratio >= 0.75 ? p.green(bar) : ratio >= 0.4 ? p.yellow(bar) : p.red(bar);
  return `${colored} ${p.dim(String(level).padStart(3))}`;
}

export function maxSecurityLevel(report: EndpointReport): number {
  return report.endpoints.reduce((m, e) => Math.max(m, e.securityLevel), 0);
}

/** One line per endpoint, for a list. */
export function endpointRow(ep: EndpointSummary, p: Painter, current: boolean, maxLevel: number, policyWidth = 26, barWidth = 10): string {
  const marker = current ? p.green("▶") : " ";
  const policyName = fit(ep.policy.name, policyWidth);
  const policy = ep.policy.supported ? p.text(policyName) : p.dim(p.text(policyName));
  return `${marker} ${familyBadge(ep.policy, p)} ${modeColored(ep.securityMode, p)} ${policy} ${levelBar(ep.securityLevel, p, maxLevel, barWidth)}`;
}

function date(d: Date): string {
  return isNaN(d.getTime()) ? "?" : d.toISOString().substring(0, 10);
}

export function certificateLines(cert: CertificateSummary, p: Painter, indent = "  "): string[] {
  const validity =
    cert.daysLeft < 0
      ? p.red(`EXPIRED ${-cert.daysLeft} days ago`)
      : cert.daysLeft < 30
        ? p.yellow(`expires in ${cert.daysLeft} days`)
        : p.green(`${cert.daysLeft} days left`);
  const keyColor = cert.keyType === "ec" ? p.magenta : p.blue;
  const lines = [
    `${indent}${p.dim("Subject     ")} ${p.text(cert.subject)}`,
    `${indent}${p.dim("Key         ")} ${keyColor(p.text(cert.keyDescription))}`,
    `${indent}${p.dim("Valid       ")} ${date(cert.validFrom)} → ${date(cert.validTo)}  ${validity}`,
    `${indent}${p.dim("Issuer      ")} ${cert.selfSigned ? p.yellow("self-signed") : p.text(cert.issuer)}`,
  ];
  if (cert.applicationUri) {
    lines.push(`${indent}${p.dim("App URI     ")} ${p.text(cert.applicationUri)}`);
  }
  if (cert.dnsNames.length) {
    lines.push(`${indent}${p.dim("DNS         ")} ${p.text(cert.dnsNames.join(", "))}`);
  }
  if (cert.chainLength > 1) {
    lines.push(`${indent}${p.dim("Chain       ")} ${cert.chainLength} certificates`);
  }
  lines.push(`${indent}${p.dim("SHA-1       ")} ${p.text(cert.sha1Thumbprint)}`);
  return lines;
}

/**
 * The command line that opens this endpoint. `url` is the address the user
 * reached the server with: the hostname a server advertises is not always
 * resolvable from the client.
 */
export function connectCommand(ep: EndpointSummary, url: string = ep.endpointUrl): string {
  if (ep.securityMode === MessageSecurityMode.None) {
    return `opcua-commander -e ${url}`;
  }
  if (ep.policy.family === "ecc") {
    const policy = ep.policy.name === DEFAULT_ECC_POLICY ? "" : ` -P ${ep.policy.name}`;
    const mode = ep.securityMode === MessageSecurityMode.SignAndEncrypt ? "" : ` -s ${ep.securityModeName}`;
    return `opcua-commander -e ${url} --ecc${policy}${mode}`;
  }
  return `opcua-commander -e ${url} -s ${ep.securityModeName} -P ${ep.policy.name}`;
}

export function modeCommand(mode: string, url: string): string {
  return `opcua-commander -e ${url} --mode ${mode}`;
}

/**
 * The command lines that open this endpoint, the one to prefer first: the `--mode`
 * commands that pick it (they keep working when the server changes its offer), then
 * the command that names its exact security mode and policy.
 */
export function connectCommands(report: EndpointReport, ep: EndpointSummary, url: string = report.endpointUrl): string[] {
  const commands = modesPickingEndpoint(report, ep).map((mode) => modeCommand(mode, url));
  if (ep.securityMode !== MessageSecurityMode.None && ep.policy.supported) {
    commands.push(connectCommand(ep, url));
  }
  return commands;
}

function shortEndpoint(ep: EndpointSummary, p: Painter): string {
  return `${familyBadge(ep.policy, p)} ${modeShort(ep.securityMode)} · ${p.text(ep.policy.name)} ${p.dim(`(#${ep.index})`)}`;
}

/** The "Connect with" lines of an endpoint. */
function connectLines(report: EndpointReport, ep: EndpointSummary, p: Painter): string[] {
  const url = report.endpointUrl;
  const lines: string[] = [];
  const modes = modesPickingEndpoint(report, ep);
  for (const mode of modes) {
    lines.push(`  ${p.cyan(p.text(modeCommand(mode, url)))}`);
  }
  if (ep.securityMode !== MessageSecurityMode.None && ep.policy.supported) {
    lines.push(`  ${p.cyan(p.text(connectCommand(ep, url)))}  ${p.dim("(exact)")}`);
  }
  if (!ep.policy.supported) {
    lines.push(`  ${p.red("opcua-commander does not support " + p.text(ep.policy.name))}`);
    if (ep.policy.family === "pqc") {
      lines.push(`  ${p.dim("node-opcua has no post-quantum SecureChannel yet")}`);
    }
  } else if (modes.length === 0 && (ep.policy.family === "rsa" || ep.policy.family === "ecc")) {
    const picked = endpointPickedByMode(report, ep.policy.family);
    if (picked) {
      lines.push(`  ${p.dim(`--mode ${ep.policy.family} picks`)} ${shortEndpoint(picked, p)} ${p.dim("instead")}`);
    }
  }
  return lines;
}

/** The detail view of one endpoint. */
export function endpointDetailLines(ep: EndpointSummary, p: Painter, current: boolean, report: EndpointReport): string[] {
  const maxLevel = maxSecurityLevel(report);
  const lines: string[] = [];
  const title = `${p.bold(`Endpoint #${ep.index}`)}  ${familyBadge(ep.policy, p)}${current ? "  " + p.green("▶ current connection") : ""}`;
  lines.push(title);
  lines.push("");
  lines.push(`${p.dim("URL            ")} ${p.text(ep.endpointUrl)}`);
  lines.push(`${p.dim("Security mode  ")} ${modeColored(ep.securityMode, p, 0)}`);
  lines.push(`${p.dim("Policy         ")} ${p.bold(p.text(ep.policy.name))} ${statusTag(ep.policy, p)}`);
  if (ep.policy.curve) {
    lines.push(`${p.dim("  Curve        ")} ${p.magenta(p.text(ep.policy.curve))}`);
  }
  if (ep.policy.signature) {
    lines.push(`${p.dim("  Signature    ")} ${p.text(ep.policy.signature)}`);
  }
  if (ep.policy.keyExchange) {
    lines.push(`${p.dim("  Key exchange ")} ${p.text(ep.policy.keyExchange)}`);
  }
  if (ep.policy.encryption) {
    lines.push(`${p.dim("  Encryption   ")} ${p.text(ep.policy.encryption)}`);
  }
  if (ep.policy.postQuantum) {
    lines.push(`${p.dim("  Quantum      ")} ${p.cyan(p.text(ep.policy.postQuantum))}`);
  }
  lines.push(`${p.dim("Security level ")} ${levelBar(ep.securityLevel, p, maxLevel)} ${p.dim(`(highest of this server: ${maxLevel})`)}`);
  if (ep.transportProfile) {
    lines.push(`${p.dim("Transport      ")} ${p.text(ep.transportProfile)}`);
  }
  lines.push("");
  lines.push(p.bold("User identity tokens"));
  if (ep.userTokens.length === 0) {
    lines.push(`  ${p.dim("(none)")}`);
  }
  for (const t of ep.userTokens) {
    const pol = t.securityPolicy ? p.dim(` secured by ${t.securityPolicy}`) : "";
    lines.push(`  ${p.cyan(pad(t.type, 12))} ${p.dim("policyId")} ${p.text(t.policyId)}${pol}`);
  }
  lines.push("");
  lines.push(p.bold("Server certificate"));
  if (ep.serverCertificate) {
    lines.push(...certificateLines(ep.serverCertificate, p));
  } else if (ep.serverCertificateError) {
    lines.push(`  ${p.red("cannot decode: " + p.text(ep.serverCertificateError))}`);
  } else {
    lines.push(`  ${p.dim("(none sent)")}`);
  }
  lines.push("");
  lines.push(p.bold("Connect with"));
  lines.push(...connectLines(report, ep, p));
  return lines;
}

/** The summary of a report: server identity and what security it offers. */
export function reportHeaderLines(report: EndpointReport, p: Painter): string[] {
  const lines: string[] = [];
  if (report.server) {
    lines.push(
      `${p.dim("Server  ")} ${p.bold(p.text(report.server.applicationName || "?"))}  ${p.dim(p.text(report.server.applicationUri))}`
    );
  }
  const rsa = report.hasRsa ? p.green("✔ RSA") : p.dim("✘ RSA");
  const ecc = report.hasEcc ? p.magenta(p.bold("✔ ECC")) + p.dim(` (${report.eccPolicies.join(", ")})`) : p.dim("✘ ECC");
  const unsecured = report.endpoints.some((e) => e.securityMode === MessageSecurityMode.None) ? p.yellow("⚠ unsecured endpoint offered") : "";
  lines.push(`${p.dim("Offers  ")} ${rsa}   ${ecc}   ${unsecured}`);
  if (report.hasPqc) {
    const n = report.pqcPolicies.length;
    lines.push(
      `${p.dim("        ")} ${p.cyan(p.bold("✔ PQC"))} ${p.dim(`(${n} post-quantum polic${n > 1 ? "ies" : "y"})`)}  ` +
        `${p.yellow("not standard yet: details guessed from the names")} ${p.dim("·")} ${p.red("this client cannot use them")}`
    );
  }
  if (report.best) {
    lines.push(
      `${p.dim("Best    ")} ${familyBadge(report.best.policy, p)} ${modeShort(report.best.securityMode)} · ${p.text(report.best.policy.name)} ${p.dim(`(#${report.best.index}, level ${report.best.securityLevel})`)}  ${p.cyan("--mode auto")}`
    );
    const above = endpointsOutrankingBest(report);
    if (above.length) {
      const top = above[0];
      const others = above.length > 1 ? ` and ${above.length - 1} more` : "";
      lines.push(
        `${p.dim("        ")} ${p.dim(`the server ranks #${top.index} ${p.text(top.policy.name)} (level ${top.securityLevel})${others} higher, but this client cannot use ${above.length > 1 ? "them" : "it"}`)}`
      );
    }
  }
  return lines;
}

export function clientCertificateLines(certificates: ClientCertificateInfo[], p: Painter): string[] {
  return certificates.map((c) => {
    const badge = c.family === "ecc" ? p.bold(p.magenta("ECC ")) : p.bold(p.blue("RSA "));
    return `  ${badge} ${p.dim(pad(c.certificateType, 12))} ${p.text(c.certificateFile)}`;
  });
}

/** The `--endpoints` listing, for the terminal. */
export function renderEndpointReport(report: EndpointReport, certificates: ClientCertificateInfo[] = []): string {
  const p = chalkPainter;
  const maxLevel = maxSecurityLevel(report);
  const rule = p.dim("  " + "─".repeat(76));
  const out: string[] = [];
  out.push("");
  out.push(p.bold(p.cyan(`  Endpoints of ${report.endpointUrl}`)));
  out.push("");
  out.push(...reportHeaderLines(report, p).map((l) => "  " + l));
  out.push("");
  const policyWidth = Math.max(26, ...report.endpoints.map((e) => e.policy.name.length));
  out.push(p.dim(`     #  FAM  MODE         ${pad("POLICY", policyWidth)} SECURITY LEVEL   CIPHER`));
  for (const ep of report.endpoints) {
    const cipher = p.dim(p.text(cipherText(ep)));
    out.push(`   ${p.dim(String(ep.index).padStart(3))}${endpointRow(ep, p, false, maxLevel, policyWidth).substring(1)}  ${cipher}`);
  }

  // the server usually has one certificate per key family: show each one once
  const seen = new Map<string, { cert: NonNullable<EndpointSummary["serverCertificate"]>; policies: string[] }>();
  for (const ep of report.endpoints) {
    if (!ep.serverCertificate || ep.securityMode === MessageSecurityMode.None) {
      continue;
    }
    const entry = seen.get(ep.serverCertificate.sha1Thumbprint) ?? { cert: ep.serverCertificate, policies: [] };
    if (!entry.policies.includes(ep.policy.name)) {
      entry.policies.push(ep.policy.name);
    }
    seen.set(ep.serverCertificate.sha1Thumbprint, entry);
  }
  if (seen.size) {
    out.push("");
    out.push(rule);
    out.push("  " + p.bold("Server certificates"));
    for (const { cert, policies } of seen.values()) {
      out.push("");
      out.push(`  ${cert.keyType === "ec" ? p.bold(p.magenta("ECC ")) : p.bold(p.blue("RSA "))} ${p.dim("used by " + policies.join(", "))}`);
      out.push(...certificateLines(cert, p, "    "));
    }
  }

  // user tokens, grouped
  const tokens = new Set<string>();
  for (const ep of report.endpoints) {
    for (const t of ep.userTokens) {
      tokens.add(t.type);
    }
  }
  if (tokens.size) {
    out.push("");
    out.push(`  ${p.bold("User identity tokens")}  ${[...tokens].map((t) => p.cyan(t)).join(", ")}`);
  }

  out.push("");
  out.push(rule);
  out.push("  " + p.bold("Connect with") + p.dim("  (--mode lets opcua-commander pick the endpoint; -P / -s name one)"));
  const width = Math.max(...CONNECTION_MODES.map((m) => modeCommand(m, report.endpointUrl).length));
  for (const mode of CONNECTION_MODES) {
    const ep = endpointPickedByMode(report, mode);
    const command = modeCommand(mode, report.endpointUrl);
    if (ep) {
      out.push(`  ${p.cyan(command.padEnd(width))}  → ${shortEndpoint(ep, p)}`);
    } else {
      out.push(`  ${p.dim(command.padEnd(width))}  ${p.dim(`→ no ${mode === "none" ? "unsecured" : mode.toUpperCase()} endpoint`)}`);
    }
  }
  if (report.hasPqc) {
    out.push(`  ${p.dim("no --mode reaches the post-quantum endpoints: node-opcua has no post-quantum SecureChannel yet")}`);
  }

  if (certificates.length) {
    out.push("");
    out.push(rule);
    out.push("  " + p.bold("opcua-commander client certificates") + p.dim(" (the server must trust the one of the policy family)"));
    out.push(...clientCertificateLines(certificates, p));
  }
  out.push("");
  out.push(p.dim("  Press [e] inside opcua-commander for the interactive endpoint viewer."));
  out.push("");
  return out.join("\n");
}
