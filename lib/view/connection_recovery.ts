/**
 * The connection recovery screen: shown instead of an empty explorer when
 * opcua-commander cannot connect. It says what failed in plain words and how to
 * fix it, shows the client certificate when the server does not trust it, and
 * lists the server's endpoints so that another one can be picked, without
 * leaving the app.
 */
import blessed from "blessed";
import { asPopup } from "../widget/popup_surface.js";
import "../theme/roles.js";
import { MessageSecurityMode, SecurityPolicy, UserTokenType } from "node-opcua-client";
import { readCertificate } from "node-opcua-crypto";
import type { Model } from "../model/model.js";
import type { ConnectionFailure } from "../model/connection_diagnosis.js";
import { describeCertificate, EndpointReport, EndpointSummary, modesPickingEndpoint } from "../model/endpoints.js";
import { connectCommands, endpointRow, maxSecurityLevel, tagPainter as p } from "./endpoint_format.js";
import { securityModeName } from "../security/security.js";

/** failures where the server cannot be reached, so its endpoints cannot be read either */
const NETWORK_FAILURES = new Set(["unreachable", "host-unknown", "timeout"]);

/** word-wrap plain text */
export function wrap(text: string, width: number): string[] {
  const lines: string[] = [];
  let line = "";
  for (const word of text.split(/\s+/).filter(Boolean)) {
    if (line && line.length + 1 + word.length > width) {
      lines.push(line);
      line = word;
    } else {
      line = line ? line + " " + word : word;
    }
  }
  if (line) lines.push(line);
  return lines.length ? lines : [""];
}

export interface RecoveryCallbacks {
  /** the connection is up: show the address space */
  onConnected: () => void;
  onQuit: () => void;
}

export class ConnectionRecovery {
  private container?: blessed.Widgets.BoxElement;
  private infoBox?: blessed.Widgets.BoxElement;
  private list?: blessed.Widgets.ListElement;
  private statusBox?: blessed.Widgets.BoxElement;
  private failure?: ConnectionFailure;
  private report?: EndpointReport;
  private reportError?: string;
  private attempts = 1;
  private busy?: string;

  constructor(private screen: blessed.Widgets.Screen, private model: Model, private callbacks: RecoveryCallbacks) {}

  public get isOpen(): boolean {
    return !!this.container;
  }

  public async open(failure: ConnectionFailure): Promise<void> {
    this.failure = failure;
    this.attempts = 1;
    if (!this.container) {
      this.build();
    }
    this.render();
    await this.readEndpoints();
  }

  public close(): void {
    if (!this.container) return;
    this.screen.grabKeys = false;
    this.container.destroy();
    this.container = undefined;
    this.list = undefined;
    this.infoBox = undefined;
    this.statusBox = undefined;
    this.screen.render();
  }

  private build(): void {
    const info = this.model.getConnectionInfo();
    this.container = asPopup(blessed.box({
      parent: this.screen,
      top: "center",
      left: "center",
      width: "90%",
      height: "90%",
      border: "line",
      tags: true,
      label: ` {bold}{error-fg}✖ Cannot connect{/error-fg}{/bold} {muted-fg}${p.text(info.endpointUrl)}{/muted-fg} `,
      style: { border: { fg: "error" } },
    }));
    this.infoBox = blessed.box({ parent: this.container, top: 1, left: 2, width: "100%-6", height: 1, tags: true });
    this.list = blessed.list({
      parent: this.container,
      top: 2,
      left: 2,
      width: "100%-6",
      height: 1,
      tags: true,
      keys: false,
      mouse: true,
      style: { selected: { bg: "selection", fg: "selectionText", bold: true } },
    });
    this.statusBox = blessed.box({ parent: this.container, bottom: 1, left: 2, width: "100%-6", height: 3, tags: true });

    // the screen reads every key while this is open: the explorer's keys must not act behind it
    this.screen.grabKeys = true;
    this.container.on("keypress", (ch: string, key: blessed.Widgets.Events.IKeyEventArg) => this.onKey(ch, key));
    this.list.on("select item", () => this.renderStatus());
    this.container.focus();
  }

  private async readEndpoints(): Promise<void> {
    if (!this.failure || NETWORK_FAILURES.has(this.failure.kind)) {
      this.report = undefined;
      this.reportError = "the server could not be reached, so its endpoints are unknown";
      this.render();
      return;
    }
    if (this.report) {
      return;
    }
    this.reportError = undefined;
    this.busy = "reading the server's endpoints…";
    this.render();
    try {
      this.report = await this.model.discoverServerEndpoints();
    } catch (err) {
      this.reportError = "cannot read the server's endpoints: " + (err as Error).message;
    }
    this.busy = undefined;
    this.render();
  }

