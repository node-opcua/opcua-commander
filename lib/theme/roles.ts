/**
 * The colours of the interface, by what they mean. The views name a role
 * ("{muted-fg}…{/muted-fg}", style: { fg: "title" }), never a colour: the theme
 * gives the role its colour when the screen is drawn (see painter.ts).
 *
 * blessed keeps a cell's colours on 9 bits: 0-255 are the terminal's colours,
 * 0x1ff its default one, and 256-510 are free. A role is one of those numbers,
 * so it goes through blessed untouched, from the tags to the screen buffer.
 */
import blessed from "blessed";

export const ROLES = [
  "text", // normal text; also what a cell without a colour gets
  "title", // titles of panels, sections and popups
  "accent", // something worth a look: this client, a link, a command line
  "key", // a key to press
  "muted", // labels, units, help
  "border",
  "focus", // the border of the panel that has the keyboard
  "popup", // the border of a popup...
  "popupBackground", // ...and what is behind its text, see widget/popup_surface.ts
  "selection", // the background of the selected row...
  "selectionText", // ...and its text
  "selectionDim", // the background of the selected row of a panel without the keyboard
  "ok",
  "warn",
  "alert", // between warn and error: connecting, degraded
  "error",
  "rsa",
  "ecc",
  "track", // scrollbars
  "thumb",
] as const;

export type Role = (typeof ROLES)[number];

const FIRST_ROLE = 256;
/** one colour per namespace, see namespace_colors.ts */
export const FIRST_SERIES = 320;
export const SERIES_LENGTH = 26;

/** blessed's "no colour given" */
export const DEFAULT_COLOR = 0x1ff;

export const roleIndex = (role: Role): number => FIRST_ROLE + ROLES.indexOf(role);

export function roleAt(index: number): Role | undefined {
  return ROLES[index - FIRST_ROLE];
}

const isThemed = (index: number) => index >= FIRST_ROLE && index < DEFAULT_COLOR;

/** the text in the colour of a role, as an escape sequence: for texts where blessed tags are not read */
export const paint = (role: Role, text: string): string => paintIndex(roleIndex(role), text);
export const paintIndex = (index: number, text: string): string => `\x1b[38;5;${index}m${text}\x1b[39m`;

/** teach blessed the names of the roles, in styles and in tags */
function installRoles(): void {
  const { colors, Program } = blessed as any;
  if (colors.__roles) return;
  colors.__roles = true;
  for (const role of ROLES) colors.colorNames[role] = roleIndex(role);

  // a role has no "nearest basic colour": the painter takes care of terminals with few colours
  const reduce = colors.reduce;
  colors.reduce = (color: number, total: number) => (isThemed(color) ? color : reduce(color, total));

  const attr = Program.prototype._attr;
  Program.prototype._attr = function (param: any, val?: boolean) {
    const match = typeof param === "string" && /^(\w+) (fg|bg)$/.exec(param);
    if (match && (ROLES as readonly string[]).includes(match[1])) {
      const ground = match[2] === "fg" ? 38 : 48;
      return val === false ? `\x1b[${ground + 1}m` : `\x1b[${ground};5;${roleIndex(match[1] as Role)}m`;
    }
    return attr.call(this, param, val);
  };
}
installRoles();
