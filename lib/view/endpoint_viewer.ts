/**
 * The endpoint viewer: a full-screen panel (key [e]) that shows every endpoint
 * of the server, with RSA / ECC / PQC badges, security levels, user tokens and the
 * server certificate of each one, next to the security of the current connection.
 * Enter switches the connection to the selected endpoint, in place.
 */
import blessed from "blessed";
import { asPopup } from "../widget/popup_surface.js";
import "../theme/roles.js";
import { wrapTagged } from "./tagged_text.js";
import { SecurityPolicy } from "node-opcua-client";
import type { Model } from "../model/model.js";
import type { ConnectionFailure } from "../model/connection_diagnosis.js";
import type { EndpointReport, EndpointSummary } from "../model/endpoints.js";
import {
  clientCertificateLines,
  connectCommands,
  endpointDetailLines,
  endpointRow,
  maxSecurityLevel,
  reportHeaderLines,
  tagPainter as p,
} from "./endpoint_format.js";
import { securityBadgeTags, securityModeName } from "../security/security.js";

export interface EndpointViewerCallbacks {
  /** the connection now uses the endpoint picked in the viewer */
  onSwitched(): void;
  /** switching failed: the old session is gone, so the recovery screen takes over */
  onSwitchFailed(failure: ConnectionFailure): void;
}

const FOOTER =
  " {key-fg}↑/↓{/key-fg} select  {key-fg}Enter{/key-fg} switch to endpoint  {key-fg}l{/key-fg} log command  " +
  "{key-fg}Tab{/key-fg} list/details  {key-fg}c{/key-fg} client certs  {key-fg}R{/key-fg} refresh  {key-fg}Esc/q{/key-fg} close";

const scrollbar = {
  ch: " ",
  track: { bg: "track" },
  style: { bg: "thumb" },
};

export class EndpointViewer {
  private container?: blessed.Widgets.BoxElement;
  private list?: blessed.Widgets.ListElement;
  private details?: blessed.Widgets.BoxElement;
  private header?: blessed.Widgets.BoxElement;
  private report?: EndpointReport;
  private currentIndex = -1;
  private previousFocus?: blessed.Widgets.BlessedElement;
  private showClient = false;
  private footer?: blessed.Widgets.TextElement;
  /** the endpoint waiting for a y/n confirmation before switching */
  private pendingSwitch?: EndpointSummary;
  private switching = false;

  constructor(
    private screen: blessed.Widgets.Screen,
    private model: Model,
    private callbacks?: EndpointViewerCallbacks
  ) {}

  public get isOpen(): boolean {
    return !!this.container;
  }