  private isFailedEndpoint(ep: EndpointSummary): boolean {
    const info = this.model.getConnectionInfo();
    return ep.securityMode === info.securityMode && ep.policy.uri === info.securityPolicy;
  }

  /** the text above the endpoint list */
  public infoLines(width: number): string[] {
    const f = this.failure;
    if (!f) return [];
    const info = this.model.getConnectionInfo();
    const out: string[] = [];
    out.push(`{bold}{error-fg}${p.text(f.title)}{/error-fg}{/bold}`);
    const facts = [
      f.code,
      f.stage === "channel" ? "secure channel" : "session",
      info.securityMode === MessageSecurityMode.None ? "no security" : `${securityModeName(info.securityMode)} · ${info.securityPolicy.split("#").pop()}`,
      info.identity,
      this.attempts > 1 ? `attempt ${this.attempts}` : undefined,
    ].filter(Boolean);
    out.push(`{muted-fg}${p.text(facts.join(" · "))}{/muted-fg}`);
    out.push("");
    for (const line of wrap(f.explanation, width)) out.push(p.text(line));
    out.push("");
    out.push("{bold}How to fix it{/bold}");
    f.fixes.forEach((fix, i) => {
      wrap(fix, width - 5).forEach((line, j) => out.push(`${j === 0 ? `  ${i + 1}. ` : "     "}${p.text(line)}`));
    });

    if (f.kind === "certificate-rejected" && info.activeCertificateFile) {
      out.push("");
      out.push(`{bold}The certificate to trust{/bold} {muted-fg}(opcua-commander, ${this.model.isEcc() ? "ECC" : "RSA"}){/muted-fg}`);
      out.push(`  {accent-fg}${p.text(info.activeCertificateFile)}{/accent-fg}`);
      try {
        const cert = describeCertificate(readCertificate(info.activeCertificateFile));
        if (cert) {
          out.push(`  {muted-fg}SHA-1{/muted-fg} ${p.text(cert.sha1Thumbprint)}`);
          out.push(`  {muted-fg}${p.text(cert.subject)} · ${p.text(cert.keyDescription)}{/muted-fg}`);
        }
      } catch {
        // the path is enough
      }
    }
    out.push("");
    for (const line of wrap("error: " + f.rawMessage, width)) out.push(`{muted-fg}${p.text(line)}{/muted-fg}`);
    out.push("");
    if (this.report) {
      out.push("{bold}Endpoints of the server{/bold} {muted-fg}↑/↓ select · Enter connect{/muted-fg}");
    } else if (this.reportError) {
      out.push(`{muted-fg}${p.text(this.reportError)}{/muted-fg}`);
    }
    return out;
  }

  /** one row of the endpoint list */
  private endpointLine(ep: EndpointSummary, maxLevel: number): string {
    let row = endpointRow(ep, p, false, maxLevel, 23, 6);
    const modes = this.report ? modesPickingEndpoint(this.report, ep) : [];
    if (modes.length) row += `  {accent-fg}${modes.map((m) => "--mode " + m).join(" ")}{/accent-fg}`;
    if (this.isFailedEndpoint(ep)) row += "  {error-fg}✖ failed{/error-fg}";
    if (!ep.policy.supported) row += "  {muted-fg}not supported{/muted-fg}";
    return row;
  }

  private render(): void {
    if (!this.container || !this.infoBox || !this.list) return;
    const width = Math.max(40, ((this.screen.width as number) || 100) * 0.9 - 8);
    const lines = this.infoLines(Math.floor(width));
    const innerHeight = Math.max(10, Math.floor(((this.screen.height as number) || 40) * 0.9) - 2);
    const statusHeight = 3;
    const infoHeight = Math.min(lines.length, innerHeight - statusHeight - 3);
    this.infoBox.height = infoHeight;
    this.infoBox.setContent(lines.join("\n"));

    const endpoints = this.report?.endpoints ?? [];
    if (endpoints.length) {
      const maxLevel = maxSecurityLevel(this.report!);
      const selected = (this.list as any).selected ?? 0;
      this.list.setItems(endpoints.map((ep) => this.endpointLine(ep, maxLevel)) as any);
      this.list.top = 1 + infoHeight;
      this.list.height = Math.max(1, Math.min(endpoints.length, innerHeight - infoHeight - statusHeight - 1));
      this.list.show();
      if (!(this.list as any)._recoveryInit) {
        (this.list as any)._recoveryInit = true;
        // start on the endpoint --mode auto picks, or the one that failed
        const start = endpoints.findIndex((e) => e === this.report!.best && !this.isFailedEndpoint(e));
        this.list.select(start >= 0 ? start : Math.max(0, endpoints.findIndex((e) => this.isFailedEndpoint(e))));
      } else {
        this.list.select(selected);
      }
    } else {
      this.list.hide();
    }
    this.renderStatus();
  }

