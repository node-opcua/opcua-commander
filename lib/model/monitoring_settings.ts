/**
 * The parameters of a monitored item, under their OPC UA names (Part 4,
 * MonitoringParameters and DataChangeFilter): what is asked from the server,
 * and what the server made of it.
 */
import { DataChangeFilter, DataChangeTrigger, DeadbandType, MonitoringMode, MonitoringParametersOptions } from "node-opcua-client";

export interface MonitoringSettings {
  /** ms; 0: as fast as the server can; -1: the publishing interval of the subscription */
  samplingInterval: number;
  queueSize: number;
  discardOldest: boolean;
  monitoringMode: MonitoringMode;
  trigger: DataChangeTrigger;
  deadbandType: DeadbandType;
  /** in the unit of the value (Absolute), or in % of the EURange (Percent) */
  deadbandValue: number;
}

export const DEFAULT_MONITORING_SETTINGS: Readonly<MonitoringSettings> = {
  samplingInterval: 1000,
  queueSize: 100,
  discardOldest: true,
  monitoringMode: MonitoringMode.Reporting,
  trigger: DataChangeTrigger.StatusValue,
  deadbandType: DeadbandType.None,
  deadbandValue: 0,
};

/** what the server answered: it may revise the interval and the queue */
export interface RevisedParameters {
  samplingInterval: number;
  queueSize: number;
}

/** everything the settings dialog shows of a monitored item */
export interface MonitoredItemDetails {
  name: string;
  nodeId: string;
  unit?: string;
  settings: MonitoringSettings;
  revised: RevisedParameters;
  monitoredItemId?: number;
  subscriptionId?: number;
  publishingInterval?: number;
}

export type ModifyMonitoringResult = { ok: true; details: MonitoredItemDetails } | { ok: false; reason: string };

/** no filter means "report when the status or the value changes": the filter that says the same is left out */
const isDefaultFilter = (s: MonitoringSettings) => s.trigger === DataChangeTrigger.StatusValue && s.deadbandType === DeadbandType.None;

/** `withFilter`: send the filter even when it is the default one, to take a previous filter away */
export function toMonitoringParameters(s: MonitoringSettings, withFilter = false): MonitoringParametersOptions {
  return {
    samplingInterval: s.samplingInterval,
    queueSize: s.queueSize,
    discardOldest: s.discardOldest,
    filter:
      withFilter || !isDefaultFilter(s)
        ? new DataChangeFilter({
            trigger: s.trigger,
            deadbandType: s.deadbandType,
            deadbandValue: s.deadbandType === DeadbandType.None ? 0 : s.deadbandValue,
          })
        : undefined,
  };
}

/** "250 ms", "publishing" for -1, "fastest" for 0 */
export function formatInterval(ms: number): string {
  if (ms === 0) return "fastest";
  if (ms < 0) return "publishing";
  return `${Number(ms.toFixed(3))} ms`;
}

/** "±0.5", "±2%", or "" without a deadband */
export function formatDeadband(s: MonitoringSettings): string {
  if (s.deadbandType === DeadbandType.None) return "";
  return `±${s.deadbandValue}${s.deadbandType === DeadbandType.Percent ? "%" : ""}`;
}

/** why the server refused, in words, with its status code */
export function refusedReason(message: string): string {
  const status = /Bad\w+/.exec(message)?.[0];
  switch (status) {
    case "BadFilterNotAllowed":
      return `this value takes no deadband: it is not a number (${status})`;
    case "BadMonitoredItemFilterUnsupported":
      return `the server cannot apply this filter: a Percent deadband needs an EURange (${status})`;
    case "BadDeadbandFilterInvalid":
      return `the server refuses this DeadbandValue (${status})`;
    case "BadMonitoredItemIdInvalid":
    case "BadSubscriptionIdInvalid":
      return `the server no longer knows this monitored item (${status})`;
    default:
      return status ?? message;
  }
}
