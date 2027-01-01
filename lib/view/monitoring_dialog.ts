/**
 * The settings of a monitored item ([p] in the Monitored Items list): its
 * parameters under their OPC UA names, what the server really uses, and a way
 * to change them while it is monitored.
 */
import blessed from "blessed";
import { asPopup } from "../widget/popup_surface.js";
import "../theme/roles.js";
import { DataChangeTrigger, DeadbandType, MonitoringMode } from "node-opcua-client";
import type { Model } from "../model/model.js";
import { formatInterval, MonitoredItemDetails, MonitoringSettings } from "../model/monitoring_settings.js";

type NumberField = "samplingInterval" | "queueSize" | "deadbandValue";
type ChoiceField = "discardOldest" | "monitoringMode" | "trigger" | "deadbandType";
type Field = NumberField | ChoiceField;

const LABELS: Record<Field, string> = {
  samplingInterval: "SamplingInterval",
  queueSize: "QueueSize",
  discardOldest: "DiscardOldest",
  monitoringMode: "MonitoringMode",
  trigger: "Trigger",
  deadbandType: "DeadbandType",
  deadbandValue: "DeadbandValue",
};

const CHOICES: Record<ChoiceField, { value: any; label: string; hint: string }[]> = {
  discardOldest: [
    { value: true, label: "true", hint: "when the queue is full, the oldest value is lost" },
    { value: false, label: "false", hint: "when the queue is full, the last value is replaced by the new one" },
  ],
  monitoringMode: [
    { value: MonitoringMode.Reporting, label: "Reporting", hint: "sampled, and the changes are sent" },
    { value: MonitoringMode.Sampling, label: "Sampling", hint: "sampled and queued, but nothing is sent" },
    { value: MonitoringMode.Disabled, label: "Disabled", hint: "neither sampled nor sent" },
  ],
  trigger: [
    { value: DataChangeTrigger.Status, label: "Status", hint: "report when the status changes" },
    { value: DataChangeTrigger.StatusValue, label: "StatusValue", hint: "report when the status or the value changes" },
    { value: DataChangeTrigger.StatusValueTimestamp, label: "StatusValueTimestamp", hint: "report when the status, the value or the source timestamp changes" },
  ],
  deadbandType: [
    { value: DeadbandType.None, label: "None", hint: "report every change of the value" },
    { value: DeadbandType.Absolute, label: "Absolute", hint: "report changes larger than DeadbandValue" },
    { value: DeadbandType.Percent, label: "Percent", hint: "report changes larger than DeadbandValue % of the EURange" },
  ],
};

const isChoice = (field: Field): field is ChoiceField => field in CHOICES;

/** a number typed in a field, or what is wrong with it */
export function parseSetting(field: NumberField, text: string, deadbandType: DeadbandType): { value: number } | { error: string } {
  const typed = text.trim().replace(",", ".");
  const match = /^([+-]?\d*\.?\d+(?:e[+-]?\d+)?)\s*(ms|s)?$/i.exec(typed);
  const unit = match?.[2]?.toLowerCase();
  if (!match || (unit && field !== "samplingInterval")) return { error: field === "samplingInterval" ? "a number of ms, as 250 or 2s" : "a number" };
  const value = Number(match[1]) * (unit === "s" ? 1000 : 1);
  if (!Number.isFinite(value)) return { error: "a number" };
  if (field === "samplingInterval") return value >= 0 || value === -1 ? { value } : { error: "0 or more, or -1 for the publishing interval" };
  if (field === "queueSize") return Number.isInteger(value) && value >= 0 && value <= 0xffffffff ? { value } : { error: "a whole number, 0 or more" };
  if (value < 0) return { error: "0 or more" };
  if (deadbandType === DeadbandType.Percent && value > 100) return { error: "a percentage, 0 to 100" };
  return { value };
}

type State = { kind: "idle" } | { kind: "sending" } | { kind: "done" } | { kind: "refused"; reason: string };

export class MonitoringDialog {
  private container?: blessed.Widgets.BoxElement;
  private previousFocus?: blessed.Widgets.BlessedElement;
  private details!: MonitoredItemDetails;
  private settings!: MonitoringSettings;
  private texts!: Record<NumberField, string>;
  private minimum?: number;
  private current: Field = "samplingInterval";
  /** the field was just entered: the first key typed replaces its text */
  private fresh = true;
  private state: State = { kind: "idle" };

  constructor(private screen: blessed.Widgets.Screen, private model: Model) {}

  public get isOpen(): boolean {
    return !!this.container;
  }

