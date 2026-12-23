/**
 * The Monitored Items list, two lines per item:
 *
 *   Name / NodeId        Value / Status    Range          Source / Server  Sampling
 *   Temperature          84.655 °C         ▕███████   ▏   11:38:24.935     250 ms
 *   ns=2;i=1004          ● Good             0 … 120       11:38:24.941     queue 10 ±0.5
 *
 * On a narrow screen the range goes first, then the timestamps, then the sampling.
 */
import blessed from "blessed";
import { DataValue, MonitoringMode } from "node-opcua-client";
import { DEFAULT_MONITORING_SETTINGS, formatDeadband, formatInterval, MonitoringSettings } from "../model/monitoring_settings.js";
import { compactNumber, EngineeringInfo, printable, rangeGauge, truncate } from "../model/value_format.js";
import { truncateMiddle } from "./namespace_table.js";

export const LINES_PER_ITEM = 2;

/** what the list shows of a monitored node of the model */
export interface MonitoredNode {
  displayName?: { toString(): string };
  nodeId: { toString(): string };
  /** the last value as text, with its unit; undefined until the first one comes */
  valueText?: string;
  lastDataValue?: DataValue;
  eu?: EngineeringInfo;
  monitoring?: MonitoringSettings;
  monitoredItem?: { monitoringParameters: { samplingInterval: number; queueSize: number } } | null;
}

const two = (n: number, width = 2) => String(n).padStart(width, "0");

/** local time; `full` with the date and the year, else the time today and "12-21 22:09:48" before */
export function formatTimestamp(date: Date | null | undefined, now: Date, full: boolean): string {
  if (!date || !Number.isFinite(date.getTime()) || date.getTime() <= 0) return "—";
  const day = `${two(date.getMonth() + 1)}-${two(date.getDate())}`;
  const time = `${two(date.getHours())}:${two(date.getMinutes())}:${two(date.getSeconds())}`;
  const ms = `.${two(date.getMilliseconds(), 3)}`;
  if (full) return `${date.getFullYear()}-${day} ${time}${ms}`;
  if (date.toDateString() === now.toDateString()) return time + ms;
  return date.getFullYear() === now.getFullYear() ? `${day} ${time}` : `${date.getFullYear()}-${day}`;
}

/** the quality of the value, or why no value comes */
function statusOf(node: MonitoredNode): { text: string; color: string; mark: string } {
  const mode = node.monitoring?.monitoringMode ?? MonitoringMode.Reporting;
  if (mode !== MonitoringMode.Reporting) return { text: MonitoringMode[mode], color: "warn", mark: "◌" };
  const status = node.lastDataValue?.statusCode;
  if (!node.lastDataValue || !status) return { text: "waiting", color: "muted", mark: "◌" };
  const color = status.isGoodish() ? "ok" : status.name.startsWith("Uncertain") ? "warn" : "error";
  return { text: status.name, color, mark: "●" };
}

const GAP = "  ";
const RANGE = 14;
const GAUGE = 10;
const pad = (text: string, width: number) => text + " ".repeat(Math.max(0, width - [...text].length));

interface Column {
  title: string;
  width: number;
  /** the two lines of an item: the text, and the role it is painted with */
  cells: (node: MonitoredNode) => [Cell, Cell];
}
type Cell = { text: string; color?: string; bold?: boolean };

function paintCell(cell: Cell, width: number): string {
  const text = blessed.escape(pad(truncate(printable(cell.text), width), width));
  const colored = cell.color ? `{${cell.color}-fg}${text}{/${cell.color}-fg}` : text;
  return cell.bold ? `{bold}${colored}{/bold}` : colored;
}

