/**
 * One colour per namespace, the same in the tree, the References panel, the
 * Alarms panel and the namespace table ([n]). The theme gives the 26 colours
 * (see buildTheme): namespace 0 is plain text, the next ones its hues, then
 * the shades between them.
 */
import { FIRST_SERIES, paintIndex, SERIES_LENGTH } from "../theme/roles.js";

/** the colour of a namespace, as a number blessed carries to the painter */
export function namespaceColor(namespaceIndex: number): number {
  return FIRST_SERIES + (Math.abs(namespaceIndex) % SERIES_LENGTH);
}

/** the text in the colour of its namespace (an escape sequence: works with and without blessed tags) */
export function colorNamespace(namespaceIndex: number, text: string): string {
  return paintIndex(namespaceColor(namespaceIndex), text);
}

/** the first namespace that has the same colour, when the palette is shorter than the namespace table */
export function sharesColorWith(namespaceIndex: number): number | undefined {
  return namespaceIndex >= SERIES_LENGTH ? namespaceIndex % SERIES_LENGTH : undefined;
}
