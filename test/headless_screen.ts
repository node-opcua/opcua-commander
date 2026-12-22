/**
 * A blessed screen that renders into memory, for tests.
 *
 * blessed reads the terminal description (terminfo) from the system and, when the
 * system has none (Windows), falls back to its own copy, looked up in
 * `blessed/lib/usr`. The blessed package ships it in `blessed/usr`: the bundled app
 * copies that folder next to the bundle, but tests run blessed from node_modules.
 * Point the fallback at the real folder so the screen opens on every platform.
 */
import path from "path";
import { createRequire } from "module";
import { PassThrough } from "stream";
import blessed from "blessed";

const blessedUsr = path.join(path.dirname(createRequire(import.meta.url).resolve("blessed/package.json")), "usr");

const Tput = (blessed as any).Tput;
Tput.prototype._useXtermInfo = function () {
  return this.injectTerminfo(path.join(blessedUsr, "xterm"));
};
Tput.prototype._useInternalInfo = function (name: string) {
  return this.injectTerminfo(path.join(blessedUsr, path.basename(name)));
};

export function headlessScreen(columns = 120, rows = 40): blessed.Widgets.Screen {
  const output = new PassThrough();
  output.resume(); // nobody reads the escape sequences: do not let them fill the buffer
  return blessed.screen({
    input: new PassThrough() as any,
    output: Object.assign(output, { columns, rows, isTTY: true }) as any,
    terminal: "xterm",
    warnings: false,
    // as the app's screen (lib/view/view.ts): children of a bordered box are not moved inside its border
    autoPadding: false,
    fullUnicode: true,
  } as any);
}
