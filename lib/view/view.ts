import blessed from "blessed";
import { format, callbackify } from "util";
import chalk from "chalk";

import { TreeItem } from "../widget/tree_item.js";
import { ClientAlarm, ClientAlarmList, NodeClass, NodeId, resolveNodeId, sameNodeId, VariantArrayType } from "node-opcua-client";
import type { AlarmAction } from "../model/model.js";

import { Tree } from "../widget/widget_tree.js";
import { Model, NodeChild } from "../model/model.js";
import { ALARM_HEADERS, alarmState, availableAlarmActions, updateAlarmBox } from "./alarm_box.js";
import { TextPrompt } from "./text_prompt.js";
import { groupReferences, landingLine, ReferenceGroup, ReferenceLines, referenceLines } from "./reference_groups.js";
import { NamespaceTable } from "./namespace_table.js";
import { ServerPanel } from "./server_panel.js";
import { openSwitchUser, SwitchUserMemory } from "./switch_user.js";
import { w } from "../utils/utils.js";
import { EndpointViewer } from "./endpoint_viewer.js";
import { MethodCallDialog } from "./method_call_dialog.js";
import { ConnectionRecovery } from "./connection_recovery.js";
import { ValueInspector } from "./value_inspector.js";
import { ChoicePrompt } from "./choice_prompt.js";
import { offerMonitorChildren } from "./monitor_children.js";
import { fitColumns, keepLabelAboveJunctions, updateListTableRows } from "../widget/listtable_update.js";
import { connectionStatusTags, statusIsTicking } from "./connection_status.js";

const ALARM_LABEL = " {bold}{title-fg}Alarms - Conditions{/title-fg}{/bold} {muted-fg}[Enter] acknowledge / confirm / comment{/muted-fg} ";

/** the selected row of the Monitored Items list, with and without the keyboard */
const SELECTED_FOCUSED = { bg: "selection", fg: "selectionText", bold: true };
const SELECTED_UNFOCUSED = { bg: "selectionDim", fg: "text", bold: false };

/** the Monitored Items list is redrawn at most this often (ms), however many values change */
const MONITORED_REFRESH_MS = 250;
import type { ConnectionFailure } from "../model/connection_diagnosis.js";
import { securityBadgeTags } from "../security/security.js";
import "../blessed-terminfo-fix.js";
import { applyTheme, ColorDepth } from "../theme/painter.js";
import { DARK_THEME, Theme } from "../theme/themes.js";
import { ThemePicker } from "./theme_picker.js";

const w2 = "40%";

const scrollbar = {
  ch: " ",
  track: {
    bg: "track",
  },
  style: {
    bg: "thumb",
  },
};

/** a style of its own for each panel: blessed changes the border of the one that gets the keyboard */
const panelStyle = () => ({
  border: {
    fg: "border",
  },
  focus: {
    border: {
      fg: "focus",
    },
    bold: false,
  },
  item: {
    hover: {
      bg: "selection",
    },
  },
  selected: {
    bg: "selection",
    fg: "selectionText",
    bold: true,
  },
});


export function makeItems(arr: any[], width: number): string[] {
  return arr.map((a) => {
    return w(a[0], 25, ".") + ": " + w(a[1], width, " ");
  });
}

let refreshTimer: NodeJS.Timeout | null = null;

export interface ViewOptions {
  theme?: Theme;
  /** how many colours the terminal has */
  colorDepth?: ColorDepth;
  /** the theme picker's current choice: a theme's name, or "auto" */
  themeName?: string;
  /** is the terminal's background dark? what "auto" follows */
  terminalIsDark?: boolean;
  /** keep the theme chosen in the picker for the next start */
  saveTheme?: (name: string) => void;
}

export class View {
  private monitoredItemsList: any;

  public screen!: blessed.Widgets.Screen;
  public area1!: blessed.Widgets.BoxElement;
  public area2!: blessed.Widgets.BoxElement;
  public menuBar!: blessed.Widgets.ListbarElement;
  public alarmBox?: blessed.Widgets.ListTableElement;
  public attributeList!: blessed.Widgets.ListElement;
  public attributeListNodeId?: NodeId;
  public logWindow!: blessed.Widgets.ListElement;
  public tree!: Tree;
  public writeForm!: blessed.Widgets.BoxElement;
  public valuesToWriteElement!: blessed.Widgets.TextboxElement;
  public filterForm!: blessed.Widgets.BoxElement;
  public filterInputElement!: blessed.Widgets.TextboxElement;
  public referenceList!: blessed.Widgets.ListElement;
  public referenceListHelp!: blessed.Widgets.TextElement;
  public referenceListHeader!: blessed.Widgets.TextElement;
  public treeHelp!: blessed.Widgets.TextElement;
  public monitoredItemsHelp!: blessed.Widgets.TextElement;
  public logWindowHelp!: blessed.Widgets.TextElement;

  private _history: NodeId[][] = [];
  private _historyIndex = -1;
  private _isPushingToHistory = false;
  private _referenceFilter: "both" | "forward" | "backward" = "both";
  private _referenceGroups: ReferenceGroup[] = [];
  private _referenceLines: ReferenceLines = { header: "", lines: [], nodeIds: [] };
  private _referenceFilling = 0;

  public model: Model;
  private endpointViewer!: EndpointViewer;
  private methodDialog!: MethodCallDialog;
  private valueInspector!: ValueInspector;
  private choicePrompt!: ChoicePrompt;
  private textPrompt!: TextPrompt;
  private themePicker!: ThemePicker;
  private namespaceTable!: NamespaceTable;
  private serverPanel!: ServerPanel;
  /** the last user name and certificate files typed in the switch-user dialog */
  private switchUserMemory: SwitchUserMemory = {};
  /** the alarms in the order of the rows of the Alarms panel */
  private _alarmRows: ClientAlarm[] = [];
  private _monitoredRefreshTimer?: NodeJS.Timeout;
  private _statusTicker?: NodeJS.Timeout;
  private connectionRecovery!: ConnectionRecovery;
  public securityBadge!: blessed.Widgets.TextElement;