  public open(nodeId: string): void {
    const details = this.model.monitoredItemDetails(nodeId);
    if (this.container || !details) return;
    this.previousFocus = this.screen.focused as blessed.Widgets.BlessedElement;
    this.show(details);
    this.minimum = undefined;
    this.current = "samplingInterval";
    this.fresh = true;
    this.state = { kind: "idle" };
    this.container = asPopup(blessed.box({
      parent: this.screen,
      top: "center",
      left: "center",
      width: Math.min(84, ((this.screen.width as number) || 84) - 4),
      height: 16,
      border: "line",
      tags: true,
      label: ` {bold}{title-fg}Monitored item{/title-fg} ${blessed.escape(details.name)}{/bold} `,
      style: { border: { fg: "popup" } },
    }));
    // the dialog reads every key while it is open: the menu, Tab and q must not act behind it
    this.screen.grabKeys = true;
    this.container.on("keypress", (ch: string, key: blessed.Widgets.Events.IKeyEventArg) => this.onKey(ch, key));
    this.container.focus();
    this.draw();
    void this.model.readMinimumSamplingInterval(nodeId).then((minimum) => {
      if (this.details.nodeId !== nodeId) return;
      this.minimum = minimum;
      this.draw();
    });
  }

  public close(): void {
    if (!this.container) return;
    this.screen.grabKeys = false;
    this.container.destroy();
    this.container = undefined;
    this.previousFocus?.focus();
    this.screen.render();
  }

  private show(details: MonitoredItemDetails): void {
    this.details = details;
    this.settings = { ...details.settings };
    this.texts = {
      samplingInterval: String(details.settings.samplingInterval),
      queueSize: String(details.settings.queueSize),
      deadbandValue: String(details.settings.deadbandValue),
    };
  }

  /** DeadbandValue means something only with a deadband */
  private fields(): Field[] {
    const fields: Field[] = ["samplingInterval", "queueSize", "discardOldest", "monitoringMode", "trigger", "deadbandType"];
    return this.settings.deadbandType === DeadbandType.None ? fields : [...fields, "deadbandValue"];
  }

  private parsed(field: NumberField) {
    return parseSetting(field, this.texts[field], this.settings.deadbandType);
  }

  private onKey(ch: string, key: blessed.Widgets.Events.IKeyEventArg): void {
    if (key.name === "escape") return this.close();
    if (this.state.kind === "sending") return;
    const fields = this.fields();
    const move = (step: number) => {
      this.current = fields[(fields.indexOf(this.current) + step + fields.length) % fields.length];
      this.fresh = true;
    };
    const cycle = (step: number) => {
      if (!isChoice(this.current)) return;
      const choices = CHOICES[this.current];
      const index = choices.findIndex((c) => c.value === this.settings[this.current]);
      (this.settings as any)[this.current] = choices[(index + step + choices.length) % choices.length].value;
      this.state = { kind: "idle" };
    };
    switch (key.full) {
      case "tab":
      case "down":
        move(1);
        break;
      case "S-tab":
      case "up":
        move(-1);
        break;
      case "right":
      case "space":
        cycle(1);
        break;
      case "left":
        cycle(-1);
        break;
      // one Enter press arrives as "return" and "enter": react to "enter" only, or it is sent twice
      case "enter":
        void this.apply();
        return;
      default: {
        if (isChoice(this.current)) return;
        const field = this.current;
        if (key.full === "backspace") this.texts[field] = this.texts[field].slice(0, -1);
        else if (key.full === "C-u") this.texts[field] = "";
        // eslint-disable-next-line no-control-regex
        else if (ch && !key.ctrl && !key.meta && !/^[\x00-\x1f\x7f]$/.test(ch)) this.texts[field] = (this.fresh ? "" : this.texts[field]) + ch;
        else return;
        this.fresh = false;
        this.state = { kind: "idle" };
      }
    }
    this.draw();
  }

  private async apply(): Promise<void> {
    const settings = { ...this.settings };
    for (const field of this.fields()) {
      if (isChoice(field)) continue;
      const result = this.parsed(field);
      if ("error" in result) {
        this.current = field;
        this.draw();
        return;
      }
      settings[field] = result.value;
    }
    this.state = { kind: "sending" };
    this.draw();
    const result = await this.model.modifyMonitoredItem(this.details.nodeId, settings);
    if (result.ok) {
      this.show(result.details);
      this.fresh = true;
      this.state = { kind: "done" };
    } else {
      // part of it may have been accepted: show what is in use, keep what was typed
      this.details = this.model.monitoredItemDetails(this.details.nodeId) ?? this.details;
      this.state = { kind: "refused", reason: result.reason };
    }
    this.draw();
  }

