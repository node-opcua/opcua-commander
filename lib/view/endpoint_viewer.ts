/**
 * The endpoint viewer: a full-screen panel (key [e]) that shows every endpoint
 * of the server, with RSA / ECC badges, security levels, user tokens and the
 * server certificate of each one, next to the security of the current connection.
 */
import blessed from "blessed";
import type { Model } from "../model/model.js";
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
import { securityBadgeTags } from "../security/security.js";

const scrollbar = {
  ch: " ",
  track: { bg: "magenta" },
  style: { inverse: true },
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

  constructor(private screen: blessed.Widgets.Screen, private model: Model) {}

  public get isOpen(): boolean {
    return !!this.container;
  }

  public async open(): Promise<void> {
    if (this.container) {
      return;
    }
    this.previousFocus = this.screen.focused as blessed.Widgets.BlessedElement;
    const info = this.model.getConnectionInfo();

    this.container = blessed.box({
      parent: this.screen,
      top: "center",
      left: "center",
      width: "94%",
      height: "90%",
      border: "line",
      tags: true,
      label: ` {bold}{light-magenta-fg}Endpoints{/light-magenta-fg}{/bold} {gray-fg}${p.text(info.endpointUrl)}{/gray-fg} `,
      style: { border: { fg: "magenta" }, bg: "black" },
    });

    // blessed does not offset the children of a bordered box: keep them inside the frame by hand
    this.header = blessed.box({
      parent: this.container,
      top: 1,
      left: 2,
      width: "100%-5",
      height: 4,
      tags: true,
      content: ` {gray-fg}Fetching endpoints ...{/gray-fg}`,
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
        border: { fg: "magenta" },
        selected: { bg: "blue", bold: true },
        item: { hover: { bg: "blue" } },
        focus: { border: { fg: "yellow" } },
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
      style: { border: { fg: "magenta" }, focus: { border: { fg: "yellow" } } } as any,
    });

    blessed.text({
      parent: this.container,
      bottom: 0,
      left: 2,
      width: "100%-5",
      height: 1,
      tags: true,
      content:
        " {yellow-fg}↑/↓{/yellow-fg} select  {yellow-fg}Tab{/yellow-fg} list/details  {yellow-fg}Enter{/yellow-fg} log --mode / connect command  " +
        "{yellow-fg}c{/yellow-fg} client certificates  {yellow-fg}R{/yellow-fg} refresh  {yellow-fg}Esc/q{/yellow-fg} close",
    });

    this.list.on("select item", (_item: any, index: number) => this.showDetails(index));
    this.list.key(["enter"], () => this.logConnectCommand());
    const toggleFocus = () => {
      if (this.screen.focused === this.list) {
        this.details!.focus();
      } else {
        this.list!.focus();
      }
      this.screen.render();
    };
    for (const el of [this.list, this.details, this.container]) {
      el.key(["escape", "q", "e"], () => this.close());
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
    this.header!.setContent(` {gray-fg}Fetching endpoints ...{/gray-fg}`);
    this.screen.render();
    try {
      this.report = await this.model.getEndpointReport();
    } catch (err) {
      this.header?.setContent(` {red-fg}Cannot get the endpoints: ${p.text((err as Error).message)}{/red-fg}`);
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
    this.details.setContent(lines.map((l) => " " + l).join("\n"));
    this.details.setScroll(0);
    this.screen.render();
  }

  private logConnectCommand(): void {
    const index = (this.list as any)?.selected ?? 0;
    const ep = this.report?.endpoints[index];
    if (ep) {
      const [command] = connectCommands(this.report!, ep);
      console.log("connect to endpoint #" + ep.index + " with: " + command);
    }
  }

  public close(): void {
    if (!this.container) {
      return;
    }
    this.container.destroy();
    this.container = undefined;
    this.list = undefined;
    this.details = undefined;
    this.header = undefined;
    if (this.previousFocus) {
      this.previousFocus.focus();
    }
    this.screen.render();
  }
}