  /** `screen`: the terminal to draw on; by default the one the app runs in (another one for tests and screenshots) */
  constructor(model: Model, screen?: blessed.Widgets.Screen, options: ViewOptions = {}) {
    this.model = model;

    // Create a screen object.
    this.screen =
      screen ??
      blessed.screen({
        smartCSR: true,
        autoPadding: false,
        fullUnicode: true,
        title: "OPCUA CLI-Client",
      });
    applyTheme(this.screen, options.theme ?? DARK_THEME, options.colorDepth ?? 24);
    // create the main area
    this.area1 = blessed.box({
      top: 0,
      left: 0,
      width: "100%",
      height: "90%-10",
    });
    this.area2 = blessed.box({
      top: "90%-9",
      left: 0,
      width: "100%",
      height: "shrink",
    });

    this.screen.append(this.area1);

    this.screen.append(this.area2);

    this.attributeList = this.install_attributeList();
    this.referenceList = this.install_referenceList();
    this.install_monitoredItemsWindow();
    this.install_writeFormWindow();
    this.tree = this.install_address_space_explorer();
    this.install_filterFormWindow();
    this.logWindow = this.install_logWindow();
    this.menuBar = this.install_mainMenu();
    this.endpointViewer = new EndpointViewer(this.screen, this.model, {
      onSwitched: () => this._onReconnected(),
      onSwitchFailed: (failure) => this.showConnectionRecovery(failure),
    });
    this.methodDialog = new MethodCallDialog(this.screen, this.model);
    this.valueInspector = new ValueInspector(this.screen, this.model);
    this.choicePrompt = new ChoicePrompt(this.screen);
    this.textPrompt = new TextPrompt(this.screen);
    this.themePicker = new ThemePicker(this.screen, {
      current: options.themeName ?? options.theme?.name ?? DARK_THEME.name,
      terminalIsDark: options.terminalIsDark ?? true,
      onChosen: (name) => options.saveTheme?.(name),
    });
    this.namespaceTable = new NamespaceTable(this.screen, () => this.model.readNamespaces(), (nodeId) => void this._jumpToNode(nodeId));
    // a popup by default; docked ([d]) over the Attributes / References area
    this.serverPanel = new ServerPanel(
      this.screen,
      this.area1,
      { top: 0, left: w2 + "+1", width: "60%-1", height: "50%" },
      this.model,
      (nodeId) => void this._jumpToNode(nodeId)
    );
    this.connectionRecovery = new ConnectionRecovery(this.screen, this.model, {
      onConnected: () => this._onReconnected(),
      onQuit: () => this._onExit(),
    });
    this.install_securityBadge();
    
    // Global focus cycling: Tree → Attributes or References (or the docked server view) → Monitored Items → Log
    const focusCycle = (): blessed.Widgets.BlessedElement[] => [
      this.tree,
      this.serverPanel.dockedElement ?? (this.attributeList.visible ? this.attributeList : this.referenceList),
      this.monitoredItemsList,
      this.logWindow,
    ];
    const cycleFocus = (step: 1 | -1) => {
      if (this.endpointViewer.isOpen) {
        return;
      }
      const cycle = focusCycle();
      const index = cycle.indexOf(this.screen.focused as blessed.Widgets.BlessedElement);
      // from anything else (the referenceList while attributes show, a closed panel…): start at the tree
      const next = index < 0 ? 0 : (index + step + cycle.length) % cycle.length;
      cycle[next].focus();
      this.screen.render();
    };
    this.screen.key(["tab"], () => cycleFocus(1));
    this.screen.key(["S-tab"], () => cycleFocus(-1));

    // Global Help Command
    this.screen.key(["f1", "?"], () => {
      if (this.screen.focused === this.filterInputElement || this.endpointViewer.isOpen) {
        return;
      }
      this._showHelpDialog();
    });

    // Render the screen.
    this.screen.render();
  }

  install_writeFormWindow() {
    this.writeForm = blessed.box({
      parent: this.area1,
      tags: true,
      top: "50%",
      left: w2 + "+1",
      width: "60%-1",
      height: "50%",
      keys: true,
      mouse: true,
      label: " {bold}{title-fg}Write item{/title-fg}{/bold} ",
      border: "line",
      scrollbar: scrollbar,
      noCellBorders: true,
      style: panelStyle(),
      align: "left",
      hidden: true,
    });

    {
      const form = blessed.form({
        parent: this.writeForm,
        width: "100%-2",
        height: "100%-2",
        top: 1,
        left: 1,
        keys: true,
      });

      blessed.text({
        parent: form,
        top: 0,
        left: 0,
        content: "VALUES (Comma separated for array):",
      });

      this.valuesToWriteElement = blessed.textbox({
        parent: form,
        name: "valuesToWrite",
        top: 1,
        left: 0,
        height: "100%-2",
        inputOnFocus: true,
        mouse: false,
        vi: false,
        keys: false,
        content: "",
        border: {
          type: "line",
        },
      });

      const padding = {
        top: 0,
        right: 2,
        bottom: 0,
        left: 2,
      };
      const buttonTop = "100%-1";
      var submit = blessed.button({
        parent: form,
        name: "submit",
        content: "Submit",
        top: buttonTop,
        left: 0,
        shrink: true,
        mouse: true,
        padding,
        style: {
          bold: true,
          fg: "selectionText",
          bg: "ok",
          focus: {
            inverse: true,
          },
        },
      });
      submit.on("press", function () {
        form.submit();
      });

      var closeForm = blessed.button({
        parent: form,
        name: "close",
        content: "close",
        top: buttonTop,
        right: 0,
        shrink: true,
        mouse: true,
        padding,
        style: {
          bold: true,
          fg: "selectionText",
          bg: "error",
          focus: {
            inverse: true,
          },
        },
      });
      closeForm.on("press", () => {
        this.writeForm.hide();
        this.screen.render();
      });

      const writeResultMsg = blessed.text({
        parent: form,
        top: submit.top,
        left: "center",
        content: "",
      });

      form.on("submit", async (data: any) => {
        const treeItem = this.tree.getSelectedItem();
        if (treeItem.node) {
          // check if it is an array
          const dataValues = await this.model.readNode(treeItem.node);
          let valuesToWrite = data.valuesToWrite;

          if (dataValues && dataValues.value) {
            if (dataValues.value.arrayType == VariantArrayType.Array) {
              // since it is an array I will split by comma
              valuesToWrite = valuesToWrite.split(",");
            }
          }

          // send data to opc
          const res = await this.model.writeNode(treeItem.node, valuesToWrite);
          if (res.valueOf() == 0) {
            writeResultMsg.setContent("Write successful");
          } else {
            writeResultMsg.setContent("Write error");
          }
          this.screen.render();
        }
      });
    }

    this.area1.append(this.writeForm);
  }

  private matchNode(node: any, query: string): boolean {
    if (!node) return false;
    const q = query.toLowerCase();
    const displayName = (node.displayName || "").toLowerCase();
    const name = (node.name || "").toLowerCase();
    const nodeIdStr = (node.nodeId ? node.nodeId.toString() : "").toLowerCase();
    const typeDef = (node.typeDefinitionName || "").toLowerCase();

    return displayName.includes(q) || name.includes(q) || nodeIdStr.includes(q) || typeDef.includes(q);
  }

  private findMatch(tree: Tree, query: string, startIndex: number, direction: "down" | "up" = "down"): number {
    const items = (tree as any).items || [];
    if (items.length === 0 || !query) return -1;

    const total = items.length;
    let step = direction === "down" ? 1 : -1;

    for (let i = 0; i < total; i++) {
      const idx = (startIndex + i * step + total) % total;
      const item = items[idx];
      if (item && item.node && this.matchNode(item.node, query)) {
        return idx;
      }
    }
    return -1;
  }