  /** what the server uses for a field; revised: not what was asked */
  private inUse(field: Field): { text: string; revised: boolean } {
    const { settings, revised, unit } = this.details;
    if (field === "samplingInterval") {
      return { text: formatInterval(revised.samplingInterval), revised: revised.samplingInterval !== settings.samplingInterval };
    }
    if (field === "queueSize") return { text: String(revised.queueSize), revised: revised.queueSize !== settings.queueSize };
    if (field === "deadbandValue") {
      if (settings.deadbandType === DeadbandType.None) return { text: "—", revised: false };
      return { text: `${settings.deadbandValue}${settings.deadbandType === DeadbandType.Percent ? " %" : unit ? " " + unit : ""}`, revised: false };
    }
    return { text: CHOICES[field].find((c) => c.value === settings[field])!.label, revised: false };
  }

  private hint(): string {
    const field = this.current;
    if (isChoice(field)) return CHOICES[field].find((c) => c.value === this.settings[field])!.hint;
    if (field === "samplingInterval") {
      const minimum = this.minimum === undefined ? "" : this.minimum === 0 ? " · the server watches this value continuously" : ` · the server samples it every ${formatInterval(this.minimum)} at best`;
      return `ms · 0: as fast as possible · -1: the publishing interval${minimum}`;
    }
    if (field === "queueSize") return "values kept between two publications; 1 keeps the last one only";
    return this.settings.deadbandType === DeadbandType.Percent ? "% of the EURange" : `smallest change reported${this.details.unit ? ", in " + this.details.unit : ""}`;
  }

  /** the dialog's text, also used by the tests */
  public lines(): string[] {
    const { details } = this;
    const esc = blessed.escape;
    const known = (label: string, value: unknown) => (value === undefined ? "" : `   {muted-fg}${label}{/muted-fg} ${value}`);
    const out = [
      ` {muted-fg}NodeId{/muted-fg} ${esc(details.nodeId)}`,
      (known("MonitoredItemId", details.monitoredItemId) + known("SubscriptionId", details.subscriptionId) +
        known("PublishingInterval", details.publishingInterval === undefined ? undefined : formatInterval(details.publishingInterval))).slice(2),
      "",
      `   {muted-fg}${"".padEnd(18)}${"Requested".padEnd(24)}In use{/muted-fg}`,
    ];
    const fields = this.fields();
    for (const field of fields) {
      const isCurrent = field === this.current;
      let shown: string;
      let error = "";
      if (isChoice(field)) {
        const label = CHOICES[field].find((c) => c.value === this.settings[field])!.label;
        shown = isCurrent ? `{key-fg}‹{/key-fg} {bold}${label}{/bold} {key-fg}›{/key-fg}` + " ".repeat(22 - label.length) : `  ${label}`.padEnd(26);
      } else {
        const text = this.texts[field].slice(-20);
        const result = this.parsed(field);
        if ("error" in result) error = result.error;
        const typed = !isCurrent
          ? esc(text)
          : this.fresh && text
            ? `{selection-bg}{selectionText-fg}${esc(text)}{/selectionText-fg}{/selection-bg}{inverse} {/inverse}`
            : `{underline}${esc(text)}{/underline}{inverse} {/inverse}`;
        shown = `  ${typed}` + " ".repeat(24 - [...text].length - (isCurrent ? 1 : 0));
      }
      const used = this.inUse(field);
      const inUse = error
        ? `{error-fg}✖ ${error}{/error-fg}`
        : used.revised
          ? `{warn-fg}${esc(used.text)}  revised by the server{/warn-fg}`
          : `{muted-fg}${esc(used.text)}{/muted-fg}`;
      const name = LABELS[field].padEnd(16);
      out.push(` ${isCurrent ? `{accent-fg}▶{/accent-fg} {bold}${name}{/bold}` : `  ${name}`}${shown}${inUse}`);
    }
    if (!fields.includes("deadbandValue")) out.push(""); // the dialog keeps its height
    out.push(` {muted-fg}${esc(this.hint())}{/muted-fg}`);
    out.push(
      {
        idle: () => "",
        sending: () => " {warn-fg}sending…{/warn-fg}",
        done: () => " {ok-fg}✔ the server accepted the settings{/ok-fg}",
        refused: () => ` {error-fg}✖ ${esc((this.state as { reason: string }).reason)}{/error-fg}`,
      }[this.state.kind]()
    );
    out.push(" {key-fg}↑↓{/key-fg} field   {key-fg}←→{/key-fg} choose   {key-fg}Enter{/key-fg} apply   {key-fg}Esc{/key-fg} close");
    return out;
  }

  private draw(): void {
    if (!this.container) return;
    this.container.setContent(this.lines().join("\n"));
    this.screen.render();
  }
}
