/**
 * The server panel (key [s]): status, sessions and subscriptions, limits,
 * build, profiles, and what this client did — laid out in one, two or three
 * columns depending on the width, with more or less detail ([+] / [-]).
 *
 * The status and the diagnostics summary are followed with a subscription
 * while the panel is open; the capabilities are read once ([R] reads again).
 * What needs attention is coloured: a server that is not Running, a low
 * service level, rejected requests that rise while you watch, a clock that is
 * off from this machine's.
 */
import blessed from "blessed";
import { asPopup } from "../widget/popup_surface.js";
import "../theme/roles.js";
import { NodeId, resolveNodeId, ServerState, VariableIds } from "node-opcua-client";
import type { ClientStatistics } from "../model/model.js";
import type { ServerSnapshot, ServerVariable, SessionsDiagnostics } from "../model/server_info.js";
import { formatSize, rangeGauge } from "../model/value_format.js";
import { columnsFor, Detail, layoutServerPanel, PanelField, PanelLayout, PanelSection, splitInOrder } from "./panel_layout.js";

import fs from "fs";
import { wrapTagged } from "./tagged_text.js";
import { truncate } from "../model/value_format.js";
import path from "path";
import type { CertificateDetails } from "../model/certificate_details.js";
import {
  certificatePage,
  DERIVED_LEGEND,
  limitsPage,
  PageRef,
  pageNeedsSessions,
  PageView,
  profilesPage,
  rejectedPage,
  sessionPage,
  sessionsPage,
  subscriptionPage,
  subscriptionsPage,
} from "./server_pages.js";

export { columnsFor, layoutServerPanel, splitInOrder };
export type { Detail, PanelField, PanelLayout, PanelSection };

export interface ServerPanelData {
  snapshot: ServerSnapshot;
  /** live values received since the snapshot, which win over it */
  live: Partial<Record<ServerVariable, any>>;
  client: ClientStatistics;
  /** the diagnostics counters when the panel opened: a rise since then is marked ▲ */
  baseline?: Record<string, number>;
  now?: Date;
}

const nodeId = (name: keyof typeof VariableIds): NodeId | undefined => (VariableIds[name] !== undefined ? resolveNodeId(VariableIds[name]) : undefined);

/** 125000000 → "125 000 000" */
export function groupDigits(value: number): string {
  return Math.round(value)
    .toString()
    .replace(/\B(?=(\d{3})+(?!\d))/g, " ");
}

/** 63120000 → "17h 32m" */
export function uptime(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000));
  const d = Math.floor(s / 86400);
  const h = Math.floor((s % 86400) / 3600);
  const m = Math.floor((s % 3600) / 60);
  if (d > 0) return `${d}d ${h}h`;
  if (h > 0) return `${h}h ${m}m`;
  if (m > 0) return `${m}m ${s % 60}s`;
  return `${s}s`;
}

/** a local date and time: "2026-12-21 21:09:43" */
export function localDateTime(date: Date): string {
  const p = (n: number) => String(n).padStart(2, "0");
  return `${date.getFullYear()}-${p(date.getMonth() + 1)}-${p(date.getDate())} ${p(date.getHours())}:${p(date.getMinutes())}:${p(date.getSeconds())}`;
}

const limit = (value: unknown) => (typeof value !== "number" ? undefined : value === 0 ? "no limit" : groupDigits(value));

export function serviceLevelText(level: number): { text: string; color?: string } {
  if (level >= 200) return { text: "healthy", color: "ok" };
  if (level >= 2) return { text: "degraded", color: "alert" };
  if (level === 1) return { text: "no data", color: "error" };
  return { text: "maintenance", color: "error" };
}

const REDUNDANCY = ["None", "Cold", "Warm", "Hot", "Transparent", "HotAndMirrored"];

/**
 * "http://opcfoundation.org/UA-Profile/Server/StandardUA2017" → "StandardUA2017",
 * "http://opcfoundation.org/UA-Profile/External/Machinery/InfoModel" → "External/Machinery/InfoModel":
 * the part after the profile root, without the usual "Server/".
 */
