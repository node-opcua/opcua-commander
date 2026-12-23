import { NodeClass, NodeId, ReferenceDescription, resolveNodeId } from "node-opcua-client";
import { describe, expect, it } from "vitest";
import { Model } from "../lib/model/model.js";
import { View } from "../lib/view/view.js";
import { headlessScreen } from "./headless_screen.js";
import { screenText } from "../scripts/screenshots/screen_svg.js";
import { groupReferences, landingLine, referenceLines } from "../lib/view/reference_groups.js";

const NAMES: { [nodeId: string]: string } = {};
["HasTypeDefinition", "HasComponent", "HasProperty", "HasCondition", "HasEventSource", "BaseObjectType", "PropertyType", "FolderType"].forEach(
  (name) => (NAMES[resolveNodeId(name).toString()] = name)
);
const reference = (referenceType: string, target: string, nodeId: string, options: { type?: string; nodeClass?: NodeClass; isForward?: boolean } = {}) =>
  new ReferenceDescription({
    referenceTypeId: resolveNodeId(referenceType),
    isForward: options.isForward ?? true,
    nodeId: resolveNodeId(nodeId) as any,
    browseName: { name: target },
    nodeClass: options.nodeClass ?? NodeClass.Object,
    typeDefinition: (options.type ? resolveNodeId(options.type) : NodeId.nullNodeId) as any,
  });

const machine = [
  reference("HasProperty", "Manufacturer", "ns=1;i=1735", { type: "PropertyType", nodeClass: NodeClass.Variable }),
  reference("HasCondition", "FailureAlarm", "ns=1;i=1875", { type: "BaseObjectType" }),
  reference("HasComponent", "Parameters", "ns=1;i=1677", { type: "BaseObjectType" }),
  reference("HasComponent", "DeviceSet", "ns=2;i=5001", { type: "BaseObjectType", isForward: false }),
  reference("HasComponent", "MethodSet", "ns=1;i=1709", { type: "FolderType" }),
  reference("HasTypeDefinition", "CoffeeMachine{Type}", "ns=17;i=1008", { nodeClass: NodeClass.ObjectType }),
];
const plain = (line: string) =>
  // eslint-disable-next-line no-control-regex
  line.replace(/\x1b\[[\d;]*m/g, "").replace(/\{open\}/g, "<").replace(/\{close\}/g, ">").replace(/\{[^}]*\}/g, "");

describe("references by ReferenceType", () => {
  it("groups them by ReferenceType, then direction, and keeps the order of the server in a group", async () => {
    const asked: string[] = [];
    const groups = await groupReferences(machine, async (id) => (asked.push(id.toString()), NAMES[id.toString()] ?? id.toString()));
    expect(groups.map((g) => `${g.isForward ? "→" : "←"} ${g.referenceType}: ${g.rows.map((r) => r.target).join(", ")}`)).toEqual([
      "→ HasTypeDefinition: CoffeeMachine{Type}",
      "→ HasComponent: Parameters, MethodSet",
      "← HasComponent: DeviceSet",
      "→ HasProperty: Manufacturer",
      "→ HasCondition: FailureAlarm",
    ]);
    expect(asked.length).toBe(new Set(asked).size); // one question per type
  });

  it("lays out the columns, and drops the type definitions when it is narrow", async () => {
    const groups = await groupReferences(machine, async (id) => NAMES[id.toString()] ?? id.toString());
    const wide = referenceLines(groups, 80);
    expect(plain(wide.header)).toMatch(/^\s+Target\s+Type Definition\s+NodeId$/);
    const lines = wide.lines.map(plain);
    expect(lines[0]).toBe("→ HasTypeDefinition 1");
    expect(lines[1]).toMatch(/^ {3}\[OT\] CoffeeMachine<Type>\s+—\s+ns=17;i=1008$/);
    expect(lines[2]).toBe("→ HasComponent 2");
    expect(lines[4]).toMatch(/\[F\] {2}MethodSet\s+FolderType\s+ns=1;i=1709$/);
    // the column titles stand above their columns
    const column = (title: string) => plain(wide.header).indexOf(title);
    expect(lines[3].indexOf("BaseObjectType")).toBe(column("Type Definition"));
    expect(lines[3].indexOf("ns=1;i=1677")).toBe(column("NodeId"));

    const narrow = referenceLines(groups, 45);
    expect(plain(narrow.header)).not.toContain("Type Definition");
    for (const width of [80, 60, 45, 30]) {
      const { lines, header } = referenceLines(groups, width);
      for (const line of [header, ...lines]) expect([...plain(line)].length, `${width}: ${plain(line)}`).toBeLessThanOrEqual(width);
    }
  });

  it("the cursor steps over the titles of the groups", async () => {
    const id = resolveNodeId("i=1");
    const lines = [undefined, id, undefined, id, id];
    expect(landingLine(lines, 0, 0)).toBe(1); // starts on the first reference
    expect(landingLine(lines, 2, 1)).toBe(3); // down
    expect(landingLine(lines, 2, 3)).toBe(1); // up
    expect(landingLine(lines, 0, 1)).toBe(1); // nothing above
    expect(landingLine(lines, 99, 3)).toBe(4);
    expect(landingLine([], 0, 0)).toBe(0);
  });
});

describe("the References list", () => {
  it("moves over the references only, filters them, and goes to the one under the cursor", async () => {
    const model = new Model();
    model.browseReferences = async () => machine;
    model.getBrowseNameMaybe = async (id) => NAMES[id.toString()] ?? id.toString();
    const screen = headlessScreen(140, 40);
    const view = new View(model, screen) as any;
    const node = { nodeId: resolveNodeId("ns=1;i=1000") };
    view.tree.getSelectedItem = () => ({ node });
    const jumps: string[] = [];
    view._jumpToNode = (id: NodeId) => jumps.push(id.toString());
    const press = (name: string) => screen.program.emit("keypress", name.length === 1 ? name : undefined, { name, full: name, sequence: name, ctrl: false, meta: false, shift: false });
    const shown = () => (screen.render(), screenText(screen));
    const settle = () => new Promise((r) => setTimeout(r, 20));

    view.tree.focus();
    press("r"); // before any move in the tree: filled all the same
    await settle();
    expect(shown()).toMatch(/References 6 /);
    expect(shown()).toContain("Type Definition");
    const list = view.referenceList;
    expect(list.selected).toBe(1);
    const visited = [];
    for (let i = 0; i < 6; i++) {
      visited.push(list.selected);
      press("down");
    }
    expect(visited).toEqual([1, 3, 4, 6, 8, 10]); // 0, 2, 5, 7, 9 are titles
    for (let i = 0; i < 6; i++) press("up");
    expect(list.selected).toBe(1);
    expect(shown()).toContain("→ HasTypeDefinition 1"); // the first title is back in view

    press("down");
    press("enter");
    expect(jumps).toEqual(["ns=1;i=1677"]);

    press("b");
    await settle();
    expect(shown()).toMatch(/References 1 ← backward/);
    expect(shown()).toContain("← HasComponent 1");
    press("a");
    await settle();
    expect(shown()).toMatch(/References 6 /);
    expect(view.alarmBox?.visible ?? false).toBe(false); // here "a" is "all", not the alarms

    press("r");
    expect(shown()).not.toContain("Type Definition");
    screen.destroy();
  });
});