  private updateTreeHelp(searchActive: boolean = false): void {
    if (this.treeHelp) {
      if (searchActive) {
        this.treeHelp.setContent(" [f] or [/]  {key-fg}Cycle:{/key-fg} [F3]/[S-F3]  {key-fg}Clear:{/key-fg} [Ctrl-U]  {key-fg}Node ID:{/key-fg} ns=/nsu=");
      } else {
        this.treeHelp.setContent(" [↑/↓] Nav  [→/+] Exp  [←/-] Coll  [f] Find  [m] Mon");
      }
    }
  }

  private _showHelpDialog(): void {
    const previousFocus = this.screen.focused;

    const helpBox = blessed.box({
      parent: this.screen,
      top: "center",
      left: "center",
      width: 70,
      height: 22,
      border: "line",
      label: " {bold}{title-fg}OPC UA Commander Help{/title-fg}{/bold} ",
      tags: true,
      style: {
        border: {
          fg: "popup",
        },
      },
      keys: true,
      vi: true,
      scrollable: true,
      scrollbar: scrollbar,
    });

    const helpText = `
 {bold}{title-fg}Global Shortcuts{/title-fg}{/bold}
   {bold}Tab{/bold}       : Cycle Focus Forward
   {bold}Shift-Tab{/bold} : Cycle Focus Backward
   {bold}w{/bold}         : Write Value
   {bold}k{/bold}         : Call Method
   {bold}s{/bold}         : Server view: ServerStatus, sessions, subscriptions, limits
                 (Enter opens ▸, Backspace back, g go to, d dock / popup)
   {bold}n{/bold}         : Namespace table (colour of each namespace)
   {bold}a{/bold}         : Toggle Alarms (Enter on an alarm: acknowledge / confirm / comment)
   {bold}r{/bold}         : Toggle Reference / Attribute view
   {bold}[{/bold}         : History Back
   {bold}]{/bold}         : History Forward
   {bold}h{/bold}         : Toggle Subtype Mode
   {bold}e{/bold}         : Endpoint Viewer (RSA / ECC / PQC security)
   {bold}t{/bold}         : Theme: dark, light, btop themes (previewed as you move)
   {bold}i{/bold}         : Switch User (anonymous / user name / X509) on the open session
   {bold}q / x{/bold}     : Exit Application

 {bold}{title-fg}Tree Explorer{/title-fg}{/bold}
   {bold}↑ / ↓{/bold}     : Navigate Nodes
   {bold}→ / +{/bold}     : Expand Node
   {bold}← / -{/bold}     : Collapse Node
   {bold}f / /{/bold}     : Find / Filter Nodes
   {bold}m{/bold}         : Monitor Node (on an object: its variables)

   {bold}{title-fg}Search Bar (when active){/title-fg}{/bold}
     {bold}F3{/bold}        : Next Search Match
     {bold}Shift-F3{/bold}  : Previous Search Match
     {bold}Ctrl-U{/bold}    : Clear Search Input
     {bold}Enter{/bold}     : Locate Node ID (ns=/nsu=) or Close Search
     {bold}Escape{/bold}    : Cancel Search

 {bold}{title-fg}Monitored Items{/title-fg}{/bold}
   {bold}Enter{/bold}     : Inspect Value (hex / text / base64 for ByteString)
   {bold}u{/bold}         : Unmonitor Selected Item

 {bold}{title-fg}Endpoint Viewer{/title-fg}{/bold}
   {bold}Enter{/bold}     : Switch to the Selected Endpoint (y to confirm)
   {bold}l{/bold}         : Log the Command Line of the Endpoint
   {bold}c{/bold}         : Show Client Certificates

 {bold}{title-fg}Info Log Window{/title-fg}{/bold}
   {bold}c{/bold}         : Clear Log

 {bold}{title-fg}References Window{/title-fg}{/bold}
   {bold}f{/bold}         : Show Forward References
   {bold}b{/bold}         : Show Backward References
   {bold}a{/bold}         : Show All References

 {key-fg}Press [Escape], [Enter], or [Space] to close this help window.{/key-fg}
`;

    const contentBox = blessed.box({
      parent: helpBox,
      top: 0,
      left: 1,
      width: "100%-4",
      height: "100%-2",
      content: helpText,
      tags: true,
      scrollable: true,
      keys: true,
      vi: true,
    });

    const closeHelp = () => {
      helpBox.destroy();
      if (previousFocus) {
        previousFocus.focus();
      }
      this.screen.render();
    };

    helpBox.key(["escape", "enter", "space"], closeHelp);
    contentBox.key(["escape", "enter", "space"], closeHelp);

    this.screen.append(helpBox);
    helpBox.focus();
    this.screen.render();
  }

  private activateSearch(): void {
    this.filterForm.show();
    this.area1.append(this.filterForm);
    this.updateTreeHelp(true);
    this.filterInputElement.focus();
    this.screen.render();
  }

  private performSearch(query: string, startIndex: number, direction: "down" | "up"): void {
    const matchIndex = this.findMatch(this.tree, query, startIndex, direction);
    if (matchIndex >= 0) {
      this.filterInputElement.style.fg = "selectionText";
      this.tree.select(matchIndex);
      this.tree.scrollTo(matchIndex);
    } else {
      this.filterInputElement.style.fg = "error";
    }
    this.screen.render();
  }