export function profileName(uri: string): string {
  const path = uri.replace(/^https?:\/\/opcfoundation\.org\/UA-Profile\//, "").replace(/^Server\//, "").replace(/\/+$/, "");
  return path || uri;
}

/**
 * The overview, in the OPC UA names (Part 5): ServerStatus, BuildInfo,
 * ServerDiagnosticsSummary, ServerCapabilities, OperationLimits. A label in
 * parentheses, like "(Uptime)", is worked out by opcua-commander: it is not an
 * OPC UA field.
 */
export function serverPanelSections(data: ServerPanelData): PanelSection[] {
  const v = { ...data.snapshot.values, ...data.live } as Record<string, any>;
  const now = data.now ?? new Date();
  const sections: PanelSection[] = [];
  const status = v.status;
  const id = (name: keyof typeof VariableIds) => nodeId(name);

  // ServerStatus, and the Server object's ServiceLevel, Auditing, ServerRedundancy
  const statusFields: PanelField[] = [];
  if (status) {
    const stateName = typeof status.state === "number" ? (ServerState as any)[status.state] ?? String(status.state) : String(status.state);
    statusFields.push({ label: "State", value: stateName, level: 1, color: stateName === "Running" ? "ok" : "error", nodeId: id("Server_ServerStatus_State") });
  }
  if (typeof v.serviceLevel === "number") {
    const sl = serviceLevelText(v.serviceLevel);
    statusFields.push({ label: "ServiceLevel", value: `${v.serviceLevel} ${rangeGauge(v.serviceLevel, 0, 255, 8)} ${sl.text}`, level: 1, color: sl.color, nodeId: id("Server_ServiceLevel") });
  }
  if (status?.startTime instanceof Date && status.startTime.getTime() > 0) {
    const serverNow: Date = status.currentTime instanceof Date ? status.currentTime : now;
    statusFields.push({ label: "StartTime", value: localDateTime(status.startTime), level: 2, nodeId: id("Server_ServerStatus_StartTime") });
    statusFields.push({ label: "(Uptime)", value: uptime(serverNow.getTime() - status.startTime.getTime()), level: 1, nodeId: id("Server_ServerStatus_StartTime") });
  }
  if (status?.currentTime instanceof Date) {
    statusFields.push({ label: "CurrentTime", value: localDateTime(status.currentTime).slice(11), level: 1, nodeId: id("Server_ServerStatus_CurrentTime") });
    const offset = data.snapshot.clockOffsetMs;
    if (offset !== undefined) {
      statusFields.push({
        label: "(ClockOffset)",
        value: `${offset >= 0 ? "+" : "−"}${(Math.abs(offset) / 1000).toFixed(1)} s`,
        level: 1,
        color: Math.abs(offset) > 2000 ? "alert" : undefined,
      });
    }
  }
  if (status) {
    const seconds = status.secondsTillShutdown ?? 0;
    statusFields.push({
      label: "SecondsTillShutdown",
      value: seconds > 0 ? String(seconds) : "0",
      level: seconds > 0 ? 1 : 2,
      color: seconds > 0 ? "error" : undefined,
      nodeId: id("Server_ServerStatus_SecondsTillShutdown"),
    });
    const reason = status.shutdownReason?.text ?? "";
    if (reason) statusFields.push({ label: "ShutdownReason", value: reason, level: 1, color: "error", nodeId: id("Server_ServerStatus_ShutdownReason") });
  }
  if (typeof v.redundancy === "number") {
    statusFields.push({ label: "RedundancySupport", value: REDUNDANCY[v.redundancy] ?? String(v.redundancy), level: 2, nodeId: id("Server_ServerRedundancy_RedundancySupport") });
  }
  if (typeof v.auditing === "boolean") {
    statusFields.push({ label: "Auditing", value: String(v.auditing), level: 2, nodeId: id("Server_Auditing") });
  }
  sections.push({ title: "ServerStatus", level: 1, fields: statusFields });

  // ServerDiagnosticsSummary
  const diag = v.diagnostics;
  const summaryFields: PanelField[] = [];
  const summary = (name: string) => nodeId(`Server_ServerDiagnostics_ServerDiagnosticsSummary_${name}` as keyof typeof VariableIds);
  const toSessions: PageRef = { kind: "sessions" };
  const toSubscriptions: PageRef = { kind: "subscriptions" };
  const toRejected: PageRef = { kind: "rejected" };
  if (v.diagnosticsEnabled === false) {
    summaryFields.push({ label: "EnabledFlag", value: "false (the server keeps no diagnostics)", level: 1, color: "alert", nodeId: id("Server_ServerDiagnostics_EnabledFlag") });
  } else if (diag) {
    const rise = (key: string, value: number) => (data.baseline && value > (data.baseline[key] ?? value) ? " ▲" : "");
    const of = (current: number, max: unknown) => (typeof max === "number" && max > 0 ? `${current} of ${groupDigits(max)}` : String(current));
    const counter = (label: string, key: string, level: Detail, drill?: PageRef, riseColor?: string): PanelField => {
      const value = Number(diag[key] ?? 0);
      const up = riseColor ? rise(key, value) : "";
      return { label, value: `${value}${up}`, level: up ? 1 : level, color: up ? riseColor : undefined, nodeId: summary(label), drill };
    };
    summaryFields.push({ label: "CurrentSessionCount", value: of(diag.currentSessionCount, v.maxSessions), level: 1, nodeId: summary("CurrentSessionCount"), drill: toSessions });
    summaryFields.push(counter("CumulatedSessionCount", "cumulatedSessionCount", 2, toSessions));
    summaryFields.push(counter("SessionTimeoutCount", "sessionTimeoutCount", 2));
    summaryFields.push(counter("SessionAbortCount", "sessionAbortCount", 2));
    summaryFields.push({
      label: "CurrentSubscriptionCount",
      value: of(diag.currentSubscriptionCount, v.maxSubscriptions),
      level: 1,
      nodeId: summary("CurrentSubscriptionCount"),
      drill: toSubscriptions,
    });
    summaryFields.push(counter("CumulatedSubscriptionCount", "cumulatedSubscriptionCount", 2, toSubscriptions));
    summaryFields.push(counter("PublishingIntervalCount", "publishingIntervalCount", 3));
    summaryFields.push(counter("RejectedRequestsCount", "rejectedRequestsCount", 1, toRejected, "warn"));
    summaryFields.push(counter("SecurityRejectedRequestsCount", "securityRejectedRequestsCount", 2, toRejected, "error"));
    summaryFields.push(counter("RejectedSessionCount", "rejectedSessionCount", 2, toRejected, "warn"));
    summaryFields.push(counter("SecurityRejectedSessionCount", "securityRejectedSessionCount", 2, toRejected, "error"));
    summaryFields.push(counter("ServerViewCount", "serverViewCount", 3));
  }
  if (summaryFields.length) sections.push({ title: "ServerDiagnosticsSummary", level: 1, fields: summaryFields });

  // this client: not an OPC UA object
  const c = data.client;
  const ours: PageRef | undefined = c.sessionId ? { kind: "session", sessionId: c.sessionId } : undefined;
  const clientFields: PanelField[] = [
    { label: "(User)", value: c.user, level: 1, drill: ours },
    { label: "(RoundTrip)", value: `${data.snapshot.roundTripMs} ms at ${localDateTime(data.snapshot.readAt).slice(11)}`, level: 1 },
    { label: "(MonitoredItems)", value: groupDigits(c.monitoredItems), level: 1 },
    { label: "(Reconnections)", value: String(c.reconnectionCount), level: 1, color: c.reconnectionCount > 0 ? "warn" : undefined },
  ];
  if (c.sessionId) {
    clientFields.push({ label: "SessionId", value: c.sessionId, level: 2, drill: ours });
    if (c.sessionTimeoutMs) clientFields.push({ label: "ActualSessionTimeout", value: `${c.sessionTimeoutMs} ms`, level: 2 });
  }
  clientFields.push({ label: "(Requests)", value: groupDigits(c.transactionCount), level: 2 });
  clientFields.push({ label: "(Bytes)", value: `sent ${formatSize(c.sentBytes)} · received ${formatSize(c.receivedBytes)}`, level: 2 });
  clientFields.push({ label: "(TokenRenewals)", value: String(c.tokenRenewalCount), level: 3 });
  sections.push({ title: "(This client)", level: 1, fields: clientFields });

  // ServerCapabilities
  const toLimits: PageRef = { kind: "limits" };
  const capabilities: [ServerVariable, Detail, keyof typeof VariableIds][] = [
    ["maxSessions", 2, "Server_ServerCapabilities_MaxSessions"],
    ["maxSubscriptions", 2, "Server_ServerCapabilities_MaxSubscriptions"],
    ["maxMonitoredItems", 2, "Server_ServerCapabilities_MaxMonitoredItems"],
    ["maxSubscriptionsPerSession", 3, "Server_ServerCapabilities_MaxSubscriptionsPerSession"],
    ["maxBrowseContinuationPoints", 3, "Server_ServerCapabilities_MaxBrowseContinuationPoints"],
    ["maxArrayLength", 3, "Server_ServerCapabilities_MaxArrayLength"],
    ["maxStringLength", 3, "Server_ServerCapabilities_MaxStringLength"],
    ["maxByteStringLength", 3, "Server_ServerCapabilities_MaxByteStringLength"],
  ];
  const limitField = (name: ServerVariable, level: Detail, variable: keyof typeof VariableIds): PanelField | undefined => {
    const text = limit(v[name]);
    if (text === undefined) return undefined;
    return { label: String(variable).split("_").pop()!, value: text, level, nodeId: id(variable), color: text === "no limit" ? "muted" : undefined, drill: toLimits };
  };
  const capabilityFields: PanelField[] = [];
  if (typeof v.minSampleRate === "number") {
    capabilityFields.push({ label: "MinSupportedSampleRate", value: `${v.minSampleRate} ms`, level: 2, nodeId: id("Server_ServerCapabilities_MinSupportedSampleRate"), drill: toLimits });
  }
  for (const [name, level, variable] of capabilities) {
    const field = limitField(name, level, variable);
    if (field) capabilityFields.push(field);
  }
  const profiles: string[] = Array.isArray(v.profiles) ? v.profiles : v.profiles ? Array.from(v.profiles) : [];
  const locales: string[] = Array.isArray(v.locales) ? v.locales : v.locales ? Array.from(v.locales) : [];
  if (profiles.length) {
    capabilityFields.push({ label: "ServerProfileArray", value: `${profiles.length} profiles`, level: 2, nodeId: id("Server_ServerCapabilities_ServerProfileArray"), drill: { kind: "profiles" } });
    profiles.forEach((p) => capabilityFields.push({ label: "", value: profileName(p), level: 3, nodeId: id("Server_ServerCapabilities_ServerProfileArray"), drill: { kind: "profiles" } }));
  }
  if (locales.length) {
    capabilityFields.push({ label: "LocaleIdArray", value: locales.join(" · "), level: 2, nodeId: id("Server_ServerCapabilities_LocaleIdArray") });
  }
  if (capabilityFields.length) sections.push({ title: "ServerCapabilities", level: 2, fields: capabilityFields });

  // OperationLimits
  const operations: [ServerVariable, Detail, keyof typeof VariableIds][] = [
    ["maxNodesPerRead", 2, "Server_ServerCapabilities_OperationLimits_MaxNodesPerRead"],
    ["maxNodesPerWrite", 3, "Server_ServerCapabilities_OperationLimits_MaxNodesPerWrite"],
    ["maxNodesPerBrowse", 2, "Server_ServerCapabilities_OperationLimits_MaxNodesPerBrowse"],
    ["maxNodesPerMethodCall", 3, "Server_ServerCapabilities_OperationLimits_MaxNodesPerMethodCall"],
    ["maxNodesPerTranslate", 3, "Server_ServerCapabilities_OperationLimits_MaxNodesPerTranslateBrowsePathsToNodeIds"],
    ["maxMonitoredItemsPerCall", 2, "Server_ServerCapabilities_OperationLimits_MaxMonitoredItemsPerCall"],
  ];
  const operationFields = operations.map(([n, l, variable]) => limitField(n, l, variable)).filter((f): f is PanelField => !!f);
  if (operationFields.length) sections.push({ title: "OperationLimits", level: 2, fields: operationFields });

  // BuildInfo
  const build = status?.buildInfo;
  if (build) {
    const buildField = (label: string, value: unknown, level: Detail): PanelField => ({
      label,
      value: String(value ?? ""),
      level,
      nodeId: id(`Server_ServerStatus_BuildInfo_${label}` as keyof typeof VariableIds) ?? id("Server_ServerStatus_BuildInfo"),
    });
    const buildFields: PanelField[] = [
      buildField("ProductName", build.productName, 2),
      buildField("SoftwareVersion", build.softwareVersion, 2),
      buildField("BuildNumber", build.buildNumber, 3),
      buildField("ManufacturerName", build.manufacturerName, 2),
      buildField("ProductUri", build.productUri, 3),
    ];
    if (build.buildDate instanceof Date && build.buildDate.getTime() > 0) buildFields.push(buildField("BuildDate", build.buildDate.toISOString().slice(0, 10), 3));
    sections.push({ title: "BuildInfo", level: 2, fields: buildFields });
  }
  return sections;
}

/** the diagnostics counters to compare against, taken when the panel opens */
export function diagnosticsBaseline(snapshot: ServerSnapshot): Record<string, number> | undefined {
  const diag = snapshot.values.diagnostics;
  if (!diag) return undefined;
  const keys = ["rejectedRequestsCount", "securityRejectedRequestsCount", "rejectedSessionCount", "securityRejectedSessionCount"];
  return Object.fromEntries(keys.map((k) => [k, Number(diag[k] ?? 0)]));
}

export interface ServerPanelSource {
  readServerSnapshot(): Promise<ServerSnapshot | undefined>;
  watchServer(onChange: (name: ServerVariable, value: any) => void): Promise<() => Promise<void>>;
  clientStatistics(): ClientStatistics;
  readSessionsDiagnostics(): Promise<SessionsDiagnostics | undefined>;
  readAllLimits(): Promise<{ name: string; value: number; nodeId: NodeId }[]>;
}

export type PanelMode = "popup" | "docked";

interface PageState {
  page: PageRef;
  selected: number;
}

/** how often the session and subscription pages read the diagnostics again */
export const SESSIONS_REFRESH_MS = 1000;

const pageKey = (page: PageRef) => JSON.stringify(page);

/**
 * The server view: a popup by default ([s]); [d] docks it over the
 * Attributes / References area, where it joins the Tab cycle. Enter opens
 * the page behind a line marked ▸ (the sessions, a session, the
 * subscriptions, a subscription, rejections, limits, profiles), Backspace
 * goes back, [g] goes to the node behind a line in the tree.
 */
export class ServerPanel {
  private box?: blessed.Widgets.BoxElement;
  private previousFocus?: blessed.Widgets.BlessedElement;
  private snapshot?: ServerSnapshot;
  private live: Partial<Record<ServerVariable, any>> = {};
  private baseline?: Record<string, number>;
  private stopWatching?: () => Promise<void>;
  /** +1 / -1 from the detail the width gives, set with [+] / [-] */
  private detailShift = 0;
  private stack: PageState[] = [{ page: { kind: "overview" }, selected: 0 }];
  private items: PageView["items"] = [];
  private lines: string[] = [];
  private renderTimer?: NodeJS.Timeout;
  private sessionsTimer?: NodeJS.Timeout;
  private sessionsReading = false;
  private sessions?: SessionsDiagnostics;
  private previousSessions?: SessionsDiagnostics;
  private limits?: { name: string; value: number; nodeId: NodeId }[];
  /** the certificate on the certificate page, for [w] */
  private certificate?: CertificateDetails;
  /** what [w] did, shown on the certificate page until it changes */
  private notice?: string;
  /** where [w] writes certificates */
  public certificateFolder = process.cwd();
  /** popup or docked: kept for the next time the view opens */
  public mode: PanelMode = "popup";

  constructor(
    private screen: blessed.Widgets.Screen,
    private dockParent: blessed.Widgets.Node,
    private dockPosition: { top: number | string; left: number | string; width: number | string; height: number | string },
    private source: ServerPanelSource,
    private goTo: (nodeId: NodeId) => void
  ) {}

  public get isOpen(): boolean {
    return !!this.box;
  }

  /** the docked panel, for the Tab cycle (undefined when closed or a popup) */
  public get dockedElement(): blessed.Widgets.BoxElement | undefined {
    return this.mode === "docked" ? this.box : undefined;
  }

  /** the page shown */
  public get page(): PageRef {
    return this.stack[this.stack.length - 1].page;
  }

  /** the detail level of the overview */
  public get detail(): Detail {
    const width = this.innerWidth();
    return Math.min(3, Math.max(1, columnsFor(width) + this.detailShift)) as Detail;
  }

  public async toggle(): Promise<void> {
    if (this.isOpen) await this.close();
    else await this.open();
  }

  public async open(): Promise<void> {
    if (this.box) return;
    this.previousFocus = this.screen.focused as blessed.Widgets.BlessedElement;
    this.stack = [{ page: { kind: "overview" }, selected: 0 }];
    this.createBox();
    const box = this.box!;
    await this.reread();
    if (this.box !== box) return; // closed while reading
    try {
      this.stopWatching = await this.source.watchServer((name, value) => {
        this.live[name] = value;
        this.scheduleRender();
      });
    } catch (err) {
      console.log("server view: cannot follow the server status:", (err as Error).message);
    }
    if (this.box !== box) await this.stopWatching?.();
  }

  public async close(): Promise<void> {
    if (!this.box) return;
    clearTimeout(this.renderTimer);
    this.renderTimer = undefined;
    this.stopSessionsRefresh();
    const stop = this.stopWatching;
    this.stopWatching = undefined;
    this.destroyBox();
    this.previousFocus?.focus();
    this.screen.render();
    await stop?.();
  }

  /** [d]: popup ⇄ docked, on the same page */
  public toggleDock(): void {
    this.mode = this.mode === "popup" ? "docked" : "popup";
    if (!this.box) return;
    this.destroyBox();
    this.createBox();
    this.render();
  }

  /** open a page on top of the current one (Enter on a ▸ line) */
  public async openPage(page: PageRef): Promise<void> {
    this.stack.push({ page, selected: 0 });
    await this.pageChanged();
  }

  /** back to the previous page (Backspace) */
  public async back(): Promise<void> {
    if (this.stack.length <= 1) return;
    this.stack.pop();
    await this.pageChanged();
  }

  /** read the whole snapshot again ([R]); the ▲ marks keep comparing with when the view opened */
  public async reread(): Promise<void> {
    try {
      const snapshot = await this.source.readServerSnapshot();
      if (!snapshot) {
        this.box?.setContent(" {error-fg}not connected{/error-fg}");
        this.screen.render();
        return;
      }
      this.snapshot = snapshot;
      this.live = {};
      this.baseline ??= diagnosticsBaseline(snapshot);
    } catch (err) {
      this.box?.setContent(` {error-fg}cannot read the server status: ${blessed.escape((err as Error).message)}{/error-fg}`);
      this.screen.render();
      return;
    }
    if (pageNeedsSessions(this.page)) await this.readSessions();
    if (this.page.kind === "limits") this.limits = await this.source.readAllLimits().catch(() => []);
    this.render();
  }

  /** the text of the view, without tags: for tests */
  public get text(): string {
    return this.lines.map((l) => l.replace(/\{[^}]*\}/g, "")).join("\n");
  }

  private createBox(): void {
    const popup = this.mode === "popup";
    this.box = blessed.box({
      parent: popup ? this.screen : this.dockParent,
      ...(popup ? { top: "center", left: "center", width: "94%", height: "90%" } : this.dockPosition),
      border: "line",
      tags: true,
      scrollable: true,
      alwaysScroll: true,
      keys: false,
      mouse: true,
      scrollbar: { ch: " ", track: { bg: "track" }, style: { bg: "thumb" } } as any,
      label: " {bold}{title-fg}Server{/title-fg}{/bold} ",
      style: { border: { fg: popup ? "popup" : "border" }, focus: { border: { fg: popup ? "popup" : "focus" } } } as any,
      content: " reading the server status…",
    });
    const box = this.box;
    if (popup) asPopup(box);
    box.on("keypress", (ch: string, key: blessed.Widgets.Events.IKeyEventArg) => this.onKey(ch, key));
    box.on("resize", () => this.render());
    // a popup reads every key: the menu shortcuts must not act behind it
    if (popup) this.screen.grabKeys = true;
    box.focus();
    this.screen.render();
  }

  private destroyBox(): void {
    if (!this.box) return;
    if (this.mode === "popup" || this.screen.grabKeys) this.screen.grabKeys = false;
    this.box.destroy();
    this.box = undefined;
  }

  private async pageChanged(): Promise<void> {
    this.notice = undefined;
    if (pageNeedsSessions(this.page)) {
      this.startSessionsRefresh();
      if (!this.sessions) await this.readSessions();
    } else {
      this.stopSessionsRefresh();
    }
    if (this.page.kind === "limits" && !this.limits) this.limits = await this.source.readAllLimits().catch(() => []);
    this.box?.scrollTo(0);
    this.render();
  }

  private startSessionsRefresh(): void {
    if (this.sessionsTimer) return;
    this.sessionsTimer = setInterval(() => void this.readSessions().then(() => this.render()), SESSIONS_REFRESH_MS);
    this.sessionsTimer.unref?.();
  }

  private stopSessionsRefresh(): void {
    clearInterval(this.sessionsTimer);
    this.sessionsTimer = undefined;
  }

  private async readSessions(): Promise<void> {
    if (this.sessionsReading) return;
    this.sessionsReading = true;
    try {
      const sessions = await this.source.readSessionsDiagnostics();
      if (sessions) {
        this.previousSessions = this.sessions;
        this.sessions = sessions;
      }
    } catch (err) {
      const status = (err as Error).message;
      this.sessions = { sessions: { ok: false, status }, security: { ok: false, status }, subscriptions: { ok: false, status }, readAt: new Date() };
    } finally {
      this.sessionsReading = false;
    }
  }

  /**
   * The width the pages are laid out in: the box less its borders and scrollbar,
   * and one column more, because blessed wraps a line that fills the width and
   * ends with a closing tag ("…{/bold}").
   */
  private innerWidth(): number {
    return Math.max(20, ((this.box?.width as number) || 80) - 4);
  }

  private scheduleRender(): void {
    if (this.renderTimer) return;
    this.renderTimer = setTimeout(() => {
      this.renderTimer = undefined;
      this.render();
    }, 200);
  }

  /** the title and lines of the page shown */
  private buildPage(width: number, state: PageState): PageView {
    const page = state.page;
    const ourSessionId = this.source.clientStatistics().sessionId;
    const fromSections = (built: { title: string; sections: PanelSection[]; maxColumns?: number }, detail: Detail = 3): PageView => {
      const layout = layoutServerPanel(built.sections, width, detail, state.selected, built.maxColumns);
      const lines = [...layout.lines];
      if (layout.lines.some((l) => l.includes("("))) lines.push("", DERIVED_LEGEND);
      return { title: built.title, lines, items: layout.selectable.map(({ field, line }) => ({ line, drill: field.drill, nodeId: field.nodeId })) };
    };
    const waiting: PageView = { title: "…", lines: ["reading the diagnostics…"], items: [] };
    switch (page.kind) {
      case "overview": {
        const sections = serverPanelSections({
          snapshot: this.snapshot!,
          live: this.live,
          client: this.source.clientStatistics(),
          baseline: this.baseline,
        });
        const view = fromSections({ title: "", sections }, this.detail);
        const hidden = layoutServerPanel(sections, width, this.detail).hidden;
        if (this.detail < 3 && hidden > 0) view.lines.push(`{muted-fg}${hidden} more fields: [+]{/muted-fg}`);
        return view;
      }
      case "sessions":
        return this.sessions ? sessionsPage(this.sessions, ourSessionId, width, state.selected) : waiting;
      case "session":
        return this.sessions ? fromSections(sessionPage(this.sessions, page.sessionId, ourSessionId, new Date(), this.source.clientStatistics().user)) : waiting;
      case "certificate": {
        if (!this.sessions) return waiting;
        const built = certificatePage(this.sessions, page.sessionId);
        this.certificate = built.certificate;
        const view = fromSections(built);
        if (built.certificate) view.lines.push("", "{muted-fg}[w] write it to a PEM file (to trust it on a server: its PKI trusted/certs folder){/muted-fg}");
        if (this.notice) view.lines.push(this.notice);
        return view;
      }
      case "subscriptions":
        return this.sessions ? subscriptionsPage(this.sessions, page.sessionId, ourSessionId, width, state.selected, this.previousSessions) : waiting;
      case "subscription":
        return this.sessions ? fromSections(subscriptionPage(this.sessions, page.subscriptionId, this.previousSessions)) : waiting;
      case "rejected": {
        const summary = (this.live.diagnostics ?? this.snapshot?.values.diagnostics) as any;
        return fromSections(rejectedPage(summary, this.sessions));
      }
      case "limits":
        return this.limits ? fromSections(limitsPage(this.limits)) : waiting;
      case "profiles": {
        const v = this.snapshot?.values ?? {};
        return fromSections(
          profilesPage(Array.from((v.profiles ?? []) as string[]), Array.from((v.locales ?? []) as string[]), resolveNodeId(VariableIds.Server_ServerCapabilities_ServerProfileArray))
        );
      }
    }
  }

  private render(): void {
    if (!this.box || !this.snapshot) return;
    const state = this.stack[this.stack.length - 1];
    const width = this.innerWidth();
    let view = this.buildPage(width, state);
    // keep the selection on the page (rows come and go)
    if (state.selected >= view.items.length && view.items.length > 0) {
      state.selected = view.items.length - 1;
      view = this.buildPage(width, state);
    }
    // every line fits the box: a line the box wraps itself breaks the columns
    const fitted: string[] = [];
    const moved: number[] = [];
    view.lines.forEach((line, i) => {
      moved[i] = fitted.length;
      fitted.push(...wrapTagged(line, width, "  "));
    });
    this.items = view.items.map((item) => ({ ...item, line: moved[item.line] ?? item.line }));
    this.lines = fitted;

    const status = this.live.status ?? this.snapshot.values.status;
    const stateName = status ? (ServerState as any)[status.state] ?? String(status.state) : "";
    const dot = stateName === "Running" ? "{ok-fg}●{/ok-fg}" : "{error-fg}●{/error-fg}";
    const keys =
      this.stack.length > 1
        ? "[Enter] open  [Backspace] back  [g] go to  [d] dock  [Esc] close"
        : "[Enter] open  [g] go to  [+/-] detail  [R] re-read  [d] dock  [Esc] close";
    const label = this.label(dot, stateName, this.stack.map((s, i) => (i === this.stack.length - 1 ? view.title : this.titleOf(s.page))).slice(1), keys);
    this.box.setLabel(label.text);
    // the keys did not fit on the border: they go under the page
    if (!label.withKeys) this.lines.push("", ...wrapTagged(`{muted-fg}${keys}{/muted-fg}`, width, "  "));
    this.box.setContent(this.lines.join("\n"));
    const line = this.items[state.selected]?.line;
    if (line !== undefined) {
      const height = ((this.box.height as number) || 10) - 2;
      const top = this.box.getScroll();
      if (line < top || line >= top + height) this.box.scrollTo(line);
    }
    this.screen.render();
  }

  /**
   * The border label, never wider than the border: the keys go first, then the
   * pages before the last one become "…", then the last one is cut.
   */
  private label(dot: string, state: string, crumbs: string[], keys: string): { text: string; withKeys: boolean } {
    const room = Math.max(10, ((this.box?.width as number) || 80) - 4);
    const head = `Server ● ${state}`;
    const plain = (trail: string[], withKeys: boolean) => [head, ...trail].join(" › ").length + (withKeys ? keys.length + 2 : 0) + 2;
    let trail = crumbs.slice();
    let withKeys = plain(trail, true) <= room;
    while (!withKeys && trail.length > 1 && plain(trail, false) > room) {
      const first = trail.findIndex((t) => t !== "…");
      if (first < 0 || first === trail.length - 1) break;
      trail[first] = "…";
      trail = trail.filter((t, i) => !(t === "…" && trail[i - 1] === "…"));
    }
    if (!withKeys && plain(trail, false) > room && trail.length) {
      const last = trail.length - 1;
      trail[last] = truncate(trail[last], Math.max(1, trail[last].length - (plain(trail, false) - room)));
    }
    const text = trail.map((t) => ` › ${blessed.escape(t)}`).join("");
    return { text: ` {bold}{title-fg}Server{/title-fg}{/bold} ${dot} ${blessed.escape(state)}${text}${withKeys ? ` {muted-fg}${keys}{/muted-fg}` : ""} `, withKeys };
  }

  /** a short title for a page further down the breadcrumb */
  private titleOf(page: PageRef): string {
    switch (page.kind) {
      case "sessions":
        return "SessionDiagnosticsArray";
      case "session": {
        const s = this.sessions?.sessions.ok ? this.sessions.sessions.value.find((x) => String(x.sessionId) === page.sessionId) : undefined;
        return s?.sessionName ? String(s.sessionName) : "SessionDiagnostics";
      }
      case "subscriptions":
        return "SubscriptionDiagnosticsArray";
      case "subscription":
        return `SubscriptionDiagnostics ${page.subscriptionId}`;
      case "certificate":
        return "ClientCertificate";
      case "rejected":
        return "rejections";
      case "limits":
        return "ServerCapabilities";
      case "profiles":
        return "ServerProfileArray";
      default:
        return "";
    }
  }

  private onKey(ch: string, key: blessed.Widgets.Events.IKeyEventArg): void {
    const state = this.stack[this.stack.length - 1];
    const count = this.items.length;
    switch (key.full) {
      case "escape":
        void this.close();
        return;
      case "s":
        // a popup holds the keys, so the menu does not see this one; docked, the menu toggles the view
        if (this.mode === "popup") void this.close();
        return;
      case "backspace":
      case "left":
        void this.back();
        return;
      case "d":
        this.toggleDock();
        return;
      case "+":
      case "=":
        if (this.stack.length === 1 && this.detail < 3) this.detailShift++;
        break;
      case "-":
        if (this.stack.length === 1 && this.detail > 1) this.detailShift--;
        break;
      case "S-r":
      case "R":
        void this.reread();
        return;
      case "down":
      case "j":
        state.selected = Math.min(count - 1, state.selected + 1);
        break;
      case "up":
      case "k":
        state.selected = Math.max(0, state.selected - 1);
        break;
      case "pagedown":
        state.selected = Math.min(count - 1, state.selected + 10);
        break;
      case "pageup":
        state.selected = Math.max(0, state.selected - 10);
        break;
      case "home":
        state.selected = 0;
        break;
      case "end":
        state.selected = Math.max(0, count - 1);
        break;
      // one Enter press arrives as "return" and "enter": react to "enter" only
      case "enter":
      case "right": {
        const item = this.items[state.selected];
        if (item?.drill && pageKey(item.drill) !== pageKey(this.page)) void this.openPage(item.drill);
        else if (item?.nodeId && key.full === "enter") this.goToNode(item.nodeId);
        return;
      }
      case "w":
        if (this.page.kind === "certificate") this.writeCertificate();
        return;
      case "g": {
        const item = this.items[state.selected];
        if (item?.nodeId) this.goToNode(item.nodeId);
        return;
      }
      default:
        void ch;
        return;
    }
    this.render();
  }

  /** [w] on a certificate page: write it as PEM in the current folder, named as a PKI store names it */
  private writeCertificate(): void {
    const cert = this.certificate;
    if (!cert) return;
    const file = path.resolve(this.certificateFolder, cert.pkiFileName);
    try {
      fs.writeFileSync(file, cert.pem);
      this.notice = `{ok-fg}✔ written to ${blessed.escape(file)}{/ok-fg}`;
      console.log(`client certificate written to ${file}`);
    } catch (err) {
      this.notice = `{error-fg}✘ cannot write ${blessed.escape(file)}: ${blessed.escape((err as Error).message)}{/error-fg}`;
    }
    this.render();
  }

  /** the tree is behind a popup: close it first; a docked view stays */
  private goToNode(nodeId: NodeId): void {
    if (this.mode === "popup") void this.close().then(() => this.goTo(nodeId));
    else this.goTo(nodeId);
  }
}
