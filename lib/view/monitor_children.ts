/**
 * [m] on an object: offer to monitor its variables, instead of failing to
 * monitor the object itself (an object has no value).
 */
import blessed from "blessed";
import type { NodeId } from "node-opcua-client";
import type { ChildVariable, Model } from "../model/model.js";
import type { ChoicePrompt } from "./choice_prompt.js";

export const MONITOR_LIMIT = 300;

type ModelForChildren = Pick<Model, "findChildVariables" | "monitorVariables">;

function plural(n: number, word: string): string {
  return `${n} ${word}${n === 1 ? "" : "s"}`;
}

/** look for the variables below `node` and ask which ones to monitor */
export async function offerMonitorChildren(
  model: ModelForChildren,
  prompt: ChoicePrompt,
  node: { nodeId: NodeId; displayName?: string }
): Promise<void> {
  const name = String(node.displayName ?? node.nodeId.toString());
  const [own, all] = await Promise.all([
    model.findChildVariables(node.nodeId, { limit: MONITOR_LIMIT }),
    model.findChildVariables(node.nodeId, { deep: true, limit: MONITOR_LIMIT }),
  ]);
  if (all.variables.length === 0) {
    console.log(`${name} has no variables to monitor`);
    return;
  }
  const monitor = (variables: ChildVariable[], truncated: boolean) => async () => {
    const added = await model.monitorVariables(variables);
    const skipped = variables.length - added;
    console.log(
      `monitoring ${plural(added, "more variable")} of ${name}` +
        (skipped ? ` (${skipped} already monitored or not readable)` : "") +
        (truncated ? ` - stopped at ${MONITOR_LIMIT}` : "")
    );
  };
  const count = (r: { variables: ChildVariable[]; truncated: boolean }) => (r.truncated ? `${MONITOR_LIMIT}+` : String(r.variables.length));

  const choices = [];
  if (own.variables.length) {
    choices.push({ key: "y", label: `its ${count(own)} variable${own.variables.length === 1 ? "" : "s"}`, run: monitor(own.variables, own.truncated) });
  }
  if (all.variables.length > own.variables.length) {
    choices.push({ key: "a", label: `${count(all)} with sub-objects`, run: monitor(all.variables, all.truncated) });
  }
  choices.push({ key: "n", label: "cancel" });

  const preview = (own.variables.length ? own.variables : all.variables).slice(0, 6).map((v) => v.displayName);
  const more = (own.variables.length ? own.variables : all.variables).length - preview.length;
  prompt.open("Monitor", [
    `{bold}${blessed.escape(name)}{/bold} is an object: it has no value of its own. Monitor its variables?`,
    `{muted-fg}${blessed.escape(preview.join(", "))}${more > 0 ? `, … ${more} more` : ""}{/muted-fg}`,
  ], choices);
}