  install_filterFormWindow() {
    this.filterForm = blessed.box({
      parent: this.area1,
      top: 1,
      left: 1,
      width: "40%-2",
      height: 1,
      style: {
        bg: "selection",
      },
      hidden: true,
    });

    const searchLabel = blessed.text({
      parent: this.filterForm,
      top: 0,
      left: 1,
      width: 8,
      height: 1,
      content: "Search:",
      style: {
        bg: "selection",
        fg: "key",
        bold: true,
      },
    });

    this.filterInputElement = blessed.textbox({
      parent: this.filterForm,
      name: "filterPattern",
      top: 0,
      left: 9,
      width: "100%-10",
      height: 1,
      inputOnFocus: true,
      style: {
        bg: "selection",
        fg: "selectionText",
      },
    });

    this.filterInputElement.on("keypress", (ch: any, key: any) => {
      process.nextTick(() => {
        const query = this.filterInputElement.getValue().trim();
        const isNodeIdPattern = /^(ns|nsi|nsu|s|i)=/i.test(query);
        if (query) {
          if (isNodeIdPattern) {
            this.filterInputElement.style.fg = "warn";
            this.screen.render();
          } else {
            this.filterInputElement.style.fg = "selectionText";
            this.performSearch(query, this.tree.getSelectedIndex(), "down");
          }
        } else {
          this.filterInputElement.style.fg = "selectionText";
          this.screen.render();
        }
      });
    });

    this.filterInputElement.key(["escape"], () => {
      this.tree.focus();
    });

    this.filterInputElement.key(["C-u"], () => {
      this.filterInputElement.setValue("");
      this.filterInputElement.style.fg = "selectionText";
      this.screen.render();
    });

    this.filterInputElement.key(["enter"], async () => {
      const query = this.filterInputElement.getValue().trim();
      const isNodeIdPattern = /^(ns|nsi|nsu|s|i)=/i.test(query);

      if (isNodeIdPattern) {
        this.filterInputElement.style.fg = "warn";
        this.screen.render();

        try {
          const resolvedNodeId = await this.model.parseNodeId(query);
          
          const exists = await this.model.nodeExists(resolvedNodeId);
          if (!exists) {
            throw new Error(`Node ID '${resolvedNodeId.toString()}' does not exist on the server.`);
          }

          const path = await this.model.findPathToRoot(resolvedNodeId);
          const rootFolderId = resolveNodeId("RootFolder");
          const reachedRoot = path.length > 0 && sameNodeId(path[0], rootFolderId);

          if (!reachedRoot) {
            this.filterInputElement.style.fg = "orange";
            this.screen.render();
            console.log(
              chalk.yellow(
                `[GoTo] Warning: Could not find path to root for node '${resolvedNodeId.toString()}'. The server may not support inverse hierarchical browse.`
              )
            );
            return; // keep focus on search box in orange state so they see the warning
          }

          await this.tree.expandPath(path);
          this.filterInputElement.style.fg = "selectionText";
        } catch (err: any) {
          this.filterInputElement.style.fg = "error";
          this.screen.render();
          console.log(chalk.red(`[GoTo] Error: ${err.message || err}`));
          return; // keep focus on search box in red state so they see the error
        }
      }

      this.tree.focus();
    });

    this.filterInputElement.on("blur", () => {
      this.filterForm.hide();
      this.filterInputElement.style.fg = "selectionText";
      this.updateTreeHelp(false);
      this.screen.render();
    });

    // Bind F3 globally on the screen to find next match
    this.screen.key(["f3"], () => {
      if (this.screen.focused !== this.tree && this.screen.focused !== this.filterInputElement) {
        return;
      }
      const query = this.filterInputElement.getValue().trim();
      if (query && !/^(ns|nsi|nsu|s|i)=/i.test(query)) {
        this.performSearch(query, this.tree.getSelectedIndex() + 1, "down");
      }
    });

    // Bind Shift-F3 globally on the screen to find previous match
    this.screen.key(["S-f3"], () => {
      if (this.screen.focused !== this.tree && this.screen.focused !== this.filterInputElement) {
        return;
      }
      const query = this.filterInputElement.getValue().trim();
      if (query && !/^(ns|nsi|nsu|s|i)=/i.test(query)) {
        this.performSearch(query, this.tree.getSelectedIndex() - 1, "up");
      }
    });

    // Bind keys on the tree directly to ensure search is activated
    // even when the tree intercepts standard screen/listbar keys.
    this.tree.key(["f", "/"], () => {
      this.activateSearch();
    });
  }

  install_monitoredItemsWindow() {
    this.monitoredItemsList = blessed.listtable({
      parent: this.area1,
      tags: true,
      top: "50%",
      left: w2 + "+1",
      width: "60%-1",
      height: "50%",
      keys: true,
      label: " {bold}{title-fg}Monitored Items{/title-fg}{/bold} ",
      border: "line",
      scrollbar: scrollbar,
      noCellBorders: true,
      // a listtable takes the selected row's style from style.cell.selected (style.selected is ignored)
      style: {
        ...panelStyle(),
        header: { fg: "title", bold: true },
        cell: { selected: { ...SELECTED_UNFOCUSED } },
      },
      align: "left",
    });
    this.area1.append(this.monitoredItemsList);
    // the selected row stands out while the list has the keyboard, and stays visible (dimmer) when it has not
    const selectedStyle = (this.monitoredItemsList as any).style.selected;
    this.monitoredItemsList.on("focus", () => Object.assign(selectedStyle, SELECTED_FOCUSED));
    this.monitoredItemsList.on("blur", () => Object.assign(selectedStyle, SELECTED_UNFOCUSED));
    // blessed lays the table out again on resize: fit the columns to the new width
    this.monitoredItemsList.on("resize", () => this._scheduleMonitoredRefresh(0));

    this.monitoredItemsHelp = blessed.text({
      parent: this.area1,
      top: "100%-1",
      left: w2 + "+2",
      width: "60%-3",
      height: 1,
      tags: true,
      content: " {key-fg}Actions:{/key-fg} [Enter] inspect value  [u] Unmonitor",
      hidden: true,
    });
    this.area1.append(this.monitoredItemsHelp);

    this.monitoredItemsList.on("focus", () => {
      this.monitoredItemsHelp.show();
      this.screen.render();
    });
    this.monitoredItemsList.on("blur", () => {
      this.monitoredItemsHelp.hide();
      this.screen.render();
    });

    this.monitoredItemsList.key(["enter"], () => {
      // open the full value of the selected row (row 0 is the header)
      const node = this.model.monitoredNodeAt(((this.monitoredItemsList as any).selected ?? 1) - 1);
      if (node) {
        this.valueInspector.open(node);
      }
    });

    this.monitoredItemsList.key(["u"], () => {
      // unmonitor the row selected in the list (row 0 is the header)
      const index = ((this.monitoredItemsList as any).selected ?? 1) - 1;
      const nodeId = this.model.monitoredNodeIdAt(index);
      if (nodeId) {
        this.model.unmonitorNodeId(nodeId);
      }
    });

    // items added or removed: soon; values changed: a few times per second at most
    this.model.on("monitoredItemListUpdated", () => this._scheduleMonitoredRefresh(0));

    this.model.on("monitoredItemChanged", this._onMonitoredItemChanged.bind(this));

    this.model.on("nodeChanged", this._onNodeChanged.bind(this));
  }
  /**
   * Redraw the Monitored Items list at most every MONITORED_REFRESH_MS: with
   * hundreds of items the values change hundreds of times per second, and a
   * redraw per change made the list slow and the arrow keys unusable.
   */
  private _scheduleMonitoredRefresh(delay = MONITORED_REFRESH_MS) {
    if (this._monitoredRefreshTimer) {
      if (delay > 0) return;
      clearTimeout(this._monitoredRefreshTimer);
    }
    this._monitoredRefreshTimer = setTimeout(() => {
      this._monitoredRefreshTimer = undefined;
      this._refreshMonitoredList();
    }, delay);
  }

  /** rewrite the rows that changed, keeping the selected item (by NodeId) and the scroll position */
  private _refreshMonitoredList() {
    const list = this.monitoredItemsList as any;
    if (!list || list.detached) return;
    const selectedNodeId = this.model.monitoredNodeIdAt((list.selected ?? 1) - 1);
    const data = this.model.monitoredRows();
    const rows = fitColumns(
      [["Name", "NodeId", "Value", "Range"], ...data.map((row) => row.map((cell) => String(cell)))],
      (list.width as number) || 80,
      [12, 12, 16]
    ).map((row) =>
      row.map((cell, column) => {
        const text = blessed.escape(cell); // braces in a name or a value must stay text
        return column === 3 ? text.replace(/[\u2588-\u258f]+/, "{accent-fg}$&{/accent-fg}") : text; // the gauge of the range
      })
    );
    const index = selectedNodeId ? data.findIndex((row) => row[1] === selectedNodeId) : -1;
    updateListTableRows(list, rows, index >= 0 ? index : undefined);
    this.screen.render();
  }