  public async open(): Promise<void> {
    if (this.container) {
      return;
    }
    this.previousFocus = this.screen.focused as blessed.Widgets.BlessedElement;
    const info = this.model.getConnectionInfo();

    this.container = asPopup(blessed.box({
      parent: this.screen,
      top: "center",
      left: "center",
      width: "94%",
      height: "90%",
      border: "line",
      tags: true,
      label: ` {bold}{title-fg}Endpoints{/title-fg}{/bold} {muted-fg}${p.text(info.endpointUrl)}{/muted-fg} `,
      style: { border: { fg: "popup" } },
    }));

    // blessed does not offset the children of a bordered box: keep them inside the frame by hand
    this.header = blessed.box({
      parent: this.container,
      top: 1,
      left: 2,
      width: "100%-5",
      height: 4,
      tags: true,
      content: ` {muted-fg}Fetching endpoints ...{/muted-fg}`,
    });

    this.list = blessed.list({
      parent: this.container,
      top: 5,
      left: 1,
      width: "48%",
      height: "100%-8",
      tags: true,
      keys: true,
      vi: true,
      mouse: true,
      border: "line",
      label: " {bold}Endpoints{/bold} ",
      scrollbar,
      style: {
        border: { fg: "border" },
        selected: { bg: "selection", fg: "selectionText", bold: true },
        item: { hover: { bg: "selection" } },
        focus: { border: { fg: "focus" } },
      } as any,
      items: [],
    });

    this.details = blessed.box({
      parent: this.container,
      top: 5,
      left: "48%+1",
      width: "52%-2",
      height: "100%-8",
      tags: true,
      keys: true,
      vi: true,
      mouse: true,
      scrollable: true,
      alwaysScroll: true,
      border: "line",
      label: " {bold}Details{/bold} ",
      scrollbar,
      style: { border: { fg: "border" }, focus: { border: { fg: "focus" } } } as any,
    });

    this.footer = blessed.text({
      parent: this.container,
      bottom: 1,
      left: 2,
      width: "100%-5",
      height: 1,
      tags: true,
      content: FOOTER,
    });

    this.list.on("select item", (_item: any, index: number) => {
      this.cancelSwitch();
      this.showDetails(index);
    });
    this.list.key(["enter"], () => this.requestSwitch());
    this.list.key(["l"], () => this.logConnectCommand());
    const toggleFocus = () => {
      if (this.screen.focused === this.list) {
        this.details!.focus();
      } else {
        this.list!.focus();
      }
      this.screen.render();
    };
    for (const el of [this.list, this.details, this.container]) {
      el.key(["escape", "q", "e", "n"], (_ch: string, key: blessed.Widgets.Events.IKeyEventArg) => {
        if (this.switching) return;
        if (this.pendingSwitch) {
          this.cancelSwitch();
          this.screen.render();
        } else if (key.full !== "n") {
          this.close();
        }
      });
      el.key(["y"], () => {
        if (this.pendingSwitch && !this.switching) void this.switchTo(this.pendingSwitch);
      });
      el.key(["tab", "S-tab"], toggleFocus);
      el.key(["c"], () => {
        this.showClient = !this.showClient;
        this.showDetails((this.list as any).selected ?? 0);
      });
      el.key(["R"], () => this.refresh());
    }

    this.list.focus();
    this.screen.render();
    await this.refresh();
  }

  private async refresh(): Promise<void> {
    if (!this.container) {
      return;
    }
    this.header!.setContent(` {muted-fg}Fetching endpoints ...{/muted-fg}`);
    this.screen.render();
    try {
      this.report = await this.model.getEndpointReport();
    } catch (err) {
      this.header?.setContent(` {error-fg}Cannot get the endpoints: ${p.text((err as Error).message)}{/error-fg}`);
      this.screen.render();
      return;
    }
    if (!this.container) {
      return; // closed while fetching
    }
    const info = this.model.getConnectionInfo();
    const report = this.report;
    this.currentIndex = report.endpoints.findIndex((e) => e.securityMode === info.securityMode && e.policy.uri === info.securityPolicy);

    const headerLines = [
      `${p.dim("Connected ")} ${securityBadgeTags(info.securityMode, info.securityPolicy)}`,
      ...reportHeaderLines(report, p),
    ];
    this.header!.setContent(headerLines.map((l) => " " + l).join("\n"));
    // the header grows with what the server offers (a PQC line, a "ranks higher" note):
    // move the list and the details below it
    const top = 1 + headerLines.length;
    this.header!.height = headerLines.length;
    for (const pane of [this.list!, this.details!]) {
      pane.top = top;
      pane.height = `100%-${top + 3}` as any;
    }

    this.list!.setItems(report.endpoints.map((ep) => endpointRow(ep, p, report.endpoints.indexOf(ep) === this.currentIndex, maxSecurityLevel(report), 23, 6)) as any);
    const start = this.currentIndex >= 0 ? this.currentIndex : 0;
    this.list!.select(start);
    this.showDetails(start);
  }

