/**
 * The References list: one group per ReferenceType (and direction), with the
 * number of references in it, then a row per target with its type definition
 * and its NodeId.
 *
 *   → HasComponent 2
 *      [O] Parameters       ParameterSetType   ns=1;i=1677
 *      [O] MethodSet        BaseObjectType     ns=1;i=1709
 *   → HasProperty 1
 *      [V] Manufacturer     PropertyType       ns=1;i=1735
 */
import blessed from "blessed";
import { NodeClass, NodeId, ReferenceDescription } from "node-opcua-client";
import { printable, truncate } from "../model/value_format.js";
import { colorNamespace } from "./namespace_colors.js";
import { truncateMiddle } from "./namespace_table.js";

export interface ReferenceRow {
  target: string;
  mark: string;
  /** the name of its type; undefined: it has none (a type, a method…) */
  typeDefinition?: string;
  nodeId: NodeId;
}

export interface ReferenceGroup {
  referenceType: string;
  isForward: boolean;
  rows: ReferenceRow[];
}

/** what a node is, then how it is built, then what describes it; the others follow by name */
const FIRST_TYPES = ["HasTypeDefinition", "HasSubtype", "HasModellingRule", "HasComponent", "HasOrderedComponent", "Organizes", "HasProperty"];
const rank = (referenceType: string) => {
  const index = FIRST_TYPES.indexOf(referenceType);
  return index < 0 ? FIRST_TYPES.length : index;
};

const FOLDER_TYPE = "ns=0;i=61";
const MARKS: { [nodeClass: number]: string } = {
  [NodeClass.Object]: "[O]",
  [NodeClass.Variable]: "[V]",
  [NodeClass.Method]: "[M]",
  [NodeClass.ObjectType]: "[OT]",
  [NodeClass.VariableType]: "[VT]",
  [NodeClass.ReferenceType]: "[RT]",
  [NodeClass.DataType]: "[DT]",
  [NodeClass.View]: "[Vw]",
};

/** the groups, sorted by ReferenceType; inside a group, the order of the server is kept (HasOrderedComponent has one) */
export async function groupReferences(references: ReferenceDescription[], nameOf: (nodeId: NodeId) => Promise<string>): Promise<ReferenceGroup[]> {
  // each type is asked for once, however many references share it
  const names = new Map<string, Promise<string>>();
  const name = (nodeId: NodeId) => {
    const key = nodeId.toString();
    if (!names.has(key)) names.set(key, nameOf(nodeId));
    return names.get(key)!;
  };
  const groups = new Map<string, ReferenceGroup>();
  const entries = await Promise.all(
    references.map(async (ref) => {
      const type = ref.typeDefinition && !ref.typeDefinition.isEmpty() ? NodeId.resolveNodeId(ref.typeDefinition) : undefined;
      const [referenceType, typeDefinition] = await Promise.all([name(NodeId.resolveNodeId(ref.referenceTypeId)), type && name(type)]);
      return { ref, referenceType, typeDefinition, isFolder: type?.toString() === FOLDER_TYPE };
    })
  );
  for (const { ref, referenceType, typeDefinition, isFolder } of entries) {
    const key = `${ref.isForward} ${ref.referenceTypeId.toString()}`;
    if (!groups.has(key)) groups.set(key, { referenceType, isForward: ref.isForward, rows: [] });
    groups.get(key)!.rows.push({
      target: ref.browseName.name ?? "",
      mark: isFolder ? "[F]" : MARKS[ref.nodeClass] ?? "[?]",
      typeDefinition,
      nodeId: NodeId.resolveNodeId(ref.nodeId),
    });
  }
  return [...groups.values()].sort(
    (a, b) =>
      rank(a.referenceType) - rank(b.referenceType) || a.referenceType.localeCompare(b.referenceType) || Number(b.isForward) - Number(a.isForward)
  );
}

export interface ReferenceLines {
  header: string;
  lines: string[];
  /** for each line, the node it leads to; undefined for the title of a group */
  nodeIds: (NodeId | undefined)[];
}

const pad = (text: string, width: number) => text + " ".repeat(Math.max(0, width - [...text].length));
const clean = (text: string) => printable(text);
const INDENT = 3;
const MARK = 5; // "[OT] "
const GAP = 2;

/** the lines of the list, in blessed tags, for an inner width; the type definitions go first when it is narrow */
export function referenceLines(groups: ReferenceGroup[], width: number): ReferenceLines {
  const rows = groups.flatMap((g) => g.rows);
  const longest = (texts: string[], atLeast: string, atMost: number) =>
    Math.min(atMost, Math.max(atLeast.length, ...texts.map((t) => [...t].length)));
  const typeOf = (row: ReferenceRow) => clean(row.typeDefinition ?? "—");
  const natural = longest(rows.map((r) => clean(r.target)), "Target", 200);
  const idWidth = longest(rows.map((r) => r.nodeId.toString()), "NodeId", Math.max(12, Math.floor(width * 0.3)));
  let typeWidth = longest(rows.map(typeOf), "Type Definition", Math.max(15, Math.floor(width * 0.3)));
  const room = () => width - INDENT - MARK - GAP - idWidth - (typeWidth ? typeWidth + GAP : 0);
  if (room() < 16) typeWidth = 0;
  const targetWidth = Math.max(8, Math.min(natural, room()));

  const gap = " ".repeat(GAP);
  const line = (target: string, type: string, id: string) => target + gap + (typeWidth ? type + gap : "") + id;
  const header = `{muted-fg}${" ".repeat(INDENT)}${line(pad("Target", MARK + targetWidth), pad("Type Definition", typeWidth), "NodeId")}{/muted-fg}`;

  const lines: string[] = [];
  const nodeIds: (NodeId | undefined)[] = [];
  for (const group of groups) {
    lines.push(
      `{accent-fg}${group.isForward ? "→" : "←"}{/accent-fg} {bold}{title-fg}${blessed.escape(clean(group.referenceType))}{/title-fg}{/bold} {muted-fg}${group.rows.length}{/muted-fg}`
    );
    nodeIds.push(undefined);
    for (const row of group.rows) {
      const target = blessed.escape(pad(truncate(clean(row.target), targetWidth), targetWidth));
      const type = blessed.escape(pad(truncate(typeOf(row), typeWidth), typeWidth));
      const id = blessed.escape(truncateMiddle(clean(row.nodeId.toString()), idWidth));
      lines.push(
        " ".repeat(INDENT) +
          line(colorNamespace(row.nodeId.namespace, pad(row.mark, MARK) + target), type, `{muted-fg}${id}{/muted-fg}`)
      );
      nodeIds.push(row.nodeId);
    }
  }
  return { header, lines, nodeIds };
}

/** the line the cursor lands on: the titles of the groups are stepped over, in the direction of the move */
export function landingLine(nodeIds: ReferenceLines["nodeIds"], index: number, from: number): number {
  const last = nodeIds.length - 1;
  const wanted = Math.max(0, Math.min(last, index));
  const step = wanted < from ? -1 : 1;
  for (const direction of [step, -step]) {
    for (let i = wanted; i >= 0 && i <= last; i += direction) if (nodeIds[i]) return i;
  }
  return wanted;
}
