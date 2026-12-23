/**
 * The Alarms - Conditions panel (key [a]): one row per condition, its state in
 * words, and what can be done to it (acknowledge, confirm, comment).
 */
import blessed, { Widgets } from "blessed";
import "../theme/roles.js";
import { ClientAlarm, NodeId } from "node-opcua-client";
import type { AlarmAction } from "../model/model.js";
import { printable } from "../model/value_format.js";
import { fitColumns, updateListTableRows } from "../widget/listtable_update.js";
import { colorNamespace } from "./namespace_colors.js";

export const ALARM_HEADERS = ["EventType", "Condition", "Source", "Message", "Severity", "State", "Comment"];


/** the state of a condition, read from its event fields */
export interface AlarmState {
  enabled: boolean;
  active: boolean;
  /** the condition can be acknowledged (AcknowledgeableConditionType and subtypes) */
  hasAck: boolean;
  acked: boolean;
  /** the condition can be confirmed (optional ConfirmedState) */
  hasConfirm: boolean;
  confirmed: boolean;
}

function twoState(field: any): boolean | undefined {
  const id = field?.id?.value;
  return typeof id === "boolean" ? id : undefined;
}

export function alarmState(alarm: ClientAlarm): AlarmState {
  const fields = alarm.fields as any;
  const enabled = twoState(fields.enabledState);
  const acked = twoState(fields.ackedState);
  const confirmed = twoState(fields.confirmedState);
  return {
    enabled: enabled !== false,
    active: twoState(fields.activeState) === true,
    hasAck: acked !== undefined,
    acked: acked === true,
    hasConfirm: confirmed !== undefined,
    confirmed: confirmed === true,
  };
}

/** what the user can do to the alarm now */
export function availableAlarmActions(alarm: ClientAlarm): AlarmAction[] {
  const state = alarmState(alarm);
  if (!state.enabled) return [];
  const actions: AlarmAction[] = [];
  if (state.hasAck && !state.acked) actions.push("acknowledge");
  if (state.hasConfirm && state.acked && !state.confirmed) actions.push("confirm");
  actions.push("comment");
  return actions;
}

/** "active · UNACKED", "inactive · acked · UNCONFIRMED", "disabled" — and its colour */
export function alarmStateText(state: AlarmState): { text: string; color: string } {
  if (!state.enabled) return { text: "disabled", color: "muted" };
  const parts = [state.active ? "active" : "inactive"];
  if (state.hasAck) parts.push(state.acked ? "acked" : "UNACKED");
  if (state.hasConfirm && state.acked) parts.push(state.confirmed ? "confirmed" : "UNCONFIRMED");
  const waiting = (state.hasAck && !state.acked) || (state.hasConfirm && state.acked && !state.confirmed);
  const color = state.active && waiting ? "error" : waiting ? "warn" : state.active ? "warn" : "muted";
  return { text: parts.join(" · "), color };
}

/** text of a LocalizedText / Variant field, or "" (never "locale=null text=null") */
function fieldText(field: any): string {
  const value = field?.value;
  if (value === null || value === undefined) return "";
  if (typeof value === "object" && "text" in value) return value.text ?? "";
  return String(value);
}

async function nodeName(value: any, model?: { getBrowseNameMaybe(n: NodeId): Promise<string> }): Promise<string> {
  const nodeId = value instanceof NodeId ? value : value?.value instanceof NodeId ? value.value : undefined;
  if (!nodeId) return value === null || value === undefined ? "" : String(value?.value ?? value);
  return model ? await model.getBrowseNameMaybe(nodeId) : nodeId.toString();
}

/** a cell painter: the text in the colour of the node's namespace */
function nodeColor(value: any): ((text: string) => string) | undefined {
  const nodeId = value instanceof NodeId ? value : value?.value instanceof NodeId ? value.value : undefined;
  return nodeId ? (text: string) => colorNamespace(nodeId.namespace, text) : undefined;
}

const tagColor = (color: string) => (text: string) => `{${color}-fg}${text}{/${color}-fg}`;

/** one row per alarm: plain text cells, and the colour of each cell */
export async function alarmRow(alarm: ClientAlarm, model?: any): Promise<{ cells: string[]; colors: (((text: string) => string) | undefined)[] }> {
  const fields = alarm.fields as any;
  const state = alarmState(alarm);
  const stateText = alarmStateText(state);
  const severity = fields.severity?.value;
  const message = printable(fieldText(fields.message).replace(/\s*[\r\n]+\s*/g, " "));
  const cells = [
    await nodeName(alarm.eventType, model),
    await nodeName(alarm.conditionId, model),
    await nodeName(fields.sourceName, model),
    state.enabled ? message : "-",
    state.enabled && severity !== undefined && severity !== null ? String(severity) : "-",
    stateText.text,
    state.enabled ? printable(fieldText(fields.comment)) : "-",
  ];
  const colors = [nodeColor(alarm.eventType), nodeColor(alarm.conditionId), undefined, undefined, undefined, tagColor(stateText.color), undefined];
  return { cells: cells.map((c) => printable(c)), colors };
}

/**
 * Show the alarms in the panel, one row each, keeping the selected alarm (by
 * ConditionId). Returns the alarms in row order, for the actions on the selected row.
 */
export async function updateAlarmBox(alarms: ClientAlarm[], alarmBox: Widgets.ListTableElement, model?: any, selectedConditionId?: string): Promise<ClientAlarm[]> {
  const rows = await Promise.all(alarms.map((alarm) => alarmRow(alarm, model)));
  const table = alarmBox as any;
  if (table.detached) return alarms;
  // the severity and the state stay whole: they say what to do
  const fitted = fitColumns([ALARM_HEADERS, ...rows.map((r) => r.cells)], (table.width as number) || 120, [10, 10, 10, 20, 8, 12, 10], [4, 5]);
  const tagged = fitted.map((row, r) =>
    row.map((cell, c) => {
      const paint = r > 0 ? rows[r - 1].colors[c] : undefined;
      const text = blessed.escape(cell);
      return paint ? paint(text) : text;
    })
  );
  const index = selectedConditionId ? alarms.findIndex((a) => a.conditionId.toString() === selectedConditionId) : -1;
  updateListTableRows(table, tagged, index >= 0 ? index : undefined);
  table.screen.render();
  return alarms;
}