  private selectedEndpoint(): EndpointSummary | undefined {
    if (!this.report || !this.list || this.list.hidden) return undefined;
    return this.report.endpoints[(this.list as any).selected ?? 0];
  }

  private renderStatus(): void {
    if (!this.statusBox) return;
    const lines: string[] = [];
    const ep = this.selectedEndpoint();
    if (this.busy) {
      lines.push(`{warn-fg}${p.text(this.busy)}{/warn-fg}`);
    } else if (ep) {
      const [command] = connectCommands(this.report!, ep);
      lines.push(
        ep.policy.supported
          ? `{muted-fg}Enter connects to #${ep.index} · same as{/muted-fg} {accent-fg}${p.text(command ?? "")}{/accent-fg}`
          : ep.policy.family === "pqc"
            ? `{error-fg}${p.text(ep.policy.name)} is post-quantum: node-opcua has no post-quantum SecureChannel yet{/error-fg}`
            : `{error-fg}opcua-commander does not support ${p.text(ep.policy.name)}{/error-fg}`
      );
    } else {
      lines.push("");
    }
    lines.push("");
    const keys = ["{key-fg}r{/key-fg} retry"];
    if (ep && ep.policy.supported) keys.push("{key-fg}Enter{/key-fg} connect to the selected endpoint");
    if (this.failure?.kind === "identity-rejected") keys.push("{key-fg}a{/key-fg} connect anonymously");
    keys.push("{key-fg}q{/key-fg} quit");
    lines.push(keys.join("   "));
    this.statusBox.setContent(lines.join("\n"));
    this.screen.render();
  }

  private onKey(ch: string, key: blessed.Widgets.Events.IKeyEventArg): void {
    if (key.full === "q" || key.full === "C-c") {
      this.callbacks.onQuit();
      return;
    }
    if (this.busy) return;
    switch (key.full) {
      case "up":
      case "k":
        this.list?.up(1);
        this.renderStatus();
        break;
      case "down":
      case "j":
        this.list?.down(1);
        this.renderStatus();
        break;
      case "r":
        void this.connect("connecting again with the same settings…", {});
        break;
      case "a":
        if (this.failure?.kind === "identity-rejected") {
          void this.connect("connecting anonymously…", { userIdentity: { type: UserTokenType.Anonymous } });
        }
        break;
      // one Enter press arrives as "return" and "enter": react to "enter" only
      case "enter": {
        const ep = this.selectedEndpoint();
        if (ep && ep.policy.supported) {
          void this.connect(`connecting to #${ep.index}: ${securityModeName(ep.securityMode)} · ${ep.policy.name}…`, {
            securityMode: ep.securityMode,
            securityPolicy: ep.policy.uri as SecurityPolicy,
          });
        }
        break;
      }
    }
  }

  private async connect(message: string, options: Parameters<Model["reconnect"]>[0]): Promise<void> {
    this.busy = message;
    this.renderStatus();
    let result;
    try {
      result = await this.model.reconnect(options);
    } catch (err) {
      result = { ok: false as const, failure: { ...this.failure!, rawMessage: (err as Error).message } };
    }
    this.busy = undefined;
    if (result.ok) {
      this.close();
      this.callbacks.onConnected();
      return;
    }
    const before = this.failure?.kind;
    this.failure = result.failure;
    this.attempts++;
    if (before && NETWORK_FAILURES.has(before) && !NETWORK_FAILURES.has(result.failure.kind)) {
      // the server answers now: its endpoints can be read
      await this.readEndpoints();
    } else if (NETWORK_FAILURES.has(result.failure.kind)) {
      this.report = undefined;
      await this.readEndpoints();
    }
    this.render();
  }
}