  private _onMonitoredItemChanged() {
    this._scheduleMonitoredRefresh();
  }

  private install_logWindow() {
    const logWindow = blessed.list({
      parent: this.area2,
      tags: true,
      label: " {bold}{title-fg}Info{/title-fg}{/bold} ",
      top: "top",
      left: "left",
      width: "100%",
      height: "100%-2",
      keys: true,
      border: "line",
      scrollable: true,
      scrollbar: scrollbar,
      style: panelStyle(),
    });

    this.area2.append(logWindow);

    this.logWindowHelp = blessed.text({
      parent: this.area2,
      top: "100%-3",
      left: 2,
      width: "100%-4",
      height: 1,
      tags: true,
      content: " {key-fg}Actions:{/key-fg} [c] Clear",
      hidden: true,
    });
    this.area2.append(this.logWindowHelp);

    logWindow.on("focus", () => {
      this.logWindowHelp.show();
      this.screen.render();
    });
    logWindow.on("blur", () => {
      this.logWindowHelp.hide();
      this.screen.render();
    });

    logWindow.key(["c"], () => {
      logWindow.clearItems();
      logWindow.screen.render();
    });

    return logWindow;
  }

  /** a badge on the top border of the Info panel: how this connection is secured (RSA / ECC / none) */
  /** show the recovery screen instead of an empty explorer when the connection failed */
  public showConnectionRecovery(failure: ConnectionFailure): void {
    this.connectionRecovery.open(failure).catch((err) => console.log("connection recovery:", (err as Error).message));
  }

  private _onReconnected(): void {
    this._renderStatusBadge();
    this.populateTree();
    this.tree.focus();
    this.screen.render();
  }

  private install_securityBadge(): void {
    const info = this.model.getConnectionInfo();
    this.securityBadge = blessed.text({
      parent: this.area2,
      top: 0,
      right: 2,
      height: 1,
      width: "shrink",
      tags: true,
      content: ` ${securityBadgeTags(info.securityMode, info.securityPolicy)} {muted-fg}[e] endpoints{/muted-fg} `,
    });
    this.area2.append(this.securityBadge);
    this._renderStatusBadge();
    this.model.on("connectionStateChanged", () => this._renderStatusBadge());
    this.model.on("userChanged", () => this._renderStatusBadge());
  }

  /** the connection status dot, then the security badge, on the Info border */
  private _renderStatusBadge(): void {
    if (!this.securityBadge) return;
    const info = this.model.getConnectionInfo();
    const state = this.model.connectionState;
    this.securityBadge.setContent(
      ` ${connectionStatusTags(state)}  ${securityBadgeTags(info.securityMode, info.securityPolicy)}  {muted-fg}as{/muted-fg} {accent-fg}${blessed.escape(this.model.currentUser)}{/accent-fg} {muted-fg}[i] user  [e] endpoints{/muted-fg} `
    );
    // while reconnecting, the elapsed time counts up: redraw every second
    if (statusIsTicking(state) && !this._statusTicker) {
      this._statusTicker = setInterval(() => this._renderStatusBadge(), 1000);
      this._statusTicker.unref?.();
    } else if (!statusIsTicking(state) && this._statusTicker) {
      clearInterval(this._statusTicker);
      this._statusTicker = undefined;
    }
    this.screen.render();
  }

  public install_mainMenu(): blessed.Widgets.ListbarElement {
    const menuBarOptions: blessed.Widgets.ListbarOptions = {
      parent: this.area2,
      top: "100%-2",
      left: "left",
      width: "100%",
      height: 2,
      keys: true,
      style: {
        ...panelStyle(),
        prefix: {
          fg: "key",
        },
      } as any,
      //xx label: " {bold}{title-fg}Info{/title-fg}{/bold}",
      //xx border: "line",
      commands: [],
      items: [],
      autoCommandKeys: true,
    };
    const menuBar = blessed.listbar(menuBarOptions);
    this.area2.append(menuBar);

    // while a modal panel is open, its own keys win over the menu shortcuts
    const guard =
      (fn: () => any) =>
      (...args: any[]) => {
        if (
          this.endpointViewer?.isOpen ||
          this.methodDialog?.isOpen ||
          this.valueInspector?.isOpen ||
          this.choicePrompt?.isOpen ||
          this.textPrompt?.isOpen ||
          this.themePicker?.isOpen ||
          this.namespaceTable?.isOpen ||
          this.connectionRecovery?.isOpen ||
          this.screen.focused === this.filterInputElement
        ) {
          return;
        }
        return (fn as any)(...args);
      };
    (menuBar as any).setItems({
      Endpoints: {
        keys: ["e"],
        callback: () => {
          if (this.screen.focused === this.filterInputElement || this.methodDialog.isOpen || this.valueInspector.isOpen || this.connectionRecovery.isOpen) {
            return;
          }
          if (this.endpointViewer.isOpen) {
            this.endpointViewer.close();
          } else {
            this.endpointViewer.open().catch((err) => console.log("endpoint viewer:", err.message));
          }
        },
      },
      Help: {
        keys: ["?", "f1"],
        callback: guard(() => this._showHelpDialog()),
      },
      Write: {
        keys: ["w"],
        callback: guard(() => this._onWriteSelectedItem()),
      },
      Exit: {
        keys: ["q", "x"], //["C-c", "escape"],
        callback: guard(() => this._onExit()),
      },
      Server: {
        keys: ["s"],
        callback: guard(() => void this.serverPanel.toggle()),
      },
      Namespaces: {
        keys: ["n"],
        callback: guard(() => void this.namespaceTable.open()),
      },
      Alarm: {
        keys: ["a"],
        callback: guard(() => {
          if (this.screen.focused !== this.referenceList) {
            this._onToggleAlarmWindows();
          }
        }),
      },
      Theme: {
        keys: ["t"],
        callback: guard(() => this.themePicker.open()),
      },
      User: {
        keys: ["i"],
        callback: guard(() => this._onSwitchUser()),
      },
      Call: {
        keys: ["k"],
        callback: guard(() => this._onCallMethodSelectedItem()),
      },
      Refs: {
        keys: ["r"],
        callback: guard(() => this._toggleAttributeReference()),
      },
      Back: {
        keys: ["["],
        callback: guard(() => this._historyBack()),
      },
      Fwd: {
        keys: ["]"],
        callback: guard(() => this._historyForward()),
      },
      Subtype: {
        keys: ["h"],
        callback: guard(() => {
          this.model.subtypeMode = !this.model.subtypeMode;
          this.populateTree();
        }),
      },
    });
    return menuBar;
  }

