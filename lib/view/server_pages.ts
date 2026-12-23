/**
 * The detail pages of the server view: who is connected (sessions), what each
 * session does, every subscription, rejected requests, limits and profiles.
 *
 * Everything here is built from what the server reports in its diagnostics
 * (SessionDiagnosticsArray, SessionSecurityDiagnosticsArray,
 * SubscriptionDiagnosticsArray): plain functions, so the pages can be tested
 * without a terminal.
 */
import blessed from "blessed";
import { CertificateDetails, certificateDetails } from "../model/certificate_details.js";
import { NodeId, resolveNodeId } from "node-opcua-client";
import type { SessionsDiagnostics } from "../model/server_info.js";
import { truncate } from "../model/value_format.js";
import { PanelField, PanelSection } from "./panel_layout.js";

export type PageRef =
  | { kind: "overview" }
  | { kind: "sessions" }
  | { kind: "session"; sessionId: string }
  | { kind: "subscriptions"; sessionId?: string }
  | { kind: "subscription"; subscriptionId: number }
  | { kind: "certificate"; sessionId: string }
  | { kind: "rejected" }
  | { kind: "limits" }
  | { kind: "profiles" };

/** the pages that show the sessions diagnostics: they are read again every second */
export function pageNeedsSessions(page: PageRef): boolean {
  return ["sessions", "session", "subscriptions", "subscription", "rejected", "certificate"].includes(page.kind);
}

export interface Status {
  text: string;
  color: string;
}

const ORANGE = "alert";

const time = (value: unknown): Date | undefined => (value instanceof Date && value.getTime() > 0 ? value : undefined);

/** "12 s", "4 min", "3h 10m" */
export function shortAge(ms: number): string {
  const s = Math.max(0, Math.round(ms / 1000));
  if (s < 60) return `${s} s`;
  if (s < 3600) return `${Math.floor(s / 60)} min`;
  const h = Math.floor(s / 3600);
  if (h < 48) return `${h}h ${Math.floor((s % 3600) / 60)}m`;
  return `${Math.floor(h / 24)}d ${h % 24}h`;
}

/** "15:52:17" today, "2026-12-21 21:09" another day */
export function whenText(date: Date | undefined, now: Date): string {
  if (!date) return "—";
  const p = (n: number) => String(n).padStart(2, "0");
  const sameDay = date.toDateString() === now.toDateString();
  return sameDay
    ? `${p(date.getHours())}:${p(date.getMinutes())}:${p(date.getSeconds())}`
    : `${date.getFullYear()}-${p(date.getMonth() + 1)}-${p(date.getDate())} ${p(date.getHours())}:${p(date.getMinutes())}`;
}

/**
 * How a session is doing, from when the server last heard from it and its
 * timeout, and whether it keeps publish requests queued for its subscriptions.
 */
export function sessionStatus(session: any, now: Date): Status {
  // a session that sent nothing since it was created reports ClientLastContactTime as 1601-01-01
  const last = time(session.clientLastContactTime) ?? time(session.clientConnectionTime);
  const timeout = Number(session.actualSessionTimeout ?? 0);
  const age = last ? now.getTime() - last.getTime() : 0;
  if (timeout > 0 && age > timeout * 0.8) return { text: "timing out", color: "error" };
  if (timeout > 0 && age > timeout * 0.5) return { text: "idle", color: ORANGE };
  if (Number(session.currentSubscriptionsCount ?? 0) > 0 && Number(session.currentPublishRequestsInQueue ?? 0) === 0) {
    return { text: "no publish requests", color: "warn" };
  }
  return { text: "active", color: "ok" };
}

/**
 * How a subscription is doing. The lifetime counter counts the publishing
 * cycles without a publish request from the client: when it reaches the
 * maximum, the server deletes the subscription.
 */
export function subscriptionStatus(subscription: any, previous?: any): Status {
  if (subscription.publishingEnabled === false) return { text: "disabled", color: "muted" };
  const lifetime = Number(subscription.currentLifetimeCount ?? 0);
  const maxLifetime = Number(subscription.maxLifetimeCount ?? 0);
  if (maxLifetime > 0 && lifetime >= maxLifetime * 0.5) return { text: "expiring", color: "error" };
  if (lifetime > 0) return { text: "late", color: ORANGE };
  const lost = (s: any) =>
    Number(s?.monitoringQueueOverflowCount ?? 0) + Number(s?.eventQueueOverflowCount ?? 0) + Number(s?.discardedMessageCount ?? 0);
  if (previous && lost(subscription) > lost(previous)) return { text: "losing data", color: "warn" };
  return { text: "ok", color: "ok" };
}

const idOf = (value: unknown) => (value instanceof NodeId ? value.toString() : String(value ?? ""));
const nodeIdOf = (value: unknown): NodeId | undefined => {
  try {
    return value instanceof NodeId ? value : value ? resolveNodeId(String(value)) : undefined;
  } catch {
    return undefined;
  }
};

/** the security entry of a session, when the server gave them */
function securityOf(diag: SessionsDiagnostics, sessionId: string): any | undefined {
  return diag.security.ok ? diag.security.value.find((s) => idOf(s.sessionId) === sessionId) : undefined;
}

/**
 * Who a session runs as, from its SessionSecurityDiagnostics: ClientUserIdOfSession, or
 * "Anonymous" when the AuthenticationMechanism says so. Some servers leave both empty
 * (node-opcua up to 2.197 at least): that shows as "—", never as anonymous.
 */
export function userIdentity(security: any | undefined): { text: string; color?: string; known: boolean } {
  if (!security) return { text: "?", color: "muted", known: false };
  const user = String(security.clientUserIdOfSession ?? "");
  const mechanism = String(security.authenticationMechanism ?? "");
  if (user) return { text: user, known: true };
  if (/^anonymous$/i.test(mechanism)) return { text: "Anonymous", known: true };
  return { text: "—", color: "muted", known: false };
}

