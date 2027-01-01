process.env.TERM = "ansi";
import { describe, it, expect } from "vitest";
import blessed from "blessed";
import { DataType, DataValue, resolveNodeId, Variant } from "node-opcua-client";
import { NamespaceTable } from "../lib/view/namespace_table.js";
import { ValueInspector } from "../lib/view/value_inspector.js";
import { ChoicePrompt } from "../lib/view/choice_prompt.js";
import { TextPrompt } from "../lib/view/text_prompt.js";
import { DEFAULT_COLOR, roleIndex } from "../lib/theme/roles.js";
import { keepLabelAboveJunctions } from "../lib/widget/listtable_update.js";
import { asPopup } from "../lib/widget/popup_surface.js";
import { headlessScreen } from "./headless_screen.js";

/**
 * The app's screen does not move the children of a bordered box inside the
 * border (autoPadding: false): a child at top: 0 draws over the frame. Check
 * that every cell of each popup's frame is still a border character.
 */
function frameProblems(screen: any, element: any): string[] {
  screen.render();
  const lines: string[] = screen.lines.map((l: any[]) => l.map((c: any) => c[1]).join(""));
  const { xi, xl, yi, yl } = element.lpos;
  const problems: string[] = [];
  const top = lines[yi].slice(xi, xl);
  const bottom = lines[yl - 1].slice(xi, xl);
  if (!/^┌[─ \S]*┐$/.test(top) || !top.startsWith("┌─")) problems.push(`top: ${top}`);
  if (!/^└─+┘$/.test(bottom)) problems.push(`bottom: ${bottom}`);
  for (let y = yi + 1; y < yl - 1; y++) {
    if (lines[y][xi] !== "│") problems.push(`left ${y}: ${lines[y][xi]}`);
    if (lines[y][xl - 1] !== "│") problems.push(`right ${y}: ${lines[y][xl - 1]}`);
  }
  return problems;
}

describe("popups keep their frame on the app's screen", () => {
  it("namespace table", async () => {
    const screen = headlessScreen(100, 30);
    const table = new NamespaceTable(screen, async () => [{ index: 0, uri: "http://opcfoundation.org/UA/" }, { index: 1, uri: "urn:x" }], () => {});
    await table.open();
    expect(frameProblems(screen, (table as any).container)).toEqual([]);
    screen.destroy();
  });

  it("value inspector", () => {
    const screen = headlessScreen(100, 30);
    const inspector = new ValueInspector(screen, { on() {}, removeListener() {} } as any);
    inspector.open({
      nodeId: resolveNodeId("ns=1;i=1"),
      displayName: "Blob",
      lastDataValue: new DataValue({ value: new Variant({ dataType: DataType.ByteString, value: Buffer.from("hello world") }) }),
    } as any);
    expect(frameProblems(screen, (inspector as any).container)).toEqual([]);
    screen.destroy();
  });

  it("choice and text prompts", () => {
    const screen = headlessScreen(100, 30);
    const choice = new ChoicePrompt(screen);
    choice.open("Alarm", ["line"], [{ key: "escape", label: "close" }]);
    expect(frameProblems(screen, (choice as any).container)).toEqual([]);
    choice.close();
    const text = new TextPrompt(screen);
    text.open({ title: "Comment", label: "Comment", onSubmit: () => {} });
    expect(frameProblems(screen, (text as any).container)).toEqual([]);
    screen.destroy();
  });
});

describe("popups have a background of their own", () => {
  const SURFACE = roleIndex("popupBackground");
  const backgrounds = (screen: any, { xi, xl, yi, yl }: any) =>
    new Set<number>(screen.lines.slice(yi, yl).flatMap((l: any[]) => l.slice(xi, xl).map((c: any) => c[0] & 0x1ff)));

  it("on every cell, frame and title included, except the selected row; and nowhere else", async () => {
    const screen = headlessScreen(100, 30) as any;
    const table = new NamespaceTable(screen, async () => [{ index: 0, uri: "http://opcfoundation.org/UA/" }, { index: 1, uri: "urn:x" }], () => {});
    await table.open();
    screen.render();
    expect(backgrounds(screen, (table as any).container.lpos)).toEqual(new Set([SURFACE, roleIndex("selection")]));
    expect(backgrounds(screen, { xi: 0, xl: 100, yi: 0, yl: 1 })).toEqual(new Set([DEFAULT_COLOR]));
    screen.destroy();
  });

  it("on the lines that a table draws by itself, like the alarms", () => {
    const screen = headlessScreen(60, 12) as any;
    const table = blessed.listtable({ parent: screen, top: 1, left: 1, width: 50, height: 8, label: " Title ", border: "line", style: { border: { fg: "border" } }, data: [["A", "B"], ["1", "2"]] } as any) as any;
    keepLabelAboveJunctions(table);
    asPopup(table);
    screen.render();
    expect(backgrounds(screen, table.lpos)).toEqual(new Set([SURFACE]));
    table.hide();
    screen.render();
    expect(backgrounds(screen, { xi: 0, xl: 60, yi: 0, yl: 12 })).toEqual(new Set([DEFAULT_COLOR]));
    screen.destroy();
  });
});
