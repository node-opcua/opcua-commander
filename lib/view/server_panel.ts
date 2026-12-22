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
import { NodeId, resolveNodeId, ServerState, VariableIds } from "node-opcua-client";
import type { ClientStatistics } from "../model/model.js";
import type { ServerSnapshot, ServerVariable } from "../model/server_info.js";
import { formatSize, rangeGauge, truncate } from "../model/value_format.js";

export type Detail = 1 | 2 | 3;

export interface PanelField {
  label: string;
  /** plain text (no tags) */
  value: string;
  /** the least detail level that shows it: 1 key figures, 2 normal, 3 everything */
  level: Detail;
  color?: string;
  /** the variable behind it, for Enter (go to it in the tree) */
  nodeId?: NodeId;
}

export interface PanelSection {
  title: string;
  level: Detail;
  fields: PanelField[];
}

export interface ServerPanelData {
  snapshot: ServerSnapshot;
  /** live values received since the snapshot, which win over it */
  live: Partial<Record<ServerVariable, any>>;
  client: ClientStatistics;
  /** the diagnostics counters when the panel opened: a rise since then is marked ▲ */
  baseline?: Record<string, number>;
  now?: Date;
}

const nodeId = (name: keyof typeof VariableIds) => (VariableIds[name] !== undefined ? resolveNodeId(VariableIds[name]) : undefined);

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
  if (level >= 200) return { text: "healthy" };
  if (level >= 2) return { text: "degraded", color: "#ff9900" };
  if (level === 1) return { text: "no data", color: "red" };
  return { text: "maintenance", color: "red" };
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