  private install_address_space_explorer(): Tree {
    this.tree = new Tree({
      parent: this.area1,
      tags: true,
      //Xx keys: true,
      label: " {bold}{title-fg}Address Space{/title-fg}{/bold} ",
      top: "top",
      left: "left",
      width: "40%",
      height: "100%",
      keys: true,
      vi: true,
      mouse: true,
      border: "line",
      style: panelStyle(),
      showNamespace: this.model.showNamespace,
    });

    //allow control the table with the keyboard
    this.tree.on("select", (treeItem: any) => {
      if (treeItem) {
        this.fill_attributesRegion(treeItem.node.nodeId);
      }
    });
    this.tree.on("keypress", (ch: any, key: any) => {
      if (key.name === "up" || key.name === "down") {
        if (refreshTimer) {
          return;
        }
        refreshTimer = setTimeout(() => {
          const treeItem = this.tree.getSelectedItem();
          if (treeItem && treeItem.node) {
            this.fill_attributesRegion(treeItem.node.nodeId);
          }
          refreshTimer = null;
        }, 100);
      }
    });

    this.area1.append(this.tree);

    this.treeHelp = blessed.text({
      parent: this.area1,
      top: "100%-1",
      left: 1,
      width: "40%-2",
      height: 1,
      tags: true,
      content: "",
      hidden: false,
    });
    this.area1.append(this.treeHelp);
    this.updateTreeHelp(false);

    this.tree.on("focus", () => {
      this.treeHelp.show();
      this.screen.render();
    });
    this.tree.on("blur", () => {
      if (this.filterForm && !this.filterForm.hidden) {
        return;
      }
      this.treeHelp.hide();
      this.screen.render();
    });

    this.tree.key(["m"], () => {
      this._onMonitoredSelectedItem();
    });

    this.populateTree();
    this.tree.focus();
    return this.tree;
  }

  private populateTree() {
    this.tree.setData({
      name: "RootFolder",
      nodeId: resolveNodeId("RootFolder"),
      children: this.expand_opcua_node.bind(this),
    });
  }

  private expand_opcua_node(node: any, callback: () => void) {
    async function f(this: any, node: any) {
      try {
        let children = await this.model.expand_opcua_node(node);

        // we sort the childrens by displayName alphabetically
        children = children.sort((a: NodeChild, b: NodeChild) => {
          return a.displayName < b.displayName ? -1 : a.displayName > b.displayName ? 1 : 0;
        });

        const results = children.map((c: any) => new TreeItem({ ...c, children: this.expand_opcua_node.bind(this) }));
        return results;
      } catch (err) {
        throw new Error("cannot expand");
      }
    }
    callbackify(f).call(this, node, callback);
  }

  private _onNodeChanged(nodeId: NodeId) {
    if (this.attributeListNodeId && sameNodeId(this.attributeListNodeId, nodeId)) {
      // we need to refresh the attribute list
      this.fill_attributesRegion(nodeId);
    }
  }

  private async fill_attributesRegion(nodeId: NodeId, path?: NodeId[]) {
    if (!path) {
      const treeItem = this.tree.getSelectedItem();
      if (treeItem && treeItem.node && sameNodeId(treeItem.node.nodeId, nodeId)) {
        path = this._getPathToRoot(treeItem.node);
      } else {
        path = [nodeId];
      }
    }
    this._pushToHistory(path);
    this.fill_referencesRegion(nodeId); // async but don't wait
    type ATT = [string, string];
    const attr: ATT[] = [];

    function append_text(prefix: string, s: string, attr: ATT[]) {
      const a = s.split("\n");
      if (a.length === 1) {
        attr.push([prefix, s]);
      } else {
        attr.push([prefix, a[0]]);
        for (let j = 1; j < a.length; j++) {
          attr.push(["   |    ", a[j]]);
        }
      }
    }

    const attributes = await this.model.readNodeAttributes(nodeId);
    if (attributes.length === 0) {
      return;
    }
    for (const r of attributes) {
      append_text(r.attribute, r.text, attr);
    }
    const width = (this.attributeList as any).width - 28;
    this.attributeList.setItems(makeItems(attr, width) as any);
    this.attributeList.screen.render();
    this.attributeListNodeId = nodeId;
  }

  private install_referenceList(): blessed.Widgets.ListElement {
    this.referenceList = blessed.list({
      parent: this.area1,
      label: " {bold}{title-fg}Reference List{/title-fg}{/bold} ",
      top: 0,
      tags: true,
      left: w2 + "+1",
      width: "60%-1",
      height: "50%",
      border: "line",
      padding: { top: 1, left: 0, right: 0, bottom: 0 }, // the names of the columns
      scrollbar: scrollbar,
      style: panelStyle(),
      align: "left",
      keys: true,
      hidden: true,
    });
    this.area1.append(this.referenceList);

    this.referenceListHelp = blessed.text({
      parent: this.area1,
      top: "50%-1",
      left: w2 + "+2",
      width: "60%-3",
      height: 1,
      tags: true,
      content: " {key-fg}Filter:{/key-fg} [f] Forward  [b] Backward  [a] All",
      hidden: true,
    });
    this.area1.append(this.referenceListHelp);

    this.referenceList.on("focus", () => {
      this.referenceListHelp.show();
      this.screen.render();
    });
    this.referenceList.on("blur", () => {
      this.referenceListHelp.hide();
      this.screen.render();
    });

    this.referenceListHeader = blessed.text({
      parent: this.area1,
      top: 1,
      left: w2 + "+2",
      width: "60%-3",
      height: 1,
      tags: true,
      hidden: true,
    });

    // the cursor steps over the titles of the groups, but shows the title above the first row of a group
    const list = this.referenceList as any;
    const select = list.select.bind(list);
    list.select = (index: number) => {
      const { nodeIds } = this._referenceLines;
      if (nodeIds.length === 0 || nodeIds.length !== list.items.length) return select(index);
      const line = landingLine(nodeIds, index, list.selected);
      if (line > 0 && !nodeIds[line - 1]) list.scrollTo(line - 1);
      select(line);
    };

    this.referenceList.on("select", (item: any, index: number) => {
      const nodeId = this._referenceLines.nodeIds[index];
      if (nodeId) this._jumpToNode(nodeId);
    });
    this.referenceList.on("resize", () => this._showReferences(false));

    const filter = (key: string, value: "both" | "forward" | "backward") =>
      this.referenceList.key([key], () => {
        this._referenceFilter = value;
        const nodeId = this.tree.getSelectedItem()?.node?.nodeId;
        if (nodeId) void this.fill_referencesRegion(nodeId);
      });
    filter("f", "forward");
    filter("b", "backward");
    filter("a", "both");

    return this.referenceList;
  }