/** the user of a session for the sessions table: "?" when the server does not give the security diagnostics */
export function sessionUser(diag: SessionsDiagnostics, sessionId: string): string {
  if (!diag.security.ok) return "?";
  return userIdentity(securityOf(diag, sessionId)).text;
}

/** "SignAndEncrypt · Basic256Sha256", "None" */
export function securityText(security: any | undefined): { text: string; color?: string } {
  if (!security) return { text: "?", color: "muted" };
  const mode = SECURITY_MODES[n(security.securityMode)] ?? String(security.securityMode ?? "?");
  const policy = shortUri(security.securityPolicyUri);
  const color = mode === "None" ? "error" : mode === "Sign" ? "warn" : "ok";
  return { text: mode === "None" || !policy ? mode : `${mode} · ${policy}`, color };
}

/** "http://opcfoundation.org/UA/SecurityPolicy#Basic256Sha256" → "Basic256Sha256" */
const shortUri = (uri: unknown) => String(uri ?? "").split(/[#/]/).filter(Boolean).pop() ?? "";

const SECURITY_MODES = ["Invalid", "None", "Sign", "SignAndEncrypt"];

/**
 * What it takes to read SessionSecurityDiagnostics, from the status of the read
 * that failed, on short lines. Servers give it to a SignAndEncrypt session of a
 * user with the rights to see it (node-opcua: SecurityAdmin, ConfigureAdmin or Supervisor).
 */
export function securityNeeds(status: string): string[] {
  if (/SecurityModeInsufficient|SecurityChecksFailed/.test(status)) {
    return ["Needs a SignAndEncrypt session: [e] endpoints,", "and an admin user: [i] switch user."];
  }
  if (/UserAccessDenied|NotReadable|AccessDenied/.test(status)) {
    return ["Needs a user with the rights: [i] switch user", "(SecurityAdmin, ConfigureAdmin or Supervisor)."];
  }
  return ["Needs a SignAndEncrypt session and an admin user:", "[e] endpoints, [i] switch user."];
}

/** why the users are not shown, and what to do about it: the lines under the sessions table */
export function securityHint(diag: SessionsDiagnostics): string[] {
  if (diag.security.ok) return [];
  const needs = securityNeeds(diag.security.status);
  return [
    `{muted-fg}SessionSecurityDiagnosticsArray {error-fg}(${blessed.escape(diag.security.status)}){/error-fg}: the users, security modes and certificates stay hidden.{/muted-fg}`,
    `{muted-fg}${blessed.escape(needs.join(" "))}{/muted-fg}`,
  ];
}

// ---------------------------------------------------------------- tables

export interface TableColumn {
  title: string;
  align?: "right";
  /** the narrowest the column is cut to */
  min?: number;
  /** when the table does not fit, the columns of lowest priority go first (default 5) */
  priority?: number;
}

export interface TableRow {
  cells: string[];
  /** a colour per cell (blessed colour names or #rrggbb) */
  colors?: (string | undefined)[];
  drill?: PageRef;
  nodeId?: NodeId;
}

export interface PageView {
  /** after "Server ›" in the title */
  title: string;
  lines: string[];
  /** the selectable lines, in order */
  items: { line: number; drill?: PageRef; nodeId?: NodeId }[];
}

/** "CurrentPublishRequestsInQueue" → ["Current", "Publish", "Requests", "In", "Queue"] */
export function camelWords(name: string): string[] {
  return name.match(/\(?[A-Z]+(?![a-z])\)?|\(?[A-Z]?[a-z0-9]+\)?|[^A-Za-z0-9]+/g) ?? [name];
}

/** an OPC UA name on as many lines as it needs to fit `width`, cut between its words */
export function wrapName(name: string, width: number): string[] {
  const lines: string[] = [];
  let line = "";
  for (const word of camelWords(name)) {
    if (line && (line + word).length > width) {
      lines.push(line);
      line = word;
    } else {
      line += word;
    }
  }
  if (line) lines.push(line);
  return lines.map((l) => truncate(l, width));
}

/**
 * A table with the exact OPC UA field names as headers, each wrapped between
 * its words to the width of its column; rows cut to fit `width`; the selected
 * row on the selection colour. Columns narrow down to their minimum; when that is still too
 * wide, the columns of lowest priority go, and `hidden` says how many.
 */
export function renderTable(
  allColumns: TableColumn[],
  allRows: TableRow[],
  width: number,
  selected: number,
  firstLine = 0
): { lines: string[]; items: PageView["items"]; hidden: number } {
  // a name up to 14 characters stays on one line; a longer one wraps between its words
  const longestWord = (title: string) => Math.max(...camelWords(title).map((w) => w.length));
  const headerWidth = (title: string) => Math.max(longestWord(title), Math.min(title.length, 14));
  const natural = allColumns.map((c, i) => Math.max(c.min ?? 1, headerWidth(c.title), ...allRows.map((r) => [...(r.cells[i] ?? "")].length)));
  const smallest = allColumns.map((c, i) => Math.min(natural[i], c.min ?? 1));

  // drop the columns of lowest priority (the rightmost first) until the smallest widths fit
  let kept = allColumns.map((_, i) => i);
  const fits = (cols: number[]) => cols.reduce((a, i) => a + smallest[i], 0) + cols.length - 1 <= width;
  while (kept.length > 1 && !fits(kept)) {
    const drop = kept.reduce((worst, i) => ((allColumns[i].priority ?? 5) <= (allColumns[worst].priority ?? 5) ? i : worst), kept[0]);
    kept = kept.filter((i) => i !== drop);
  }
  const columns = kept.map((i) => allColumns[i]);
  const rows = allRows.map((r) => ({ ...r, cells: kept.map((i) => r.cells[i] ?? ""), colors: r.colors && kept.map((i) => r.colors![i]) }));
  const widths = kept.map((i) => natural[i]);

  // too wide: narrow the widest columns first, not below their minimum
  const total = () => widths.reduce((a, b) => a + b, 0) + columns.length - 1;
  while (total() > width) {
    let widest = -1;
    widths.forEach((w, i) => {
      if (w > (columns[i].min ?? 1) && (widest < 0 || w > widths[widest])) widest = i;
    });
    if (widest < 0) break;
    widths[widest]--;
  }
  const pad = (text: string, i: number) => {
    const cut = truncate(text, widths[i]);
    const padding = " ".repeat(Math.max(0, widths[i] - [...cut].length));
    return columns[i].align === "right" ? padding + blessed.escape(cut) : blessed.escape(cut) + padding;
  };
  const headerLines = columns.map((c, i) => wrapName(c.title, widths[i]));
  const height = Math.max(...headerLines.map((l) => l.length));
  const lines: string[] = [];
  for (let h = 0; h < height; h++) {
    // headers sit on the bottom line, like the numbers they name
    lines.push("{bold}" + headerLines.map((l, i) => pad(l[h - (height - l.length)] ?? "", i)).join(" ").replace(/\s+$/, "") + "{/bold}");
  }
  const items: PageView["items"] = [];
  rows.forEach((row, r) => {
    const text = row.cells
      .map((value, i) => {
        const color = row.colors?.[i];
        const padded = pad(value, i);
        return color && value.trim() ? `{${color}-fg}${padded}{/${color}-fg}` : padded;
      })
      .join(" ");
    items.push({ line: firstLine + lines.length, drill: row.drill, nodeId: row.nodeId });
    lines.push(r === selected ? `{selection-bg}${text}{/selection-bg}` : text);
  });
  return { lines, items, hidden: allColumns.length - columns.length };
}

/** "3 columns hidden: a wider terminal shows them, Enter shows every field" */
export function hiddenColumnsLine(hidden: number): string[] {
  return hidden ? [`{muted-fg}${hidden} column${hidden > 1 ? "s" : ""} hidden: a wider terminal shows them, [Enter] shows every field{/muted-fg}`] : [];
}

/** the legend of the labels in parentheses */
export const DERIVED_LEGEND = "{muted-fg}(…) worked out by opcua-commander: not an OPC UA field{/muted-fg}";

const n = (value: unknown) => Number(value ?? 0);
const count = (value: unknown) => {
  const v = n(value);
  return v >= 10000 ? v.toLocaleString("en-US").replace(/,/g, " ") : String(v);
};

// ---------------------------------------------------------------- sessions

/** the sessions, the current one first, then by connection time */
export function sortedSessions(diag: SessionsDiagnostics, ourSessionId?: string): any[] {
  if (!diag.sessions.ok) return [];
  return [...diag.sessions.value].sort((a, b) => {
    if (idOf(a.sessionId) === ourSessionId) return -1;
    if (idOf(b.sessionId) === ourSessionId) return 1;
    return (time(a.clientConnectionTime)?.getTime() ?? 0) - (time(b.clientConnectionTime)?.getTime() ?? 0);
  });
}

function unreadable(title: string, status: string, what: string): PageView {
  return {
    title,
    lines: [
      `{error-fg}The server did not give the ${what}: ${blessed.escape(status)}{/error-fg}`,
      "",
      "{muted-fg}Some servers show their diagnostics only to a secure session, or to some users:",
      "[e] endpoints to connect securely, [i] switch user.{/muted-fg}",
    ],
    items: [],
  };
}

export function sessionsPage(diag: SessionsDiagnostics, ourSessionId: string | undefined, width: number, selected: number, now = new Date()): PageView {
  if (!diag.sessions.ok) return unreadable("Sessions", diag.sessions.status, "session diagnostics");
  const sessions = sortedSessions(diag, ourSessionId);
  const columns: TableColumn[] = [
    { title: " ", min: 1, priority: 9 },
    { title: "SessionName", min: 12, priority: 9 },
    { title: "ClientUserIdOfSession", min: 6, priority: 8 },
    // from SessionSecurityDiagnostics, when the server gives it
    ...(diag.security.ok ? [{ title: "SecurityMode", min: 4, priority: 7 }] : []),
    { title: "ApplicationName", min: 8, priority: 6 },
    { title: "ClientConnectionTime", min: 8, priority: 2 },
    { title: "ClientLastContactTime", align: "right", min: 7, priority: 6 },
    { title: "(Status)", min: 6, priority: 9 },
    { title: "CurrentSubscriptionsCount", align: "right", min: 4, priority: 5 },
    { title: "CurrentMonitoredItemsCount", align: "right", min: 5, priority: 4 },
    { title: "CurrentPublishRequestsInQueue", align: "right", min: 5, priority: 3 },
    { title: "TotalRequestCount", align: "right", min: 6, priority: 1 },
    { title: "ErrorCount", align: "right", min: 5, priority: 4 },
    { title: "UnauthorizedRequestCount", align: "right", min: 5, priority: 3 },
  ];
  const rows: TableRow[] = sessions.map((s) => {
    const id = idOf(s.sessionId);
    const status = sessionStatus(s, now);
    const last = time(s.clientLastContactTime);
    const errors = n(s.totalRequestCount?.errorCount);
    const unauthorized = n(s.unauthorizedRequestCount);
    const user = diag.security.ok ? userIdentity(securityOf(diag, id)) : { text: "?", color: "muted" };
    const security = securityText(securityOf(diag, id));
    return {
      cells: [
        id === ourSessionId ? "●" : " ",
        String(s.sessionName ?? ""),
        user.text,
        ...(diag.security.ok ? [security.text] : []),
        String(s.clientDescription?.applicationName?.text ?? ""),
        whenText(time(s.clientConnectionTime), now),
        last ? `${shortAge(now.getTime() - last.getTime())} ago` : "—",
        status.text,
        count(s.currentSubscriptionsCount),
        count(s.currentMonitoredItemsCount),
        count(s.currentPublishRequestsInQueue),
        count(s.totalRequestCount?.totalCount),
        count(errors),
        count(unauthorized),
      ],
      colors: [
        "accent", undefined, user.color,
        ...(diag.security.ok ? [security.color] : []),
        undefined, undefined, undefined, status.color, undefined, undefined, undefined, undefined,
        errors > 0 ? "error" : undefined,
        unauthorized > 0 ? "error" : undefined,
      ],
      drill: { kind: "session", sessionId: id },
      nodeId: nodeIdOf(s.sessionId),
    };
  });
  const table = renderTable(columns, rows, width, selected);
  const hint = securityHint(diag);
  const lines = [...table.lines, ...hiddenColumnsLine(table.hidden)];
  if (sessions.length === 0) lines.push("{muted-fg}no session{/muted-fg}");
  lines.push("", `{muted-fg}{accent-fg}●{/accent-fg} this client   [Enter] SessionDiagnostics   [g] the session object in the tree{/muted-fg}`, DERIVED_LEGEND);
  if (hint.length) lines.push(...hint);
  else if (diag.security.ok && sessions.some((s) => !userIdentity(securityOf(diag, idOf(s.sessionId))).known)) {
    lines.push("{muted-fg}ClientUserIdOfSession —: the server leaves the user of the session empty{/muted-fg}");
  }
  return { title: `SessionDiagnosticsArray (${sessions.length})`, lines, items: table.items };
}

const SERVICES: [string, string][] = [
  ["readCount", "ReadCount"],
  ["writeCount", "WriteCount"],
  ["browseCount", "BrowseCount"],
  ["browseNextCount", "BrowseNextCount"],
  ["translateBrowsePathsToNodeIdsCount", "TranslateBrowsePathsToNodeIdsCount"],
  ["callCount", "CallCount"],
  ["createSubscriptionCount", "CreateSubscriptionCount"],
  ["modifySubscriptionCount", "ModifySubscriptionCount"],
  ["setPublishingModeCount", "SetPublishingModeCount"],
  ["publishCount", "PublishCount"],
  ["republishCount", "RepublishCount"],
  ["transferSubscriptionsCount", "TransferSubscriptionsCount"],
  ["deleteSubscriptionsCount", "DeleteSubscriptionsCount"],
  ["createMonitoredItemsCount", "CreateMonitoredItemsCount"],
  ["modifyMonitoredItemsCount", "ModifyMonitoredItemsCount"],
  ["setMonitoringModeCount", "SetMonitoringModeCount"],
  ["setTriggeringCount", "SetTriggeringCount"],
  ["deleteMonitoredItemsCount", "DeleteMonitoredItemsCount"],
  ["historyReadCount", "HistoryReadCount"],
  ["historyUpdateCount", "HistoryUpdateCount"],
  ["registerNodesCount", "RegisterNodesCount"],
  ["unregisterNodesCount", "UnregisterNodesCount"],
  ["addNodesCount", "AddNodesCount"],
  ["addReferencesCount", "AddReferencesCount"],
  ["deleteNodesCount", "DeleteNodesCount"],
  ["deleteReferencesCount", "DeleteReferencesCount"],
  ["queryFirstCount", "QueryFirstCount"],
  ["queryNextCount", "QueryNextCount"],
];

function subscriptionsOf(diag: SessionsDiagnostics, sessionId?: string): any[] {
  if (!diag.subscriptions.ok) return [];
  return diag.subscriptions.value.filter((s) => sessionId === undefined || idOf(s.sessionId) === sessionId);
}

export function sessionPage(
  diag: SessionsDiagnostics,
  sessionId: string,
  ourSessionId: string | undefined,
  now = new Date(),
  ourUser?: string
): { title: string; sections: PanelSection[] } {
  const session = diag.sessions.ok ? diag.sessions.value.find((s) => idOf(s.sessionId) === sessionId) : undefined;
  if (!session) {
    return {
      title: "SessionDiagnostics",
      sections: [{ title: "SessionDiagnostics", level: 1, fields: [{ label: "SessionId", value: `${sessionId} is gone (closed or timed out)`, level: 1, color: "muted" }] }],
    };
  }
  const status = sessionStatus(session, now);
  const last = time(session.clientLastContactTime);
  const timeout = n(session.actualSessionTimeout);
  const left = last && timeout ? timeout - (now.getTime() - last.getTime()) : undefined;
  const node = nodeIdOf(session.sessionId);
  const name = String(session.sessionName ?? sessionId) + (sessionId === ourSessionId ? " (this client)" : "");

  const f = (label: string, value: unknown, color?: string, extra: Partial<PanelField> = {}): PanelField => ({ label, value: String(value), level: 1, color, ...extra });
  const sessionFields: PanelField[] = [
    f("SessionName", name, undefined, { nodeId: node }),
    f("SessionId", sessionId, undefined, { nodeId: node }),
    // this client knows who it activated its own session as, whatever the server says
    ...(sessionId === ourSessionId && ourUser ? [f("(User)", `${ourUser} (this client)`, "accent")] : []),
    f("(Status)", status.text, status.color),
    f("ClientConnectionTime", whenText(time(session.clientConnectionTime), now)),
    f("ClientLastContactTime", last ? `${whenText(last, now)} (${shortAge(now.getTime() - last.getTime())} ago)` : "—"),
    f("ActualSessionTimeout", timeout ? `${timeout} ms` : "—"),
    ...(left !== undefined ? [f("(TimesOutIn)", shortAge(Math.max(0, left)), left < timeout * 0.2 ? "error" : undefined)] : []),
    f("CurrentPublishRequestsInQueue", count(session.currentPublishRequestsInQueue)),
    f("MaxResponseMessageSize", n(session.maxResponseMessageSize) || "no limit"),
    f("EndpointUrl", session.endpointUrl || "—"),
    f("ServerUri", session.serverUri || "—"),
    f("LocaleIds", Array.from(session.localeIds ?? []).join(" · ") || "—"),
  ];

  const client = session.clientDescription ?? {};
  const APPLICATION_TYPES = ["Server", "Client", "ClientAndServer", "DiscoveryServer"];
  const clientFields: PanelField[] = [
    f("ApplicationName", client.applicationName?.text ?? "—"),
    f("ApplicationUri", client.applicationUri ?? "—"),
    f("ProductUri", client.productUri ?? "—"),
    f("ApplicationType", typeof client.applicationType === "number" ? APPLICATION_TYPES[client.applicationType] ?? client.applicationType : client.applicationType ?? "—"),
  ];
  const discovery: string[] = Array.from(client.discoveryUrls ?? []);
  discovery.forEach((url, i) => clientFields.push(f(i === 0 ? "DiscoveryUrls" : "", url)));

  const security = securityOf(diag, sessionId);
  const user = userIdentity(security);
  const securityMode = securityText(security);
  const empty = (value: unknown) => (String(value ?? "") ? String(value) : "— (left empty by the server)");
  const history = Array.from((security?.clientUserIdHistory ?? []) as string[]);
  const certificate = security ? safeCertificate(security.clientCertificate) : undefined;
  const securityFields: PanelField[] = security
    ? [
        f("ClientUserIdOfSession", user.known ? user.text : "— (left empty by the server)", user.color),
        f("ClientUserIdHistory", history.length ? history.join(" → ") : "—", history.length ? undefined : "muted"),
        f("AuthenticationMechanism", empty(security.authenticationMechanism), security.authenticationMechanism ? undefined : "muted"),
        f("Encoding", empty(security.encoding), security.encoding ? undefined : "muted"),
        f("TransportProtocol", empty(security.transportProtocol)),
        f("SecurityMode", SECURITY_MODES[n(security.securityMode)] ?? security.securityMode, securityMode.color),
        f("SecurityPolicyUri", shortUri(security.securityPolicyUri) || "—"),
        certificate
          ? f("ClientCertificate", certificateLine(certificate), certificateColor(certificate), { drill: { kind: "certificate", sessionId } })
          : f("ClientCertificate", security.clientCertificate?.length ? `${security.clientCertificate.length} bytes (unreadable)` : "none", "muted"),
        ...(certificate && certificate.applicationUri !== client.applicationUri
          ? [f("(UriMismatch)", "✘ certificate ≠ ApplicationUri", "error", { drill: { kind: "certificate", sessionId } })]
          : []),
      ]
    : diag.security.ok
      ? [f("(NotListed)", "the server does not list this session", "muted")]
      : securityNeeds(diag.security.status).map((line) => f("", line, "muted"));

  const errors = n(session.totalRequestCount?.errorCount);
  const unauthorized = n(session.unauthorizedRequestCount);
  const subscriptions = subscriptionsOf(diag, sessionId);
  const countFields: PanelField[] = [
    f("CurrentSubscriptionsCount", count(session.currentSubscriptionsCount), undefined, {
      drill: subscriptions.length ? { kind: "subscriptions", sessionId } : undefined,
    }),
    f("CurrentMonitoredItemsCount", count(session.currentMonitoredItemsCount)),
    f("TotalRequestCount", `${count(session.totalRequestCount?.totalCount)} · ErrorCount ${errors}`, errors > 0 ? "error" : undefined),
    f("UnauthorizedRequestCount", count(unauthorized), unauthorized > 0 ? "error" : undefined),
  ];

  const used = SERVICES.filter(([key]) => n(session[key]?.totalCount) > 0);
  const serviceFields: PanelField[] = used.map(([key, label]) => {
    const e = n(session[key]?.errorCount);
    return f(label, `${count(session[key]?.totalCount)}${e ? ` · ErrorCount ${e}` : ""}`, e ? "error" : undefined);
  });
  if (SERVICES.length > used.length) serviceFields.push(f("(Unused)", `${SERVICES.length - used.length} services at 0`, "muted"));

  const subscriptionFields: PanelField[] = subscriptions.map((s) => {
    const st = subscriptionStatus(s);
    return f(String(s.subscriptionId), `PublishingInterval ${s.publishingInterval} ms · MonitoredItemCount ${count(s.monitoredItemCount)} · (${st.text})`, st.color === "ok" ? undefined : st.color, {
      drill: { kind: "subscription", subscriptionId: n(s.subscriptionId) },
    });
  });

  const sections: PanelSection[] = [
    { title: "SessionDiagnostics", level: 1, fields: [...sessionFields, ...countFields] },
    { title: "ClientDescription", level: 1, fields: clientFields },
    { title: "SessionSecurityDiagnostics", status: diag.security.ok ? undefined : diag.security.status, level: 1, fields: securityFields },
  ];
  if (subscriptionFields.length) sections.push({ title: "SubscriptionDiagnostics", level: 1, fields: subscriptionFields });
  sections.push({ title: "ServiceCounters (TotalCount)", level: 1, fields: serviceFields });
  return { title: `SessionDiagnostics ${String(session.sessionName ?? "")}`.trim(), sections };
}

// ---------------------------------------------------------------- subscriptions

export function subscriptionsPage(
  diag: SessionsDiagnostics,
  sessionId: string | undefined,
  ourSessionId: string | undefined,
  width: number,
  selected: number,
  previous?: SessionsDiagnostics
): PageView {
  if (!diag.subscriptions.ok) return unreadable("Subscriptions", diag.subscriptions.status, "subscription diagnostics");
  const subscriptions = subscriptionsOf(diag, sessionId);
  const names = new Map<string, string>(diag.sessions.ok ? diag.sessions.value.map((s) => [idOf(s.sessionId), String(s.sessionName ?? "")]) : []);
  const before = (s: any) => (previous?.subscriptions.ok ? previous.subscriptions.value.find((p) => p.subscriptionId === s.subscriptionId) : undefined);
  const columns: TableColumn[] = [
    { title: " ", min: 1, priority: 9 },
    { title: "SubscriptionId", align: "right", min: 4, priority: 9 },
    { title: "SessionName", min: 10, priority: 7 },
    { title: "PublishingInterval", align: "right", min: 6, priority: 7 },
    { title: "Priority", align: "right", min: 3, priority: 1 },
    { title: "CurrentKeepAliveCount", align: "right", min: 3, priority: 2 },
    { title: "MaxKeepAliveCount", align: "right", min: 3, priority: 1 },
    { title: "CurrentLifetimeCount", align: "right", min: 3, priority: 5 },
    { title: "MaxLifetimeCount", align: "right", min: 3, priority: 3 },
    { title: "MonitoredItemCount", align: "right", min: 4, priority: 6 },
    { title: "NotificationsCount", align: "right", min: 5, priority: 2 },
    { title: "LatePublishRequestCount", align: "right", min: 3, priority: 4 },
    { title: "MonitoringQueueOverflowCount", align: "right", min: 3, priority: 4 },
    { title: "DiscardedMessageCount", align: "right", min: 3, priority: 4 },
    { title: "(Status)", min: 6, priority: 9 },
  ];
  const rows: TableRow[] = subscriptions.map((s) => {
    const status = subscriptionStatus(s, before(s));
    const overflow = n(s.monitoringQueueOverflowCount);
    const late = n(s.latePublishRequestCount);
    return {
      cells: [
        idOf(s.sessionId) === ourSessionId ? "●" : " ",
        String(s.subscriptionId),
        names.get(idOf(s.sessionId)) ?? idOf(s.sessionId),
        `${s.publishingInterval} ms`,
        String(s.priority ?? 0),
        count(s.currentKeepAliveCount),
        count(s.maxKeepAliveCount),
        count(s.currentLifetimeCount),
        count(s.maxLifetimeCount),
        count(s.monitoredItemCount),
        count(s.notificationsCount),
        count(late),
        count(overflow),
        count(s.discardedMessageCount),
        status.text,
      ],
      colors: [
        "accent", undefined, undefined, undefined, undefined, undefined, undefined,
        n(s.currentLifetimeCount) > 0 ? ORANGE : undefined,
        undefined, undefined, undefined,
        late > 0 ? "warn" : undefined,
        overflow > 0 ? "warn" : undefined,
        n(s.discardedMessageCount) > 0 ? "warn" : undefined,
        status.color,
      ],
      drill: { kind: "subscription", subscriptionId: n(s.subscriptionId) },
      nodeId: nodeIdOf(s.sessionId),
    };
  });
  const table = renderTable(columns, rows, width, selected);
  const lines = [...table.lines, ...hiddenColumnsLine(table.hidden)];
  if (subscriptions.length === 0) lines.push("{muted-fg}no subscription{/muted-fg}");
  lines.push(
    "",
    "{muted-fg}CurrentLifetimeCount rises while the client sends no Publish request; at MaxLifetimeCount the server deletes the subscription.{/muted-fg}",
    "{muted-fg}(Status): ok, late (CurrentLifetimeCount > 0), expiring (half of MaxLifetimeCount), disabled, losing data (overflow or discarded rising).{/muted-fg}",
    DERIVED_LEGEND
  );
  const sessionName = sessionId ? names.get(sessionId) : undefined;
  return {
    title: sessionName ? `${sessionName} › SubscriptionDiagnosticsArray (${subscriptions.length})` : `SubscriptionDiagnosticsArray (${subscriptions.length})`,
    lines,
    items: table.items,
  };
}

export function subscriptionPage(diag: SessionsDiagnostics, subscriptionId: number, previous?: SessionsDiagnostics): { title: string; sections: PanelSection[] } {
  const s = diag.subscriptions.ok ? diag.subscriptions.value.find((x) => n(x.subscriptionId) === subscriptionId) : undefined;
  if (!s) {
    return {
      title: `SubscriptionDiagnostics ${subscriptionId}`,
      sections: [{ title: "SubscriptionDiagnostics", level: 1, fields: [{ label: "SubscriptionId", value: `${subscriptionId} is gone (deleted or expired)`, level: 1, color: "muted" }] }],
    };
  }
  const before = previous?.subscriptions.ok ? previous.subscriptions.value.find((p) => n(p.subscriptionId) === subscriptionId) : undefined;
  const status = subscriptionStatus(s, before);
  const sessionId = idOf(s.sessionId);
  const sessionName = diag.sessions.ok ? diag.sessions.value.find((x) => idOf(x.sessionId) === sessionId)?.sessionName : undefined;
  const nonZero = (value: number) => (value > 0 ? "warn" : undefined);
  const f = (label: string, value: unknown, color?: string): PanelField => ({ label, value: String(value), level: 1, color });
  const c = (label: string, key: string, warn = false): PanelField => f(label, count(s[key]), warn ? nonZero(n(s[key])) : undefined);
  return {
    title: `SubscriptionDiagnostics ${subscriptionId}`,
    sections: [
      {
        title: "SubscriptionDiagnostics",
        level: 1,
        fields: [
          f("SubscriptionId", subscriptionId),
          { label: "SessionId", value: String(sessionName ?? sessionId), level: 1, drill: { kind: "session", sessionId }, nodeId: nodeIdOf(s.sessionId) },
          f("(Status)", status.text, status.color),
          f("Priority", n(s.priority)),
          f("PublishingInterval", `${s.publishingInterval} ms`),
          c("MaxKeepAliveCount", "maxKeepAliveCount"),
          c("MaxLifetimeCount", "maxLifetimeCount"),
          f("MaxNotificationsPerPublish", n(s.maxNotificationsPerPublish) || "no limit"),
          f("PublishingEnabled", s.publishingEnabled !== false),
        ],
      },
      {
        title: "State",
        level: 1,
        fields: [
          c("CurrentKeepAliveCount", "currentKeepAliveCount"),
          f("CurrentLifetimeCount", count(s.currentLifetimeCount), n(s.currentLifetimeCount) > 0 ? ORANGE : undefined),
          c("UnacknowledgedMessageCount", "unacknowledgedMessageCount", true),
          c("NextSequenceNumber", "nextSequenceNumber"),
          c("MonitoredItemCount", "monitoredItemCount"),
          c("DisabledMonitoredItemCount", "disabledMonitoredItemCount"),
        ],
      },
      {
        title: "Notifications",
        level: 1,
        fields: [
          c("PublishRequestCount", "publishRequestCount"),
          c("NotificationsCount", "notificationsCount"),
          c("DataChangeNotificationsCount", "dataChangeNotificationsCount"),
          c("EventNotificationsCount", "eventNotificationsCount"),
          c("LatePublishRequestCount", "latePublishRequestCount", true),
          c("MonitoringQueueOverflowCount", "monitoringQueueOverflowCount", true),
          c("EventQueueOverflowCount", "eventQueueOverflowCount", true),
          c("DiscardedMessageCount", "discardedMessageCount", true),
        ],
      },
      {
        title: "Changes",
        level: 1,
        fields: [
          c("ModifyCount", "modifyCount"),
          c("EnableCount", "enableCount"),
          c("DisableCount", "disableCount"),
          c("RepublishRequestCount", "republishRequestCount"),
          c("RepublishMessageRequestCount", "republishMessageRequestCount"),
          c("RepublishMessageCount", "republishMessageCount"),
          c("TransferRequestCount", "transferRequestCount"),
          c("TransferredToAltClientCount", "transferredToAltClientCount"),
          c("TransferredToSameClientCount", "transferredToSameClientCount"),
        ],
      },
    ],
  };
}

// ---------------------------------------------------------------- other pages

export function rejectedPage(summary: any, diag: SessionsDiagnostics | undefined): { title: string; sections: PanelSection[] } {
  const f = (label: string, value: unknown): PanelField => ({ label, value: count(value), level: 1, color: n(value) > 0 ? "warn" : undefined });
  const sections: PanelSection[] = [
    {
      title: "ServerDiagnosticsSummary",
      level: 1,
      fields: summary
        ? [
            f("RejectedRequestsCount", summary.rejectedRequestsCount),
            f("SecurityRejectedRequestsCount", summary.securityRejectedRequestsCount),
            f("RejectedSessionCount", summary.rejectedSessionCount),
            f("SecurityRejectedSessionCount", summary.securityRejectedSessionCount),
            f("SessionTimeoutCount", summary.sessionTimeoutCount),
            f("SessionAbortCount", summary.sessionAbortCount),
          ]
        : [{ label: "(NotReadable)", value: "no ServerDiagnosticsSummary", level: 1, color: "muted" }],
    },
  ];
  if (diag?.sessions.ok) {
    const withErrors = diag.sessions.value.filter((s) => n(s.totalRequestCount?.errorCount) + n(s.unauthorizedRequestCount) > 0);
    sections.push({
      title: "SessionDiagnostics with errors",
      level: 1,
      fields: withErrors.length
        ? withErrors.map((s) => ({
            label: truncate(String(s.sessionName ?? ""), 24),
            value: `ErrorCount ${n(s.totalRequestCount?.errorCount)} · UnauthorizedRequestCount ${n(s.unauthorizedRequestCount)}`,
            level: 1 as const,
            color: "error",
            drill: { kind: "session" as const, sessionId: idOf(s.sessionId) },
          }))
        : [{ label: "(None)", value: "no session with ErrorCount or UnauthorizedRequestCount", level: 1, color: "muted" }],
    });
  }
  return { title: "ServerDiagnosticsSummary › rejections", sections };
}

export function limitsPage(limits: { name: string; value: number; nodeId: NodeId }[]): { title: string; sections: PanelSection[] } {
  const isOperation = (l: { name: string }) => /^MaxNodesPer|^MaxMonitoredItemsPerCall$/.test(l.name);
  const field = (l: { name: string; value: number; nodeId: NodeId }): PanelField => ({
    label: l.name,
    value: l.value === 0 ? "0 (no limit)" : count(l.value),
    level: 1,
    color: l.value === 0 ? "muted" : undefined,
    nodeId: l.nodeId,
  });
  const sections: PanelSection[] = [];
  const capabilities = limits.filter((l) => !isOperation(l)).map(field);
  const operations = limits.filter(isOperation).map(field);
  if (capabilities.length) sections.push({ title: "ServerCapabilities", level: 1, fields: capabilities });
  if (operations.length) sections.push({ title: "OperationLimits", level: 1, fields: operations });
  if (sections.length === 0) sections.push({ title: "ServerCapabilities", level: 1, fields: [{ label: "(None)", value: "the server publishes no limit", level: 1, color: "muted" }] });
  return { title: "ServerCapabilities", sections };
}

export function profilesPage(profiles: string[], locales: string[], nodeId?: NodeId): { title: string; sections: PanelSection[] } {
  return {
    title: `ServerProfileArray (${profiles.length})`,
    sections: [
      { title: "ServerProfileArray", level: 1, fields: profiles.map((p) => ({ label: "", value: p, level: 1, nodeId })) },
      { title: "LocaleIdArray", level: 1, fields: [{ label: "", value: locales.join(" · ") || "—", level: 1 }] },
    ],
  };
}

// ---------------------------------------------------------------- certificates

/** a certificate a client sent, or undefined when it cannot be read */
export function safeCertificate(der: unknown): CertificateDetails | undefined {
  if (!der || !(der instanceof Uint8Array) || der.length === 0) return undefined;
  try {
    return certificateDetails(der);
  } catch {
    return undefined;
  }
}

/** "3 years left", "expires in 12 days", "EXPIRED 4 days ago" */
export function validityText(cert: CertificateDetails, now = new Date()): string {
  const days = Math.floor((cert.validTo.getTime() - now.getTime()) / 86400000);
  if (cert.validFrom.getTime() > now.getTime()) return `not valid before ${cert.validFrom.toISOString().substring(0, 10)}`;
  if (days < 0) return `EXPIRED ${-days} days ago`;
  if (days < 30) return `expires in ${days} days`;
  if (days >= 730) return `${Math.floor(days / 365)} years left`;
  return `${days} days left`;
}

export function certificateColor(cert: CertificateDetails, now = new Date()): string | undefined {
  const days = (cert.validTo.getTime() - now.getTime()) / 86400000;
  if (days < 0 || cert.validFrom.getTime() > now.getTime()) return "error";
  if (days < 30) return "warn";
  return undefined;
}

/** one short line for the session page: "OPCUA-COMMANDER · 3 years left"; the rest is on the certificate page */
export function certificateLine(cert: CertificateDetails, now = new Date()): string {
  return `${cert.commonName} · ${validityText(cert, now)}`;
}

/** the ClientCertificate of a session, field by field (X.509 names) */
export function certificatePage(
  diag: SessionsDiagnostics,
  sessionId: string,
  now = new Date()
): { title: string; sections: PanelSection[]; certificate?: CertificateDetails; maxColumns?: number } {
  const session = diag.sessions.ok ? diag.sessions.value.find((s) => idOf(s.sessionId) === sessionId) : undefined;
  const security = securityOf(diag, sessionId);
  const cert = security ? safeCertificate(security.clientCertificate) : undefined;
  const name = String(session?.sessionName ?? sessionId);
  const f = (label: string, value: unknown, color?: string): PanelField => ({ label, value: String(value), level: 1, color });
  if (!cert) {
    if (!diag.security.ok) {
      const fields = securityNeeds(diag.security.status).map((line) => f("", line, "muted"));
      return { title: `${name} › ClientCertificate`, sections: [{ title: "ClientCertificate", status: diag.security.status, level: 1, fields }] };
    }
    const why = !security ? "the session is gone" : security.clientCertificate?.length ? "unreadable" : "none (SecurityMode None)";
    return { title: `${name} › ClientCertificate`, sections: [{ title: "ClientCertificate", level: 1, fields: [f("ClientCertificate", why, "muted")] }] };
  }
  const applicationUri = session?.clientDescription?.applicationUri;
  const uriMatches = cert.applicationUri === applicationUri;
  const validityColor = certificateColor(cert, now) ?? "ok";
  const sections: PanelSection[] = [
    {
      title: "Certificate",
      level: 1,
      fields: [
        f("Subject", cert.subject),
        f("Issuer", cert.selfSigned ? `${cert.issuer} (self-signed)` : cert.issuer, cert.selfSigned ? "warn" : undefined),
        f("SerialNumber", cert.serialNumber),
        f("SignatureAlgorithm", cert.signatureAlgorithm),
        f("PublicKey", cert.keyDescription, cert.keyType === "ec" ? "ecc" : undefined),
        f("NotBefore", cert.validFrom.toISOString().replace("T", " ").substring(0, 19)),
        f("NotAfter", cert.validTo.toISOString().replace("T", " ").substring(0, 19)),
        f("(Validity)", validityText(cert, now), validityColor),
      ],
    },
    {
      title: "SubjectAltName",
      level: 1,
      fields: [
        f("URI", cert.applicationUri ?? "(none)", uriMatches ? undefined : "error"),
        f("(ApplicationUri)", uriMatches ? "✔ the same as ClientDescription.ApplicationUri" : `✘ ClientDescription.ApplicationUri is ${applicationUri ?? "(none)"}`, uriMatches ? "ok" : "error"),
        ...cert.dnsNames.map((d, i) => f(i === 0 ? "DNS" : "", d)),
        ...cert.ipAddresses.map((d, i) => f(i === 0 ? "IP" : "", d)),
      ],
    },
    {
      title: "Extensions",
      level: 1,
      fields: [
        f("BasicConstraints", cert.ca ? "CA" : "end entity"),
        f("KeyUsage", cert.keyUsage.join(" · ") || "—"),
        f("ExtendedKeyUsage", cert.extendedKeyUsage.join(" · ") || "—"),
        ...(cert.subjectKeyIdentifier ? [f("SubjectKeyIdentifier", cert.subjectKeyIdentifier)] : []),
        ...(cert.authorityKeyIdentifier ? [f("AuthorityKeyIdentifier", cert.authorityKeyIdentifier)] : []),
      ],
    },
    {
      title: "Thumbprints",
      level: 1,
      fields: [f("SHA-1", cert.sha1Thumbprint), f("SHA-256", cert.sha256Fingerprint), f("(PkiFileName)", cert.pkiFileName, "accent")],
    },
  ];
  if (cert.chainSubjects.length) {
    sections.push({ title: "Chain", level: 1, fields: cert.chainSubjects.map((subject, i) => f(`Issuer ${i + 1}`, subject)) });
  }
  return { title: `${name} › ClientCertificate`, sections, certificate: cert, maxColumns: 2 };
}