  private showDetails(index: number): void {
    if (!this.report || !this.details) {
      return;
    }
    const ep: EndpointSummary | undefined = this.report.endpoints[index];
    const lines: string[] = [];
    if (ep) {
      lines.push(...endpointDetailLines(ep, p, index === this.currentIndex, this.report));
    }
    if (this.showClient) {
      lines.push("");
      lines.push(p.bold("This client's certificates") + p.dim(" (the server must trust the one of the policy family)"));
      lines.push(...clientCertificateLines(this.model.clientCertificates, p));
    } else {
      lines.push("");
      lines.push(p.dim("press [c] to show this client's RSA and ECC certificates"));
    }
    // the box would wrap a long line at a place of its choosing (mid-word, under the label):
    // wrap it here, the rest of the value under the value column
    const width = Math.max(20, ((this.details.width as number) || 80) - 5);
    const fitted = lines.flatMap((line) => {
      const plain = line.replace(/\{[^}]*\}/g, "");
      const valueColumn = /^(\s*\S.*?\s{2,})\S/.exec(plain)?.[1].length ?? 2;
      return wrapTagged(line, width, " ".repeat(Math.min(valueColumn, Math.floor(width / 2))));
    });
    this.details.setContent(fitted.map((l) => " " + l).join("\n"));
    this.details.setScroll(0);
    this.screen.render();
  }

  private logConnectCommand(): void {
    const ep = this.selectedEndpoint();
    if (!ep) return;
    const [command] = connectCommands(this.report!, ep);
    if (command) {
      console.log("connect to endpoint #" + ep.index + " with: " + command);
    } else {
      console.log("endpoint #" + ep.index + " (" + ep.policy.name + ") cannot be reached by opcua-commander");
    }
  }

  private selectedEndpoint(): EndpointSummary | undefined {
    return this.report?.endpoints[(this.list as any)?.selected ?? 0];
  }

  private setFooter(content: string): void {
    this.footer?.setContent(content);
    this.screen.render();
  }

  private cancelSwitch(): void {
    if (this.pendingSwitch && !this.switching) {
      this.pendingSwitch = undefined;
      this.footer?.setContent(FOOTER);
    }
  }

  /** Enter: ask before dropping the current session */
  private requestSwitch(): void {
    if (this.switching) return;
    const ep = this.selectedEndpoint();
    if (!ep) return;
    if (this.report!.endpoints.indexOf(ep) === this.currentIndex) {
      this.setFooter(` {ok-fg}▶ already connected to #${ep.index}{/ok-fg}   ${FOOTER.trim()}`);
      return;
    }
    if (!ep.policy.supported) {
      const reason =
        ep.policy.family === "pqc"
          ? `${p.text(ep.policy.name)} is post-quantum: node-opcua has no post-quantum SecureChannel yet`
          : `opcua-commander does not support ${p.text(ep.policy.name)}`;
      this.setFooter(` {error-fg}✖ ${reason}{/error-fg}`);
      return;
    }
    this.pendingSwitch = ep;
    const monitored = this.model.monitoredItemCount;
    const keep = monitored ? `, ${monitored} monitored item${monitored > 1 ? "s" : ""} will be created again` : "";
    this.setFooter(
      ` {bold}Switch to #${ep.index} ${securityModeName(ep.securityMode)} · ${p.text(ep.policy.name)}?{/bold}` +
        ` {muted-fg}the current session is closed${keep}{/muted-fg}  {key-fg}y{/key-fg} switch  {key-fg}n/Esc{/key-fg} cancel`
    );
  }

  private async switchTo(ep: EndpointSummary): Promise<void> {
    this.switching = true;
    this.setFooter(` {warn-fg}switching to #${ep.index}: ${securityModeName(ep.securityMode)} · ${p.text(ep.policy.name)}…{/warn-fg}`);
    let result: Awaited<ReturnType<Model["reconnect"]>>;
    try {
      result = await this.model.reconnect({ securityMode: ep.securityMode, securityPolicy: ep.policy.uri as SecurityPolicy });
    } catch (err) {
      this.switching = false;
      this.pendingSwitch = undefined;
      this.setFooter(` {error-fg}✖ cannot switch: ${p.text((err as Error).message)}{/error-fg}`);
      return;
    }
    this.switching = false;
    this.pendingSwitch = undefined;
    this.close();
    if (result.ok) {
      const restored = result.restoredMonitoredItems ?? 0;
      console.log(
        `switched to endpoint #${ep.index}: ${securityModeName(ep.securityMode)} · ${ep.policy.name}` +
          (restored ? ` (${restored} monitored item${restored > 1 ? "s" : ""} created again)` : "")
      );
      this.callbacks?.onSwitched();
    } else {
      this.callbacks?.onSwitchFailed(result.failure);
    }
  }

  public close(): void {
    if (!this.container || this.switching) {
      return;
    }
    this.container.destroy();
    this.container = undefined;
    this.footer = undefined;
    this.pendingSwitch = undefined;
    this.list = undefined;
    this.details = undefined;
    this.header = undefined;
    if (this.previousFocus) {
      this.previousFocus.focus();
    }
    this.screen.render();
  }
}
