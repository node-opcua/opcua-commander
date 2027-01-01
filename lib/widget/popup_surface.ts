/**
 * The background of popups: a shade of their own, so that they stand out from
 * the panels behind them.
 *
 * It is painted on the cells of the popup once it is drawn, rather than given to
 * each of its elements: its label, its lists, its borders and its tagged texts
 * all get it, and whatever has a background already (the selection) keeps it.
 */
import blessed from "blessed";
import { DEFAULT_COLOR, roleIndex } from "../theme/roles.js";

const SURFACE = roleIndex("popupBackground");

/** make `element` a popup; returns it. After anything else that changes how it renders */
export function asPopup<T extends blessed.Widgets.BlessedElement>(element: T): T {
  const popup = element as any;
  const render = popup.render;
  popup.render = function () {
    const coords = render.call(this);
    if (coords) paintSurface(this.screen.lines, coords);
    return coords;
  };
  return element;
}

function paintSurface(lines: any[], { xi, xl, yi, yl }: { xi: number; xl: number; yi: number; yl: number }): void {
  for (let y = Math.max(0, yi); y < yl && y < lines.length; y++) {
    const line = lines[y];
    for (let x = Math.max(0, xi); x < xl && x < line.length; x++) {
      const cell = line[x];
      if ((cell[0] & 0x1ff) !== DEFAULT_COLOR) continue;
      cell[0] = (cell[0] & ~0x1ff) | SURFACE;
      line.dirty = true;
    }
  }
}
