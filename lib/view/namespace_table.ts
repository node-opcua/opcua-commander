/**
 * The namespace table (key [n]): each namespace in the colour it has in the
 * tree and the panels, with its version and publication date when the server
 * publishes them. Enter goes to the namespace's metadata object in the tree.
 */
import blessed from "blessed";
import { asPopup } from "../widget/popup_surface.js";
import "../theme/roles.js";
import { NodeId } from "node-opcua-client";
import type { NamespaceInfo } from "../model/server_info.js";
import { colorNamespace, sharesColorWith } from "./namespace_colors.js";

/** "http://opcfoundation.org/UA/Machinery/Jobs/" cut in the middle to fit `width` */
export function truncateMiddle(text: string, width: number): string {
  const chars = [...text];
  if (chars.length <= width) return text;
  if (width <= 1) return "…".slice(0, width);
  const head = Math.ceil((width - 1) / 2);
  const tail = width - 1 - head;
  return chars.slice(0, head).join("") + "…" + (tail > 0 ? chars.slice(-tail).join("") : "");
}

const pad = (text: string, width: number) => text + " ".repeat(Math.max(0, width - [...text].length));

/**
 * The header and the rows of the table, in blessed tags, for an inner width.
 * The version and date columns are left out when the table is narrow.
 */
export function namespaceTableLines(namespaces: NamespaceInfo[], width: number): { header: string; rows: string[] } {
  const indexWidth = Math.max(2, String(Math.max(0, namespaces.length - 1)).length);
  const labelWidth = 3 + 2 + String(Math.max(0, namespaces.length - 1)).length; // "██ ns17"
  const wide = width >= 90;
  const versionText = (n: NamespaceInfo) => n.version ?? (n.index === 1 ? "(server)" : "");
  const versionWidth = wide ? Math.min(12, Math.max(7, ...namespaces.map((n) => versionText(n).length))) : 0;
  const dateWidth = wide ? 10 : 0;
  const fixed = 1 + indexWidth + 2 + labelWidth + 2 + (wide ? 2 + versionWidth + 2 + dateWidth : 0) + 1;
  const uriWidth = Math.max(10, width - fixed);

  const header =
    ` {bold}${pad("ns", indexWidth)}  ${pad("colour", labelWidth)}  ${pad("URI", uriWidth)}` +
    (wide ? `  ${pad("version", versionWidth)}  ${pad("published", dateWidth)}` : "") +
    "{/bold}";
  const rows = namespaces.map((n) => {
    const shared = sharesColorWith(n.index);
    const label = pad(`██ ns${n.index}`, labelWidth);
    const version = versionText(n);
    const date = n.publicationDate ? n.publicationDate.toISOString().slice(0, 10) : "";
    // a namespace past the end of the palette says which one has the same colour
    const marker = shared !== undefined ? ` ≡ns${shared}` : "";
    const uri = truncateMiddle(n.uri, uriWidth - marker.length);
    const uriCell = blessed.escape(uri) + (marker ? `{muted-fg}${marker}{/muted-fg}` : "") + " ".repeat(Math.max(0, uriWidth - [...uri].length - marker.length));
    return (
      ` ${String(n.index).padStart(indexWidth)}  ${colorNamespace(n.index, label)}  ${uriCell}` +
      (wide ? `  ${pad(blessed.escape(truncateMiddle(version, versionWidth)), versionWidth)}  ${date}` : "")
    );
  });
  return { header, rows };
}

export class NamespaceTable {
  private container?: blessed.Widgets.BoxElement;
  private list?: blessed.Widgets.ListElement;
  private previousFocus?: blessed.Widgets.BlessedElement;
  private namespaces: NamespaceInfo[] = [];

  constructor(
    private screen: blessed.Widgets.Screen,
    private readNamespaces: () => Promise<NamespaceInfo[]>,
    private goTo: (nodeId: NodeId) => void
  ) {}

  public get isOpen(): boolean {
    return !!this.container;
  }

  /** the namespace of the selected row */
  public get selected(): NamespaceInfo | undefined {
    return this.namespaces[(this.list as any)?.selected ?? 0];
  }

  public async open(): Promise<void> {
    this.close();
    this.previousFocus = this.screen.focused as blessed.Widgets.BlessedElement;
    this.container = asPopup(blessed.box({
      parent: this.screen,
      top: "center",
      left: "center",
      width: "90%",
      height: "80%",
      border: "line",
      tags: true,
      label: " {bold}{title-fg}Namespaces{/title-fg}{/bold} ",
      style: { border: { fg: "popup" } },
    }));
    // the app's screen does not move children inside their parent's border (autoPadding: false): offset them by hand
    const header = blessed.box({ parent: this.container, top: 1, left: 1, right: 1, height: 1, tags: true });
    const help = blessed.box({
      parent: this.container,
      bottom: 1,
      left: 1,
      right: 1,
      height: 1,
      tags: true,
      content: " {key-fg}↑↓{/key-fg} select   {key-fg}Enter{/key-fg} go to its metadata in the tree   {key-fg}Esc{/key-fg} close",
    });
    this.list = blessed.list({
      parent: this.container,
      top: 2,
      left: 1,
      right: 1,
      bottom: 2,
      tags: true,
      keys: true,
      vi: true,
      mouse: true,
      scrollbar: { ch: " ", track: { bg: "track" }, style: { bg: "thumb" } } as any,
      style: { selected: { bg: "selection", fg: "selectionText", bold: true } } as any,
      items: ["  reading the namespace table…"],
    });
    void help;
    // the table reads the keys while it is open: the menu shortcuts must not act behind it
    this.screen.grabKeys = true;
    this.list.on("keypress", (_ch: string, key: blessed.Widgets.Events.IKeyEventArg) => {
      if (["escape", "q", "n"].includes(key.full)) {
        this.close();
      } else if (key.full === "enter") {
        // one Enter press arrives as "return" and "enter": react to "enter" only
        this.goToSelected();
      }
    });
    this.list.focus();
    this.screen.render();

    try {
      this.namespaces = await this.readNamespaces();
    } catch (err) {
      this.list?.setItems([`  {error-fg}cannot read the namespace table: ${blessed.escape((err as Error).message)}{/error-fg}`] as any);
      this.screen.render();
      return;
    }
    if (!this.container || !this.list) return; // closed while reading
    const width = ((this.list.width as number) || 80) - 1;
    const lines = namespaceTableLines(this.namespaces, width);
    header.setContent(lines.header);
    this.container.setLabel(` {bold}{title-fg}Namespaces (${this.namespaces.length}){/title-fg}{/bold} `);
    this.list.setItems(lines.rows as any);
    this.list.select(0);
    this.screen.render();
  }

  public close(): void {
    if (!this.container) return;
    this.screen.grabKeys = false;
    this.container.destroy();
    this.container = undefined;
    this.list = undefined;
    this.previousFocus?.focus();
    this.screen.render();
  }

  private goToSelected(): void {
    const namespace = this.selected;
    if (!namespace) return;
    if (!namespace.metadataNodeId) {
      console.log(`ns=${namespace.index} ${namespace.uri}: the server has no NamespaceMetadata object for it`);
      return;
    }
    const nodeId = namespace.metadataNodeId;
    this.close();
    this.goTo(nodeId);
  }
}
