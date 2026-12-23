/**
 * Label / value fields in sections, laid out in one to three columns: the
 * server overview and the detail pages of the server view use it.
 */
import blessed from "blessed";
import { NodeId } from "node-opcua-client";
import { truncate } from "../model/value_format.js";
import type { PageRef } from "./server_pages.js";

export type Detail = 1 | 2 | 3;

export interface PanelField {
  label: string;
  /** plain text (no tags) */
  value: string;
  /** the least detail level that shows it: 1 key figures, 2 normal, 3 everything */
  level: Detail;
  color?: string;
  /** the variable behind it, for [g] (go to it in the tree) */
  nodeId?: NodeId;
  /** the page Enter opens (shown with ▸) */
  drill?: PageRef;
}

export interface PanelSection {
  title: string;
  /** shown after the title as written, in red: the status of a read that failed ("BadUserAccessDenied") */
  status?: string;
  level: Detail;
  fields: PanelField[];
}

/** 1, 2 or 3 columns from the inner width */
export function columnsFor(width: number): number {
  return width >= 140 ? 3 : width >= 90 ? 2 : 1;
}

export interface PanelLayout {
  lines: string[];
  /** the fields that can be selected (a page behind them, or a variable), in reading order */
  selectable: { field: PanelField; line: number }[];
  /** fields hidden by the detail level */
  hidden: number;
}

/**
 * Lay the sections out for an inner width and a detail level: sections fill
 * the columns in order, each column about as tall as the others.
 */
export function layoutServerPanel(sections: PanelSection[], width: number, detail: Detail, selected = -1, maxColumns = 3): PanelLayout {
  const columns = Math.min(maxColumns, columnsFor(width));
  let hidden = 0;
  const visible = sections
    .filter((s) => s.level <= detail || (hidden += s.fields.length, false))
    .map((s) => ({ ...s, fields: s.fields.filter((f) => f.level <= detail || (hidden++, false)) }))
    .filter((s) => s.fields.length > 0);

  // share the sections between the columns, in order, so that the tallest column is as short as can be
  const heights = visible.map((s) => s.fields.length + 2 + (s.status ? 1 : 0));
  const columnSections = splitInOrder(visible, heights, columns);

  const columnWidth = Math.floor((width - (columns - 1) * 3) / columns);
  type Cell = { text: string; field?: PanelField };
  const columnCells: Cell[][] = columnSections.map((secs) => {
    // OPC UA names are long ("SecurityRejectedRequestsCount"): show them whole while 16 characters stay for the value
    const labelWidth = Math.min(Math.max(12, columnWidth - 17), Math.max(0, ...secs.flatMap((s) => s.fields.map((f) => f.label.length))));
    const cells: Cell[] = [];
    secs.forEach((section, i) => {
      if (i > 0) cells.push({ text: "" });
      const title = truncate(section.title.toUpperCase(), columnWidth);
      const status = section.status ? `(${section.status})` : "";
      const titleText = `{bold}{title-fg}${blessed.escape(title)}{/title-fg}{/bold}`;
      // the status after the title, or on its own line when both do not fit: never cut
      if (status && title.length + 1 + status.length <= columnWidth) {
        cells.push({ text: `${titleText} {error-fg}${blessed.escape(status)}{/error-fg}` });
      } else {
        cells.push({ text: titleText });
        if (status) cells.push({ text: `{error-fg}${blessed.escape(truncate(status, columnWidth))}{/error-fg}` });
      }
      for (const field of section.fields) cells.push({ text: "", field });
    });
    return cells.map((cell) => {
      if (!cell.field) return cell;
      const f = cell.field;
      const label = (f.label.length > labelWidth ? truncate(f.label, labelWidth) : f.label).padEnd(labelWidth);
      // a value without a label (a list: profiles, URLs…) takes the whole column
      const room = f.label ? columnWidth - labelWidth - 1 : columnWidth;
      const value = truncate(f.value, Math.max(4, room - (f.drill ? 2 : 0)));
      const painted = f.color ? `{${f.color}-fg}${blessed.escape(value)}{/${f.color}-fg}` : blessed.escape(value);
      const arrow = f.drill ? " {accent-fg}▸{/accent-fg}" : "";
      return { text: f.label ? `{muted-fg}${blessed.escape(label)}{/muted-fg} ${painted}${arrow}` : `${painted}${arrow}`, field: f };
    });
  });

  // reading order: column by column
  const selectable: PanelLayout["selectable"] = [];
  columnCells.forEach((cells) => cells.forEach((cell, line) => (cell.field?.nodeId || cell.field?.drill) && selectable.push({ field: cell.field, line })));
  const selectedField = selectable[selected]?.field;

  const rows = Math.max(0, ...columnCells.map((c) => c.length));
  const lines: string[] = [];
  for (let line = 0; line < rows; line++) {
    const parts = columnCells.map((cells) => {
      const cell = cells[line];
      if (!cell) return " ".repeat(columnWidth);
      const visibleLength = [...cell.text.replace(/\{[^}]*\}/g, "")].length;
      const text = cell.text + " ".repeat(Math.max(0, columnWidth - visibleLength));
      return cell.field && cell.field === selectedField ? `{selection-bg}${text}{/selection-bg}` : text;
    });
    lines.push(parts.join(" {muted-fg}│{/muted-fg} ").replace(/\s+$/, ""));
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