  private async fill_referencesRegion(nodeId: NodeId) {
    const filling = ++this._referenceFilling;
    let references = await this.model.browseReferences(nodeId);
    if (this._referenceFilter !== "both") {
      references = references.filter((r) => r.isForward === (this._referenceFilter === "forward"));
    }
    const groups = await groupReferences(references, (id) => this.model.getBrowseNameMaybe(id));
    if (filling !== this._referenceFilling) return; // another node was selected in the meantime
    this._referenceGroups = groups;
    this._showReferences(true);
    this.screen.render();
  }

  /** lay the references out for the width of the list; fromTop: other references, start at the first one */
  private _showReferences(fromTop: boolean) {
    const list = this.referenceList as any;
    const selected = list.selected;
    // the border, a column of space on the left and the scrollbar on the right
    this._referenceLines = referenceLines(this._referenceGroups, Math.max(20, Number(list.width) - 4));
    const { header, lines, nodeIds } = this._referenceLines;
    const count = nodeIds.filter(Boolean).length;
    const filterLabel = { both: "", forward: " → forward", backward: " ← backward" }[this._referenceFilter];
    this.referenceList.setLabel(` {bold}{title-fg}References{/title-fg}{/bold} {accent-fg}${count}{/accent-fg}${filterLabel} `);
    this.referenceListHeader.setContent(" " + header);
    this.referenceList.setItems((lines.length ? lines.map((line) => " " + line) : [" {muted-fg}(none){/muted-fg}"]) as any);
    list.select(0);
    if (!fromTop) list.select(selected);
  }

  private install_attributeList(): blessed.Widgets.ListElement {
    this.attributeList = blessed.list({
      parent: this.area1,
      label: " {bold}{title-fg}Attribute List{/title-fg}{/bold} ",
      top: 0,
      tags: true,
      left: w2 + "+1",
      width: "60%-1",
      height: "50%",
      border: "line",
      // noCellBorders: true,
      scrollbar: scrollbar,
      style: panelStyle(),
      align: "left",
      keys: true,
    });
    this.area1.append(this.attributeList);

    const width = (this.attributeList as any).width - 28;
    this.attributeList.setItems(makeItems([], width) as any);
    return this.attributeList;
  }

  private install_alarm_windows() {
    if (this.alarmBox) {
      this.alarmBox.show();
      this.alarmBox.focus();
      return;
    }

    this.alarmBox = blessed.listtable({
      parent: this.area1,
      tags: true,
      label: ALARM_LABEL,
      top: "top+6",
      left: "left+2",
      width: "100%-10",
      height: "100%-10",
      keys: true,
      border: "line",
      scrollbar: scrollbar,
      noCellBorders: false,
      // a listtable takes the selected row's style from style.cell.selected
      style: { ...panelStyle(), header: { fg: "title", bold: true }, cell: { selected: { ...SELECTED_FOCUSED } } },
      align: "left",
    });
    this.alarmBox.setData([ALARM_HEADERS]);
    keepLabelAboveJunctions(this.alarmBox);

    this.model.installAlarmMonitoring();
    this.model.on("alarmChanged", () => void this._refreshAlarmBox());
    this.alarmBox.key(["enter"], () => void this._onAlarmAction());
    this.alarmBox.on("resize", () => void this._refreshAlarmBox());
    this.alarmBox.focus();
  }

  /** [i]: re-activate the session as another user */
  private _onSwitchUser() {
    openSwitchUser(this.model, this.choicePrompt, this.textPrompt, this.switchUserMemory, () => this._renderStatusBadge());
  }

  /** redraw the Alarms panel, keeping the selected alarm */
  private async _refreshAlarmBox() {
    if (!this.alarmBox) return;
    const selected = this._alarmRows[((this.alarmBox as any).selected ?? 1) - 1];
    this._alarmRows = await updateAlarmBox(this.model.alarms(), this.alarmBox, this.model, selected?.conditionId.toString());
  }

  /** Enter on an alarm: acknowledge, confirm or comment it */
  private async _onAlarmAction() {
    if (!this.alarmBox) return;
    const alarm = this._alarmRows[((this.alarmBox as any).selected ?? 1) - 1];
    if (!alarm) return;
    const name = await this.model.getBrowseNameMaybe(alarm.conditionId).catch(() => alarm.conditionId.toString());
    const actions = availableAlarmActions(alarm);
    if (actions.length === 0) {
      console.log(`${name} is disabled: it cannot be acknowledged, confirmed or commented`);
      return;
    }
    const state = alarmState(alarm);
    const label: Record<AlarmAction, { key: string; text: string }> = {
      acknowledge: { key: "a", text: "acknowledge" },
      confirm: { key: "c", text: "confirm" },
      comment: { key: "t", text: "add a comment" },
    };
    const ask = (action: AlarmAction) => () =>
      this.textPrompt.open({
        title: `${label[action].text[0].toUpperCase()}${label[action].text.slice(1)} ${name}`,
        label: action === "comment" ? "Comment" : "Comment {muted-fg}(optional){/muted-fg}",
        required: action === "comment",
        submitLabel: label[action].text,
        onSubmit: (comment) => this._runAlarmAction(alarm, name, action, comment),
      });
    const message = String((alarm.fields as any).message?.value?.text ?? "");
    this.choicePrompt.open(
      "Alarm",
      [
        `{bold}${blessed.escape(String(name))}{/bold}  ${state.active ? "{error-fg}active{/error-fg}" : "inactive"}` +
          (state.hasAck ? `, ${state.acked ? "acknowledged" : "{warn-fg}not acknowledged{/warn-fg}"}` : "") +
          (state.hasConfirm && state.acked ? `, ${state.confirmed ? "confirmed" : "{warn-fg}not confirmed{/warn-fg}"}` : ""),
        `{muted-fg}${blessed.escape(message.replace(/\s+/g, " ").slice(0, 100))}{/muted-fg}`,
      ],
      [...actions.map((action) => ({ key: label[action].key, label: label[action].text, run: ask(action) })), { key: "escape", label: "cancel" }]
    );
  }

  private async _runAlarmAction(alarm: ClientAlarm, name: string, action: AlarmAction, comment: string) {
    const done = { acknowledge: "acknowledged", confirm: "confirmed", comment: "commented" }[action];
    try {
      const status = await this.model.alarmAction(alarm, action, comment);
      if (status.isGood()) {
        console.log(chalk.green(`✔ ${name} ${done}`) + (comment ? ` - "${comment}"` : ""));
        this.alarmBox?.setLabel(`${ALARM_LABEL} {ok-fg}✔ ${blessed.escape(String(name))} ${done}{/ok-fg} `);
      } else {
        console.log(chalk.red(`✖ ${name} not ${done}: ${status.name}`) + chalk.gray(` ${status.description}`));
        this.alarmBox?.setLabel(`${ALARM_LABEL} {error-fg}✖ ${blessed.escape(String(name))} not ${done}: ${status.name}{/error-fg} `);
      }
    } catch (err) {
      console.log(chalk.red(`✖ ${name} not ${done}: ${(err as Error).message}`));
      this.alarmBox?.setLabel(`${ALARM_LABEL} {error-fg}✖ not ${done}: ${blessed.escape((err as Error).message)}{/error-fg} `);
    }
    this.screen.render();
  }