/** the sections of the panel, from what the server returned */
export function serverPanelSections(data: ServerPanelData): PanelSection[] {
  const v = { ...data.snapshot.values, ...data.live } as Record<string, any>;
  const now = data.now ?? new Date();
  const sections: PanelSection[] = [];
  const status = v.status;

  // STATUS
  const statusFields: PanelField[] = [];
  if (status) {
    const stateName = typeof status.state === "number" ? (ServerState as any)[status.state] ?? String(status.state) : String(status.state);
    statusFields.push({ label: "State", value: stateName, level: 1, color: stateName === "Running" ? "green" : "red", nodeId: nodeId("Server_ServerStatus_State") });
  }
  if (typeof v.serviceLevel === "number") {
    const sl = serviceLevelText(v.serviceLevel);
    statusFields.push({ label: "Service level", value: `${v.serviceLevel} ${rangeGauge(v.serviceLevel, 0, 255, 8)} ${sl.text}`, level: 1, color: sl.color, nodeId: nodeId("Server_ServiceLevel") });
  }
  if (status?.startTime instanceof Date && status.startTime.getTime() > 0) {
    const serverNow: Date = status.currentTime instanceof Date ? status.currentTime : now;
    statusFields.push({ label: "Up", value: uptime(serverNow.getTime() - status.startTime.getTime()), level: 1, nodeId: nodeId("Server_ServerStatus_StartTime") });
    statusFields.push({ label: "Started", value: localDateTime(status.startTime), level: 2, nodeId: nodeId("Server_ServerStatus_StartTime") });
  }
  if (status?.currentTime instanceof Date) {
    const offset = data.snapshot.clockOffsetMs;
    const offsetText = offset === undefined ? "" : `  (${offset >= 0 ? "+" : "−"}${(Math.abs(offset) / 1000).toFixed(1)} s)`;
    statusFields.push({
      label: "Server clock",
      value: localDateTime(status.currentTime).slice(11) + offsetText,
      level: 1,
      color: offset !== undefined && Math.abs(offset) > 2000 ? "#ff9900" : undefined,
      nodeId: nodeId("Server_ServerStatus_CurrentTime"),
    });
  }
  if (status) {
    const seconds = status.secondsTillShutdown ?? 0;
    const reason = status.shutdownReason?.text ?? "";
    statusFields.push({
      label: "Shutdown",
      value: seconds > 0 ? `in ${uptime(seconds * 1000)}${reason ? ": " + reason : ""}` : "—",
      level: seconds > 0 ? 1 : 2,
      color: seconds > 0 ? "red" : undefined,
      nodeId: nodeId("Server_ServerStatus_SecondsTillShutdown"),
    });
  }
  if (typeof v.redundancy === "number") {
    statusFields.push({ label: "Redundancy", value: REDUNDANCY[v.redundancy] ?? String(v.redundancy), level: 2, nodeId: nodeId("Server_ServerRedundancy_RedundancySupport") });
  }
  if (typeof v.auditing === "boolean") {
    statusFields.push({ label: "Auditing", value: v.auditing ? "on" : "off", level: 2, nodeId: nodeId("Server_Auditing") });
  }
  sections.push({ title: "Status", level: 1, fields: statusFields });

  // SESSIONS & SUBSCRIPTIONS
  const diag = v.diagnostics;
  const sessionFields: PanelField[] = [];
  const summary = (name: string) => nodeId(`Server_ServerDiagnostics_ServerDiagnosticsSummary_${name}` as keyof typeof VariableIds);
  if (v.diagnosticsEnabled === false) {
    sessionFields.push({ label: "Diagnostics", value: "turned off on the server", level: 1, color: "#ff9900", nodeId: nodeId("Server_ServerDiagnostics_EnabledFlag") });
  } else if (diag) {
    const rise = (key: string, value: number) => (data.baseline && value > (data.baseline[key] ?? value) ? " ▲" : "");
    const of = (current: number, max: unknown) => (typeof max === "number" && max > 0 ? `${current} of ${groupDigits(max)}` : String(current));
    sessionFields.push({ label: "Sessions", value: of(diag.currentSessionCount, v.maxSessions), level: 1, nodeId: summary("CurrentSessionCount") });
    sessionFields.push({
      label: "  total",
      value: `${diag.cumulatedSessionCount} · timed out ${diag.sessionTimeoutCount} · aborted ${diag.sessionAbortCount}`,
      level: 2,
      nodeId: summary("CumulatedSessionCount"),
    });
    sessionFields.push({ label: "Subscriptions", value: of(diag.currentSubscriptionCount, v.maxSubscriptions), level: 1, nodeId: summary("CurrentSubscriptionCount") });
    sessionFields.push({ label: "  total", value: String(diag.cumulatedSubscriptionCount), level: 2, nodeId: summary("CumulatedSubscriptionCount") });
    const requestsRise = rise("rejectedRequestsCount", diag.rejectedRequestsCount);
    sessionFields.push({
      label: "Rejected req.",
      value: `${diag.rejectedRequestsCount}${requestsRise}`,
      level: 1,
      color: requestsRise ? "yellow" : undefined,
      nodeId: summary("RejectedRequestsCount"),
    });
    const securityRise = rise("securityRejectedRequestsCount", diag.securityRejectedRequestsCount);
    sessionFields.push({
      label: "  security",
      value: `${diag.securityRejectedRequestsCount}${securityRise}`,
      level: securityRise ? 1 : 2,
      color: securityRise ? "red" : undefined,
      nodeId: summary("SecurityRejectedRequestsCount"),
    });
    const sessionsRise = rise("rejectedSessionCount", diag.rejectedSessionCount) || rise("securityRejectedSessionCount", diag.securityRejectedSessionCount);
    sessionFields.push({
      label: "Rejected sess.",
      value: `${diag.rejectedSessionCount} · security ${diag.securityRejectedSessionCount}${sessionsRise}`,
      level: sessionsRise ? 1 : 2,
      color: sessionsRise ? "yellow" : undefined,
      nodeId: summary("RejectedSessionCount"),
    });
    sessionFields.push({ label: "Views", value: String(diag.serverViewCount), level: 3, nodeId: summary("ServerViewCount") });
    sessionFields.push({ label: "Publ. intervals", value: String(diag.publishingIntervalCount), level: 3, nodeId: summary("PublishingIntervalCount") });
  }
  if (sessionFields.length) sections.push({ title: "Sessions & subscriptions", level: 1, fields: sessionFields });

  // THIS CLIENT
  const c = data.client;
  const clientFields: PanelField[] = [
    { label: "As", value: c.user, level: 1 },
    { label: "Round-trip", value: `${data.snapshot.roundTripMs} ms (${localDateTime(data.snapshot.readAt).slice(11)})`, level: 1 },
    { label: "Monitored", value: `${groupDigits(c.monitoredItems)} items`, level: 1 },
    { label: "Reconnections", value: String(c.reconnectionCount), level: 1, color: c.reconnectionCount > 0 ? "yellow" : undefined },
  ];
  if (c.sessionId) {
    clientFields.push({ label: "Session", value: c.sessionId, level: 2 });
    if (c.sessionTimeoutMs) clientFields.push({ label: "  timeout", value: uptime(c.sessionTimeoutMs), level: 2 });
  }
  clientFields.push({ label: "Requests", value: groupDigits(c.transactionCount), level: 2 });
  clientFields.push({ label: "  bytes", value: `sent ${formatSize(c.sentBytes)} · recv ${formatSize(c.receivedBytes)}`, level: 2 });
  clientFields.push({ label: "Token renewals", value: String(c.tokenRenewalCount), level: 3 });
  sections.push({ title: "This client", level: 1, fields: clientFields });

  // LIMITS
  const limits: [string, ServerVariable, Detail, keyof typeof VariableIds][] = [
    ["Max sessions", "maxSessions", 2, "Server_ServerCapabilities_MaxSessions"],
    ["Max subscr.", "maxSubscriptions", 2, "Server_ServerCapabilities_MaxSubscriptions"],
    ["Max mon. items", "maxMonitoredItems", 2, "Server_ServerCapabilities_MaxMonitoredItems"],
    ["Subscr./session", "maxSubscriptionsPerSession", 3, "Server_ServerCapabilities_MaxSubscriptionsPerSession"],
    ["Nodes per read", "maxNodesPerRead", 2, "Server_ServerCapabilities_OperationLimits_MaxNodesPerRead"],
    ["Nodes per write", "maxNodesPerWrite", 3, "Server_ServerCapabilities_OperationLimits_MaxNodesPerWrite"],
    ["Nodes per browse", "maxNodesPerBrowse", 2, "Server_ServerCapabilities_OperationLimits_MaxNodesPerBrowse"],
    ["Methods per call", "maxNodesPerMethodCall", 3, "Server_ServerCapabilities_OperationLimits_MaxNodesPerMethodCall"],
    ["Paths per transl.", "maxNodesPerTranslate", 3, "Server_ServerCapabilities_OperationLimits_MaxNodesPerTranslateBrowsePathsToNodeIds"],
    ["Mon. items/call", "maxMonitoredItemsPerCall", 2, "Server_ServerCapabilities_OperationLimits_MaxMonitoredItemsPerCall"],
    ["Browse cont. pts", "maxBrowseContinuationPoints", 3, "Server_ServerCapabilities_MaxBrowseContinuationPoints"],
    ["Max array length", "maxArrayLength", 3, "Server_ServerCapabilities_MaxArrayLength"],
    ["Max string length", "maxStringLength", 3, "Server_ServerCapabilities_MaxStringLength"],
    ["Max bytestring", "maxByteStringLength", 3, "Server_ServerCapabilities_MaxByteStringLength"],
  ];
  const limitFields: PanelField[] = [];
  if (typeof v.minSampleRate === "number") {
    limitFields.push({ label: "Min sample rate", value: `${v.minSampleRate} ms`, level: 2, nodeId: nodeId("Server_ServerCapabilities_MinSupportedSampleRate") });
  }
  for (const [label, name, level, id] of limits) {
    const text = limit(v[name]);
    if (text !== undefined) limitFields.push({ label, value: text, level, nodeId: nodeId(id), color: text === "no limit" ? "gray" : undefined });
  }
  if (limitFields.length) sections.push({ title: "Limits", level: 2, fields: limitFields });

  // BUILD
  const build = status?.buildInfo;
  if (build) {
    const buildId = nodeId("Server_ServerStatus_BuildInfo");
    const version = [build.softwareVersion, build.buildNumber ? `(build ${build.buildNumber})` : ""].filter(Boolean).join(" ");
    const buildFields: PanelField[] = [
      { label: "Product", value: `${build.productName ?? ""} ${version}`.trim(), level: 2, nodeId: buildId },
      { label: "Manufacturer", value: build.manufacturerName ?? "", level: 2, nodeId: buildId },
      { label: "Product URI", value: build.productUri ?? "", level: 3, nodeId: buildId },
    ];
    if (build.buildDate instanceof Date && build.buildDate.getTime() > 0) {
      buildFields.push({ label: "Built", value: build.buildDate.toISOString().slice(0, 10), level: 3, nodeId: buildId });
    }
    sections.push({ title: "Build", level: 2, fields: buildFields });
  }

  // PROFILES & LOCALES
  const profiles: string[] = Array.isArray(v.profiles) ? v.profiles : v.profiles ? Array.from(v.profiles) : [];
  const locales: string[] = Array.isArray(v.locales) ? v.locales : v.locales ? Array.from(v.locales) : [];
  if (profiles.length || locales.length) {
    const profileId = nodeId("Server_ServerCapabilities_ServerProfileArray");
    const fields: PanelField[] = [
      { label: "Profiles", value: String(profiles.length), level: 2, nodeId: profileId },
      ...profiles.map((p) => ({ label: "", value: profileName(p), level: 3 as Detail, nodeId: profileId })),
      { label: "Locales", value: locales.join(" · ") || "—", level: 2, nodeId: nodeId("Server_ServerCapabilities_LocaleIdArray") },
    ];
    sections.push({ title: "Profiles & locales", level: 2, fields });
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

/** 1, 2 or 3 columns from the inner width */
export function columnsFor(width: number): number {
  return width >= 140 ? 3 : width >= 90 ? 2 : 1;
}

export interface PanelLayout {
  lines: string[];
  /** the fields that can be selected (they have a variable behind them), in reading order */
  selectable: { field: PanelField; line: number }[];
  /** fields hidden by the detail level */
  hidden: number;
}

/**
 * Lay the sections out for an inner width and a detail level: sections fill
 * the columns in order, each column about as tall as the others.
 */
export function layoutServerPanel(sections: PanelSection[], width: number, detail: Detail, selected = -1): PanelLayout {
  const columns = columnsFor(width);
  let hidden = 0;
  const visible = sections
    .filter((s) => s.level <= detail || (hidden += s.fields.length, false))
    .map((s) => ({ ...s, fields: s.fields.filter((f) => f.level <= detail || (hidden++, false)) }))
    .filter((s) => s.fields.length > 0);

  // share the sections between the columns, in order, so that the tallest column is as short as can be
  const heights = visible.map((s) => s.fields.length + 2);
  const columnSections = splitInOrder(visible, heights, columns);

  const columnWidth = Math.floor((width - (columns - 1) * 3) / columns);
  type Cell = { text: string; field?: PanelField };
  const columnCells: Cell[][] = columnSections.map((secs) => {
    const labelWidth = Math.min(17, Math.max(0, ...secs.flatMap((s) => s.fields.map((f) => f.label.length))));
    const cells: Cell[] = [];
    secs.forEach((section, i) => {
      if (i > 0) cells.push({ text: "" });
      cells.push({ text: `{bold}{cyan-fg}${blessed.escape(section.title.toUpperCase())}{/cyan-fg}{/bold}` });
      for (const field of section.fields) cells.push({ text: "", field });
    });
    return cells.map((cell) => {
      if (!cell.field) return cell;
      const f = cell.field;
      const label = (f.label.length > labelWidth ? truncate(f.label, labelWidth) : f.label).padEnd(labelWidth);
      const value = truncate(f.value, Math.max(4, columnWidth - labelWidth - 1));
      const painted = f.color ? `{${f.color}-fg}${blessed.escape(value)}{/${f.color}-fg}` : blessed.escape(value);
      return { text: `{gray-fg}${blessed.escape(label)}{/gray-fg} ${painted}`, field: f };
    });
  });

  // reading order: column by column
  const selectable: PanelLayout["selectable"] = [];
  columnCells.forEach((cells) => cells.forEach((cell, line) => cell.field?.nodeId && selectable.push({ field: cell.field, line })));
  const selectedField = selectable[selected]?.field;

  const rows = Math.max(0, ...columnCells.map((c) => c.length));
  const lines: string[] = [];
  for (let line = 0; line < rows; line++) {
    const parts = columnCells.map((cells) => {
      const cell = cells[line];
      if (!cell) return " ".repeat(columnWidth);
      const visibleLength = [...cell.text.replace(/\{[^}]*\}/g, "")].length;
      const text = cell.field && cell.field === selectedField ? `{inverse}${cell.text}{/inverse}` : cell.text;
      return text + " ".repeat(Math.max(0, columnWidth - visibleLength));
    });
    lines.push(parts.join(" {gray-fg}│{/gray-fg} ").replace(/\s+$/, ""));
  }
  return { lines, selectable, hidden };
}

/** cut `items` (in order) into at most `parts` runs whose largest total height is the smallest */
export function splitInOrder<T>(items: T[], heights: number[], parts: number): T[][] {
  if (items.length === 0) return [[]];
  let best: { cuts: number[]; worst: number } | undefined;
  const sum = (from: number, to: number) => heights.slice(from, to).reduce((a, b) => a + b, 0);
  const tryCuts = (cuts: number[]) => {
    const bounds = [0, ...cuts, items.length];
    const worst = Math.max(...bounds.slice(1).map((end, i) => sum(bounds[i], end)));
    // on a tie, the split with more columns wins
    if (!best || worst < best.worst || (worst === best.worst && cuts.length > best.cuts.length)) best = { cuts, worst };
  };
  const search = (start: number, cuts: number[]) => {
    tryCuts(cuts);
    if (cuts.length >= parts - 1) return;
    for (let cut = start + 1; cut < items.length; cut++) search(cut, [...cuts, cut]);
  };
  search(0, []);
  const bounds = [0, ...best!.cuts, items.length];
  return bounds.slice(1).map((end, i) => items.slice(bounds[i], end));
}

export interface ServerPanelSource {
  readServerSnapshot(): Promise<ServerSnapshot | undefined>;
  watchServer(onChange: (name: ServerVariable, value: any) => void): Promise<() => Promise<void>>;
  clientStatistics(): ClientStatistics;
}

export class ServerPanel {
  private box?: blessed.Widgets.BoxElement;
  private previousFocus?: blessed.Widgets.BlessedElement;
  private snapshot?: ServerSnapshot;
  private live: Partial<Record<ServerVariable, any>> = {};
  private baseline?: Record<string, number>;
  private stopWatching?: () => Promise<void>;
  /** +1 / -1 from the detail the width gives, set with [+] / [-] */
  private detailShift = 0;
  private selected = 0;
  private layout?: PanelLayout;
  private renderTimer?: NodeJS.Timeout;

  constructor(
    private screen: blessed.Widgets.Screen,
    private parent: blessed.Widgets.Node,
    private position: { top: number | string; left: number | string; width: number | string; height: number | string },
    private source: ServerPanelSource,
    private goTo: (nodeId: NodeId) => void
  ) {}

  public get isOpen(): boolean {
    return !!this.box;
  }

  /** the detail level now shown */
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
    this.box = blessed.box({
      parent: this.parent,
      ...this.position,
      border: "line",
      tags: true,
      scrollable: true,
      alwaysScroll: true,
      keys: false,
      mouse: true,
      scrollbar: { ch: " ", track: { bg: "cyan" }, style: { inverse: true } } as any,
      label: " {bold}{cyan-fg}Server{/cyan-fg}{/bold} ",
      style: { border: { fg: "cyan" }, focus: { border: { fg: "yellow" } } } as any,
      content: " reading the server status…",
    });
    const box = this.box;
    box.on("keypress", (ch: string, key: blessed.Widgets.Events.IKeyEventArg) => this.onKey(ch, key));
    box.on("resize", () => this.render());
    box.focus();
    this.screen.render();

    await this.reread();
    if (this.box !== box) return; // closed while reading
    try {
      this.stopWatching = await this.source.watchServer((name, value) => {
        this.live[name] = value;
        this.scheduleRender();
      });
    } catch (err) {
      console.log("server panel: cannot follow the server status:", (err as Error).message);
    }
    if (this.box !== box) await this.stopWatching?.();
  }

  public async close(): Promise<void> {
    if (!this.box) return;
    clearTimeout(this.renderTimer);
    this.renderTimer = undefined;
    const stop = this.stopWatching;
    this.stopWatching = undefined;
    this.box.destroy();
    this.box = undefined;
    this.layout = undefined;
    this.previousFocus?.focus();
    this.screen.render();
    await stop?.();
  }

  /** read the whole snapshot again ([R]); the rise markers keep the counts from when the panel opened */
  public async reread(): Promise<void> {
    try {
      const snapshot = await this.source.readServerSnapshot();
      if (!snapshot) {
        this.box?.setContent(" {red-fg}not connected{/red-fg}");
        this.screen.render();
        return;
      }
      this.snapshot = snapshot;
      this.live = {};
      this.baseline ??= diagnosticsBaseline(snapshot);
    } catch (err) {
      this.box?.setContent(` {red-fg}cannot read the server status: ${blessed.escape((err as Error).message)}{/red-fg}`);
      this.screen.render();
      return;
    }
    this.render();
  }

  /** the text of the panel, without tags: for tests */
  public get text(): string {
    return (this.layout?.lines ?? []).map((l) => l.replace(/\{[^}]*\}/g, "")).join("\n");
  }

  private innerWidth(): number {
    return Math.max(20, ((this.box?.width as number) || 80) - 3);
  }

  private scheduleRender(): void {
    if (this.renderTimer) return;
    this.renderTimer = setTimeout(() => {
      this.renderTimer = undefined;
      this.render();
    }, 200);
  }

  private render(): void {
    if (!this.box || !this.snapshot) return;
    const sections = serverPanelSections({
      snapshot: this.snapshot,
      live: this.live,
      client: this.source.clientStatistics(),
      baseline: this.baseline,
    });
    const width = this.innerWidth();
    this.layout = layoutServerPanel(sections, width, this.detail, this.selected);
    this.selected = Math.min(this.selected, Math.max(0, this.layout.selectable.length - 1));
    const status = this.live.status ?? this.snapshot.values.status;
    const stateName = status ? (ServerState as any)[status.state] ?? String(status.state) : "";
    const dot = stateName === "Running" ? "{green-fg}●{/green-fg}" : "{red-fg}●{/red-fg}";
    const more = this.detail < 3 && this.layout.hidden > 0 ? ` {gray-fg}${this.layout.hidden} more [+]{/gray-fg}` : "";
    this.box.setLabel(` {bold}{cyan-fg}Server{/cyan-fg}{/bold} ${dot} ${blessed.escape(stateName)}${more} {gray-fg}[+/-] detail  [R] re-read  [Enter] go to  [s] close{/gray-fg} `);
    this.box.setContent(this.layout.lines.join("\n"));
    const line = this.layout.selectable[this.selected]?.line;
    if (line !== undefined) {
      const height = ((this.box.height as number) || 10) - 2;
      const top = this.box.getScroll();
      if (line < top || line >= top + height) this.box.scrollTo(line);
    }
    this.screen.render();
  }

  private onKey(ch: string, key: blessed.Widgets.Events.IKeyEventArg): void {
    const count = this.layout?.selectable.length ?? 0;
    switch (key.full) {
      case "escape":
        void this.close();
        return;
      case "+":
      case "=":
        if (this.detail < 3) this.detailShift++;
        break;
      case "-":
        if (this.detail > 1) this.detailShift--;
        break;
      case "S-r":
      case "R":
        void this.reread();
        return;
      case "down":
      case "j":
        this.selected = Math.min(count - 1, this.selected + 1);
        break;
      case "up":
      case "k":
        this.selected = Math.max(0, this.selected - 1);
        break;
      case "pagedown":
        this.selected = Math.min(count - 1, this.selected + 10);
        break;
      case "pageup":
        this.selected = Math.max(0, this.selected - 10);
        break;
      case "enter": {
        // one Enter press arrives as "return" and "enter": react to "enter" only
        const field = this.layout?.selectable[this.selected]?.field;
        if (field?.nodeId) {
          const target = field.nodeId;
          void this.close().then(() => this.goTo(target));
        }
        return;
      }
      default:
        void ch;
        return;
    }
    this.render();
  }
}
