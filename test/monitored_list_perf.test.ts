process.env.TERM = "ansi";
import { describe, it, expect, afterEach } from "vitest";
import blessed from "blessed";

import { fitColumns, updateListTableRows } from "../lib/widget/listtable_update.js";
import { flushLog, initLogger, MAX_LOG_LINES, setLogWindow } from "../lib/logger.js";
import { headlessScreen } from "./headless_screen.js";

const header = ["Name", "NodeId", "Value", "Range"];
const makeRows = (n: number, tick: number) =>
  Array.from({ length: n }, (_, i) => [`Item${i}`, `ns=1;s=Item${i}`, `${(i * tick) % 997}.000 °C`, ""]);

function makeTable(screen: blessed.Widgets.Screen) {
  return blessed.listtable({ parent: screen, top: 0, left: 0, width: 100, height: 20, keys: true, border: "line", tags: true, noCellBorders: true, align: "left" } as any);
}

describe("Monitored Items list with many items", () => {
  it("fits the columns in the panel, shrinking the widest first and keeping the last one", () => {
    const rows = [header, ["Scalar_Simulation.Boolean", "ns=16;s=Scalar_Simulation_Boolean", "false", " ▕██  ▏  0 … 10"]];
    const fitted = fitColumns(rows, 60, [12, 12, 16]);
    expect(fitted[1][3]).toBe(" ▕██  ▏  0 … 10"); // the range is kept whole
    const widths = [0, 1, 2, 3].map((i) => Math.max(...fitted.map((r) => [...r[i]].length)));
    expect(widths.reduce((a, b) => a + b, 0) + 2 + 5).toBeLessThanOrEqual(60);
    expect(fitted[1][1].endsWith("…")).toBe(true);
    expect(fitColumns(rows, 200)).toBe(rows); // fits: untouched
  });

  it("updates rows in place, keeping the row elements, the selection and the scroll", () => {
    const screen = headlessScreen();
    const table = makeTable(screen) as any;
    updateListTableRows(table, [header, ...makeRows(100, 1)]);
    const elements = [...table.items];
    table.select(60);
    const base = table.childBase;
    expect(base).toBeGreaterThan(0);

    updateListTableRows(table, [header, ...makeRows(100, 2)]);
    expect(table.items).toEqual(elements); // no element re-created
    expect(table.selected).toBe(60);
    expect(table.childBase).toBe(base);
    expect(table.ritems[60]).toMatch(/^Item59 /);

    // a row removed above: the caller pins the selection to the same item
    updateListTableRows(table, [header, ...makeRows(100, 2).filter((r) => r[0] !== "Item3")], 58);
    expect(table.ritems[table.selected]).toMatch(/^Item59 /);
    screen.destroy();
  });

  it("stays fast: 300 items changing 20 times costs far less than re-creating the rows", () => {
    const screen = headlessScreen();
    const inPlaceTable = makeTable(screen) as any;
    const recreatedTable = makeTable(screen) as any;
    updateListTableRows(inPlaceTable, [header, ...makeRows(300, 0)]);
    recreatedTable.setRows([header, ...makeRows(300, 0)]);

    // the update itself, timed without the render (the same work either way);
    // both ways in turn, three rounds, the best of each: a busy CI runner only slows a round down
    const time = (update: (t: number) => void) => {
      const started = performance.now();
      for (let t = 1; t <= 20; t++) update(t);
      const elapsed = performance.now() - started;
      screen.render();
      return elapsed;
    };
    let inPlace = Infinity;
    let recreate = Infinity;
    for (let round = 0; round < 3; round++) {
      inPlace = Math.min(inPlace, time((t) => updateListTableRows(inPlaceTable, [header, ...makeRows(300, t + round * 20)])));
      recreate = Math.min(recreate, time((t) => recreatedTable.setRows([header, ...makeRows(300, t + round * 20)])));
    }
    expect(inPlace).toBeLessThan(recreate);
    screen.destroy();
  }, 60_000); // only the comparison counts: a slow CI runner can need more than the default 5 s in all
});

describe("Info log", () => {
  const original = console.log;
  afterEach(() => {
    setLogWindow(null);
    console.log = original;
  });

  it("writes lines in batches and keeps the last MAX_LOG_LINES only", () => {
    const screen = headlessScreen();
    const log = blessed.list({ parent: screen, top: 0, left: 0, width: 80, height: 10, keys: true }) as any;
    let renders = 0;
    const render = screen.render.bind(screen);
    screen.render = () => {
      renders++;
      render();
    };
    initLogger();
    setLogWindow(log);
    for (let i = 0; i < MAX_LOG_LINES + 500; i++) console.log("line " + i);
    expect(log.items.length).toBe(0); // queued, not written one by one
    flushLog();
    expect(renders).toBe(1);
    expect(log.items.length).toBe(MAX_LOG_LINES);
    expect(log.ritems.at(-1)).toBe(`line ${MAX_LOG_LINES + 499}`);
    expect(log.selected).toBe(MAX_LOG_LINES - 1); // follows the end

    // the user scrolled up to read: new lines do not move the selection
    log.select(10);
    const reading = log.ritems[10];
    console.log("one more");
    flushLog();
    expect(log.items.length).toBe(MAX_LOG_LINES);
    expect(log.ritems[log.selected]).toBe(reading); // still on the line being read, even as the oldest line goes
    screen.destroy();
  });
});
