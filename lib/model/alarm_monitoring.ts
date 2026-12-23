/**
 * Alarms and conditions on a subscription that already exists.
 *
 * node-opcua's installAlarmMonitoring does the same, on a subscription of its
 * own: a server has a limited number of them, and one is enough for this app.
 */
import {
  AttributeIds,
  callConditionRefresh,
  ClientAlarmList,
  ClientMonitoredItem,
  ClientSession,
  ClientSubscription,
  constructEventFilter,
  extractConditionFields,
  fieldsToJson,
  ofType,
  resolveNodeId,
  TimestampsToReturn,
  Variant,
} from "node-opcua-client";

/**
 * Follow the alarms of the server in `alarms`, through `subscription`.
 * Resolves once the server was asked for the conditions that are already there.
 */
export async function monitorAlarms(session: ClientSession, subscription: ClientSubscription, alarms: ClientAlarmList): Promise<void> {
  const fields = await extractConditionFields(session, "AlarmConditionType");
  const item = (await subscription.monitor(
    { nodeId: resolveNodeId("Server"), attributeId: AttributeIds.EventNotifier },
    {
      samplingInterval: 0,
      discardOldest: false,
      queueSize: 1000,
      filter: constructEventFilter(fields, ofType(resolveNodeId("AcknowledgeableConditionType"))),
    },
    TimestampsToReturn.Both
  )) as ClientMonitoredItem;

  // the events of one notification arrive one by one: they are applied together
  let queue: any[] = [];
  const flush = () => {
    const events = queue;
    queue = [];
    for (const event of events) alarms.update(event);
  };
  item.on("changed", (eventFields: unknown) => {
    const event = fieldsToJson(fields, eventFields as Variant[]) as any;
    if (!event.conditionId?.value) return; // not a condition
    queue.push(event);
    if (queue.length === 1) setTimeout(flush, 10);
  });

  try {
    await callConditionRefresh(session, subscription.subscriptionId);
  } catch (err) {
    // the new events still come; only the conditions that were there before are not known
    if (!/BadNothingToDo/.test((err as Error).message)) {
      console.log("the server does not refresh its conditions:", (err as Error).message);
    }
  }
}
