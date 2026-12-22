/**
 * Helpers for a blessed listtable whose rows change all the time (the
 * Monitored Items list).
 *
 * blessed's setRows destroys and re-creates every row element and selects
 * the first row: with hundreds of live values that is slow, and the selection
 * jumps while the user moves through the list. updateListTableRows rewrites
 * only the rows whose text changed, and keeps the selection and the scroll
 * position.
 *
 * blessed also drops the width of a table whose columns do not fit, so the
 * last columns end up off-screen: fitColumns shrinks the widest columns first.
 */
import { truncate } from "../model/value_format.js";

/**
 * Cut the cells so the table fits in `width` characters (borders included).
 * `minWidths` are the narrowest widths a column is cut to. The `keep` columns
 * (by default the last one) are cut only when no other column can be.
 */
export function fitColumns(rows: string[][], width: number, minWidths: number[] = [], keep?: number[]): string[][] {
  if (rows.length === 0) return rows;
  const columns = Math.max(...rows.map((r) => r.length));
  const natural = Array.from({ length: columns }, (_, i) => Math.max(0, ...rows.map((r) => [...(r[i] ?? "")].length)));
  // blessed counts one space between columns and around the table, plus the border
  const available = width - 2 - (columns + 1);
  const widths = [...natural];
  const total = () => widths.reduce((a, b) => a + b, 0);
  const kept = new Set(keep ?? [columns - 1]);
  const widest = (columnsToTry: number[], floor: (i: number) => number) => {
    let candidate = -1;
    for (const i of columnsToTry) {
      if (widths[i] > floor(i) && (candidate < 0 || widths[i] > widths[candidate])) candidate = i;
    }
    return candidate;
  };
  const all = Array.from({ length: columns }, (_, i) => i);
  // shrink the widest column that can still shrink, one character at a time; the kept columns only when nothing else can
  while (total() > available) {
    let candidate = widest(all.filter((i) => !kept.has(i)), (i) => minWidths[i] ?? 8);
    if (candidate < 0) candidate = widest([...kept], () => 0);
    if (candidate < 0) break;
    widths[candidate]--;
  }
  if (widths.every((w, i) => w >= natural[i])) return rows;
  return rows.map((row) => row.map((cell, i) => truncate(cell, widths[i])));
}

/** the text of one row, as blessed's listtable lays it out (left aligned) */
function rowText(table: any, row: string[], maxes: number[]): string {
  return row
    .map((cell, i) => {
      const width = maxes[i];
      let text = cell;
      let length = table.strWidth(text);
      while (length < width) {
        text += " ";
        length++;
      }
      while (length > width && text.length) {
        text = text.slice(0, -1);
        length = table.strWidth(text);
      }
      return text;
    })
    .join(" ");
}

/**
 * Show `rows` (the header first) in a blessed listtable, updating the rows in
 * place. `selectIndex` picks the row to select afterwards (a data row index,
 * 0-based, without the header); by default the selection stays where it is.
 */
export function updateListTableRows(table: any, rows: string[][], selectIndex?: number): void {
  const previousSelected: number = table.selected ?? 0;
  const previousBase: number = table.childBase ?? 0;
  table.rows = rows;
  const maxes: number[] | undefined = table._calculateMaxes();
  if (!maxes) return;
  const texts = rows.map((row) => rowText(table, row, maxes));
  table._header.setContent(texts[0]);

  // the listtable keeps an empty item 0 under its header
  const items = ["", ...texts.slice(1)];
  if (table.items.length === items.length) {
    for (let i = 1; i < items.length; i++) {
      if (table.ritems[i] !== items[i]) {
        table.items[i].setContent(items[i]);
        table.ritems[i] = items[i];
      }
    }
  } else {
    table.setItems(items);
    table._header.setFront();
  }

  const last = items.length - 1;
  const target = selectIndex !== undefined ? selectIndex + 1 : previousSelected;
  table.childBase = Math.min(previousBase, Math.max(0, last));
  if (last >= 1) table.select(Math.min(Math.max(1, target), last));
}

/**
 * blessed's ListTable draws the junctions of its columns ("┬") on its top
 * border after the border and its label: they cut through the label text.
 * Draw the label again after them.
 */
export function keepLabelAboveJunctions(table: any): void {
  const render = table.render.bind(table);
  table.render = function () {
    const coords = render();
    if (coords && this._label && !this._label.hidden) this._label.render();
    return coords;
  };
}