  private hide_alarm_windows() {
    this.alarmBox!.hide();
  }

  private _exiting = false;

  private async _onExit() {
    // a second [q] while we are already leaving must not disconnect twice
    if (this._exiting) {
      return;
    }
    this._exiting = true;
    console.log(chalk.red(" exiting: disconnecting .... "));
    try {
      // do not hang on a server that does not answer any more
      await Promise.race([this.model.disconnect(), new Promise((resolve) => setTimeout(resolve, 3000))]);
      console.log(chalk.green(" disconnected .... "));
    } catch (err) {
      console.log(chalk.yellow(" disconnect failed: " + (err as Error).message));
    }
    await new Promise((resolve) => setTimeout(resolve, 300));

    process.exit(0);
  }

  private async _onToggleAlarmWindows() {
    if (this.alarmBox && this.alarmBox.visible) {
      this.hide_alarm_windows();
    } else {
      this.install_alarm_windows();
      this.alarmBox!.show();
    }
    this.screen.render();
  }

  private async _onMonitoredSelectedItem() {
    const treeItem = this.tree.getSelectedItem();
    const node = treeItem?.node;
    if (!node) return;
    // an object (or a folder) has no value: offer to monitor its variables instead
    if (node.nodeClass === undefined || node.nodeClass === NodeClass.Object) {
      try {
        await offerMonitorChildren(this.model, this.choicePrompt, node);
      } catch (err) {
        console.log("cannot list the variables of", node.displayName, (err as Error).message);
      }
      return;
    }
    if (node.nodeClass !== NodeClass.Variable) {
      console.log(` only variables and objects can be monitored: ${node.displayName} is a ${NodeClass[node.nodeClass]}`);
      return;
    }
    if (this.model.isMonitored(node.nodeId)) {
      console.log(" Already monitoring ", node.nodeId.toString());
      return;
    }
    await this.model.monitor_item(treeItem);
  }
  private async _onWriteSelectedItem() {
    this.writeForm.show();
    const treeItem = this.tree.getSelectedItem();
    if (treeItem.node) {
      const treeItemToUse = this.model.request_write_item(treeItem);
      if (treeItemToUse) {
        const value = await this.model.readNodeValue(treeItem.node);
        if (value) {
          this.valuesToWriteElement.setValue(value);
        } else {
          this.valuesToWriteElement.setValue("");
        }
        this.screen.render();
        this.valuesToWriteElement.focus();
        this.screen.render();
      }
      return;
    }
  }

  private _onUnmonitoredSelectedItem() {
    const treeItem = this.tree.getSelectedItem();
    if (!this.model.unmonitorNodeId(treeItem.node.nodeId.toString())) {
      console.log(treeItem.node.nodeId.toString(), " was not being monitored");
    }
  }


  public async run(): Promise<void> {
    return new Promise<void>((resolve) => {
      this.screen.on("destroy", resolve);
    });
  }

  private async _onCallMethodSelectedItem() {
    const treeItem = this.tree.getSelectedItem();
    const node = treeItem?.node;
    if (!node) return;
    if (node.nodeClass !== NodeClass.Method) {
      console.log(chalk.yellow(" [k] calls a method: select a method in the tree first (" + node.nodeId.toString() + " is not one)"));
      return;
    }
    try {
      await this.methodDialog.open(node.nodeId, node.parent?.nodeId, node.displayName);
    } catch (err) {
      console.log(chalk.red(" cannot call the method: " + (err as Error).message));
    }
  }

  private _getPathToRoot(node: any): NodeId[] {
    const path: NodeId[] = [];
    let current = node;
    while (current) {
      if (current.nodeId) {
        path.unshift(current.nodeId);
      }
      current = current.parent;
    }
    return path;
  }

  private _pushToHistory(path: NodeId[]) {
    if (this._isPushingToHistory) return;
    if (this._historyIndex >= 0) {
      const currentPath = this._history[this._historyIndex];
      if (currentPath && currentPath.length === path.length && currentPath.every((id, idx) => sameNodeId(id, path[idx]))) {
        return;
      }

      // Check if we are navigating up to the parent of the current node
      if (currentPath && path.length === currentPath.length - 1 && path.every((id, idx) => sameNodeId(id, currentPath[idx]))) {
        // If the previous history entry is already the parent, just go back to it
        if (this._historyIndex > 0) {
          const prevPath = this._history[this._historyIndex - 1];
          if (prevPath && prevPath.length === path.length && prevPath.every((id, idx) => sameNodeId(id, path[idx]))) {
            this._historyIndex--;
            return;
          }
        }
        // Otherwise, insert the parent path right before the current child path
        this._history.splice(this._historyIndex, 0, path);
        // index remains pointing to the newly inserted parent, and child is forward!
        return;
      }
    }

    // Truncate future history if we were in the middle of standard navigation
    this._history = this._history.slice(0, this._historyIndex + 1);
    this._history.push(path);
    this._historyIndex = this._history.length - 1;
    if (this._history.length > 50) {
      this._history.shift();
      this._historyIndex--;
    }
  }

  private async _historyBack() {
    if (this._historyIndex > 0) {
      this._historyIndex--;
      await this._jumpToNode(this._history[this._historyIndex], true);
    }
  }

  private async _historyForward() {
    if (this._historyIndex < this._history.length - 1) {
      this._historyIndex++;
      await this._jumpToNode(this._history[this._historyIndex], true);
    }
  }

  private async _jumpToNode(nodeIdOrPath: NodeId | NodeId[], fromHistory = false) {
    this._isPushingToHistory = true;
    try {
      let path: NodeId[];
      let nodeId: NodeId;
      if (Array.isArray(nodeIdOrPath)) {
        path = nodeIdOrPath;
        nodeId = path[path.length - 1];
      } else {
        nodeId = nodeIdOrPath;
        path = await this.model.findPathToRoot(nodeId);
      }
      await this.tree.expandPath(path);
      if (!fromHistory) {
        this._pushToHistory(path);
      }
      await this.fill_attributesRegion(nodeId, path);
      await this.fill_referencesRegion(nodeId);
    } finally {
      this._isPushingToHistory = false;
    }
  }

  private _toggleAttributeReference() {
    if (this.attributeList.visible) {
      this.attributeList.hide();
      this.referenceList.show();
      this.referenceListHelp.show();
      this.referenceListHeader.show();
      this.referenceList.focus();
      // no node was selected yet, just the cursor of the tree on the first one
      const nodeId = this.tree.getSelectedItem()?.node?.nodeId;
      if (nodeId && this._referenceFilling === 0) void this.fill_referencesRegion(nodeId);
    } else {
      this.referenceList.hide();
      this.referenceListHelp.hide();
      this.referenceListHeader.hide();
      this.attributeList.show();
      this.attributeList.focus();
    }
    this.screen.render();
  }
}