/** the columns that fit in `width`; every width is steady while the values change */
function columnsFor(nodes: MonitoredNode[], width: number, now: Date): Column[] {
  const longest = (texts: string[], atLeast: number, atMost: number) =>
    Math.max(atLeast, Math.min(atMost, Math.max(0, ...texts.map((t) => [...t].length))));
  const nameOf = (n: MonitoredNode) => String(n.displayName ?? n.nodeId.toString());
  const settingsOf = (n: MonitoredNode) => n.monitoring ?? DEFAULT_MONITORING_SETTINGS;
  const samplingOf = (n: MonitoredNode) => formatInterval(n.monitoredItem?.monitoringParameters.samplingInterval ?? settingsOf(n).samplingInterval);
  const queueOf = (n: MonitoredNode) =>
    `queue ${n.monitoredItem?.monitoringParameters.queueSize ?? settingsOf(n).queueSize} ${formatDeadband(settingsOf(n))}`.trim();

  const full = width >= 112;
  const nameWidth = longest(nodes.flatMap((n) => [nameOf(n), n.nodeId.toString()]), 13, Math.max(13, Math.floor(width * 0.27)));
  const optional: (Column & { dropFirst: number })[] = [
    {
      title: "Range",
      width: nodes.some((n) => n.eu?.low !== undefined && n.eu?.high !== undefined) ? RANGE : 0,
      dropFirst: 1,
      cells: (n) => {
        const { low, high } = n.eu ?? {};
        if (low === undefined || high === undefined) return [{ text: "" }, { text: "" }];
        const value = n.lastDataValue?.value?.value;
        return [
          { text: typeof value === "number" ? rangeGauge(value, low, high, GAUGE) : "", color: "accent" },
          { text: `  ${compactNumber(low)} … ${compactNumber(high)}`, color: "muted" },
        ];
      },
    },
    {
      title: full ? "Source / Server time" : "Source / Server",
      width: full ? 23 : 15,
      dropFirst: 2,
      cells: (n) => [
        { text: n.lastDataValue ? formatTimestamp(n.lastDataValue.sourceTimestamp, now, full) : "" },
        { text: n.lastDataValue ? formatTimestamp(n.lastDataValue.serverTimestamp, now, full) : "", color: "muted" },
      ],
    },
    {
      title: "Sampling",
      width: longest(nodes.flatMap((n) => [samplingOf(n), queueOf(n)]), 9, 18),
      dropFirst: 3,
      cells: (n) => [{ text: samplingOf(n) }, { text: queueOf(n), color: "muted" }],
    },
  ];
  let kept = optional.filter((c) => c.width > 0);
  const room = () => width - nameWidth - GAP.length - kept.reduce((sum, c) => sum + c.width + GAP.length, 0);
  for (const step of [1, 2, 3]) if (room() < 18) kept = kept.filter((c) => c.dropFirst !== step);

  return [
    {
      title: "Name / NodeId",
      width: nameWidth,
      cells: (n) => [{ text: nameOf(n) }, { text: truncateMiddle(printable(n.nodeId.toString()), nameWidth), color: "muted" }],
    },
    {
      title: "Value / Status",
      width: Math.max(8, Math.min(44, room())),
      cells: (n) => {
        const status = statusOf(n);
        return [
          { text: n.valueText ?? "…", bold: true },
          { text: `${status.mark} ${status.text}`, color: status.color },
        ];
      },
    },
    ...kept,
  ];
}

/** the header and the lines of the list, in blessed tags, for an inner width */
export function monitoredLines(nodes: MonitoredNode[], width: number, now = new Date()): { header: string; lines: string[] } {
  const columns = columnsFor(nodes, width, now);
  const header = `{bold}{title-fg}${columns.map((c) => pad(truncate(c.title, c.width), c.width)).join(GAP).trimEnd()}{/title-fg}{/bold}`;
  const lines: string[] = [];
  for (const node of nodes) {
    const cells = columns.map((c) => c.cells(node));
    for (const line of [0, 1]) lines.push(cells.map((pair, i) => paintCell(pair[line], columns[i].width)).join(GAP));
  }
  return { header, lines };
}

/**
 * Make a blessed list move by item of two lines: the cursor is on the first
 * line, both lines have its colours, and both are kept in view.
 */
export function selectTwoLines(list: any): void {
  const select = list.select.bind(list);
  list.select = (index: number) => {
    const last = Math.floor((list.items.length - 1) / LINES_PER_ITEM);
    if (last < 0 || typeof index !== "number") return select(index);
    // one line down from the first line is the second line of the same item: go to the next one
    const wanted = index > list.selected ? Math.ceil(index / LINES_PER_ITEM) : Math.floor(index / LINES_PER_ITEM);
    const line = Math.max(0, Math.min(last, wanted)) * LINES_PER_ITEM;
    select(line);
    list.scrollTo(line + 1);
    list.scrollTo(line);
    // the first line of the panel is always the first line of an item
    if (list.childBase % LINES_PER_ITEM === 1) {
      list.childBase++;
      list.childOffset--;
    }
  };
  for (const name of ["fg", "bg", "bold"]) {
    const plain = list.style.item[name];
    list.style.item[name] = (item: any) =>
      list.items.length > 1 && list.items[list.selected + 1] === item ? list.style.selected[name] : plain;
  }
}

/**
 * Show the lines, rewriting only the ones that changed: with hundreds of live
 * values, making every element again is slow. `selectItem` is the item to
 * select afterwards; by default the cursor stays where it is.
 */
export function updateLines(list: any, lines: string[], selectItem?: number): void {
  const selected: number = list.selected ?? 0;
  const base: number = list.childBase ?? 0;
  if (list.items.length === lines.length) {
    lines.forEach((line, i) => {
      if (list.ritems[i] === line) return;
      list.items[i].setContent(line);
      list.ritems[i] = line;
    });
    if (selectItem === undefined || selectItem * LINES_PER_ITEM === selected) return;
  } else {
    list.setItems(lines);
    list.childBase = Math.min(base, Math.max(0, lines.length - 1));
    list.childOffset = 0;
  }
  const line = selectItem !== undefined ? selectItem * LINES_PER_ITEM : Math.min(selected, Math.max(0, lines.length - LINES_PER_ITEM));
  list.selected = line; // from there, "select" only has to bring it into view
  list.select(line);
}
