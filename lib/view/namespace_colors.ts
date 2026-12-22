/**
 * One colour per namespace, the same in the tree, the References panel, the
 * Alarms panel and the namespace table ([n]).
 *
 * The first 13 are the terminal's basic colours (as before), then 13 more from
 * the 256-colour palette, so a server with up to 26 namespaces shows each in
 * its own colour. blessed reads the 256-colour escapes and falls back to the
 * nearest basic colour on terminals that have fewer colours.
 */

/** xterm-256 colour indices, by namespace index */
export const NAMESPACE_PALETTE = [
  7, // white
  6, // cyan
  2, // green
  3, // yellow
  5, // magenta
  4, // blue
  1, // red
  14, // bright cyan
  10, // bright green
  11, // bright yellow
  13, // bright magenta
  12, // bright blue
  9, // bright red
  208, // orange
  141, // lavender
  37, // teal
  217, // pink
  180, // tan
  75, // sky blue
  166, // dark orange
  99, // violet
  150, // olive
  174, // rose
  44, // turquoise
  222, // gold
  105, // periwinkle
];

export function namespaceColor(namespaceIndex: number): number {
  return NAMESPACE_PALETTE[Math.abs(namespaceIndex) % NAMESPACE_PALETTE.length];
}

/** the text in the colour of its namespace (an escape sequence: works with and without blessed tags) */
export function colorNamespace(namespaceIndex: number, text: string): string {
  return `\x1b[38;5;${namespaceColor(namespaceIndex)}m${text}\x1b[39m`;
}

/** the first namespace that has the same colour, when the palette is shorter than the namespace table */
export function sharesColorWith(namespaceIndex: number): number | undefined {
  return namespaceIndex >= NAMESPACE_PALETTE.length ? namespaceIndex % NAMESPACE_PALETTE.length : undefined;
}
