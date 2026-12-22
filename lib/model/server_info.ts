/**
 * What the server says about itself: its namespace table (with the
 * NamespaceMetadata objects when it has them), its status, capabilities,
 * limits and diagnostics, for the namespace table ([n]) and the server panel ([s]).
 */
import {
  AttributeIds,
  BrowseDirection,
  ClientMonitoredItem,
  ClientSubscription,
  DataValue,
  IBasicSessionAsync,
  NodeClassMask,
  NodeId,
  ObjectIds,
  resolveNodeId,
  StatusCode,
  StatusCodes,
  TimestampsToReturn,
  VariableIds,
} from "node-opcua-client";

export interface NamespaceInfo {
  index: number;
  uri: string;
  /** from the NamespaceMetadata object of the namespace, when the server has one */
  version?: string;
  publicationDate?: Date;
  metadataNodeId?: NodeId;
}

/** the namespace table, with the version and publication date of each namespace when the server publishes them */
export async function readNamespaces(session: IBasicSessionAsync): Promise<NamespaceInfo[]> {
  const dataValue = await session.read({ nodeId: resolveNodeId(VariableIds.Server_NamespaceArray), attributeId: AttributeIds.Value });
  const uris: string[] = dataValue.statusCode.isGood() ? Array.from(dataValue.value.value ?? []) : [];
  const namespaces: NamespaceInfo[] = uris.map((uri, index) => ({ index, uri }));
  try {
    await addNamespaceMetadata(session, namespaces);
  } catch {
    // a server without Server/Namespaces (or that refuses to browse it): the URIs are enough
  }
  return namespaces;
}

async function addNamespaceMetadata(session: IBasicSessionAsync, namespaces: NamespaceInfo[]): Promise<void> {
  const metadataObjects = await session.browse({
    nodeId: resolveNodeId(ObjectIds.Server_Namespaces),
    browseDirection: BrowseDirection.Forward,
    referenceTypeId: resolveNodeId("HasComponent"),
    includeSubtypes: true,
    nodeClassMask: NodeClassMask.Object,
    resultMask: 0x3f,
  });
  const objects = (metadataObjects.references ?? []).map((r) => resolveNodeId(r.nodeId));
  if (objects.length === 0) return;
  const properties = await session.browse(
    objects.map((nodeId) => ({
      nodeId,
      browseDirection: BrowseDirection.Forward,
      referenceTypeId: resolveNodeId("HasProperty"),
      includeSubtypes: true,
      nodeClassMask: NodeClassMask.Variable,
      resultMask: 0x3f,
    }))
  );
  const wanted = ["NamespaceUri", "NamespaceVersion", "NamespacePublicationDate"];
  const toRead: { object: number; name: string; nodeId: NodeId }[] = [];
  properties.forEach((result, object) => {
    for (const ref of result.references ?? []) {
      const name = ref.browseName.name ?? "";
      if (wanted.includes(name)) toRead.push({ object, name, nodeId: resolveNodeId(ref.nodeId) });
    }
  });
  if (toRead.length === 0) return;
  const values = await session.read(toRead.map((p) => ({ nodeId: p.nodeId, attributeId: AttributeIds.Value })));
  const byObject = new Map<number, Record<string, unknown>>();
  toRead.forEach((p, i) => {
    if (!values[i].statusCode.isGood()) return;
    const record = byObject.get(p.object) ?? {};
    record[p.name] = values[i].value.value;
    byObject.set(p.object, record);
  });
  for (const [object, record] of byObject) {
    const namespace = namespaces.find((n) => n.uri === record.NamespaceUri);
    if (!namespace) continue;
    namespace.metadataNodeId = objects[object];
    if (typeof record.NamespaceVersion === "string" && record.NamespaceVersion) namespace.version = record.NamespaceVersion;
    if (record.NamespacePublicationDate instanceof Date && record.NamespacePublicationDate.getTime() > 0) {
      namespace.publicationDate = record.NamespacePublicationDate;
    }
  }
}

/** the server variables of the server panel, by short name */
export const SERVER_VARIABLES = {
  status: VariableIds.Server_ServerStatus,
  serviceLevel: VariableIds.Server_ServiceLevel,
  auditing: VariableIds.Server_Auditing,
  redundancy: VariableIds.Server_ServerRedundancy_RedundancySupport,
  diagnosticsEnabled: VariableIds.Server_ServerDiagnostics_EnabledFlag,
  diagnostics: VariableIds.Server_ServerDiagnostics_ServerDiagnosticsSummary,
  profiles: VariableIds.Server_ServerCapabilities_ServerProfileArray,
  locales: VariableIds.Server_ServerCapabilities_LocaleIdArray,
  minSampleRate: VariableIds.Server_ServerCapabilities_MinSupportedSampleRate,
  maxSessions: VariableIds.Server_ServerCapabilities_MaxSessions,
  maxSubscriptions: VariableIds.Server_ServerCapabilities_MaxSubscriptions,
  maxMonitoredItems: VariableIds.Server_ServerCapabilities_MaxMonitoredItems,
  maxSubscriptionsPerSession: VariableIds.Server_ServerCapabilities_MaxSubscriptionsPerSession,
  maxBrowseContinuationPoints: VariableIds.Server_ServerCapabilities_MaxBrowseContinuationPoints,
  maxArrayLength: VariableIds.Server_ServerCapabilities_MaxArrayLength,
  maxStringLength: VariableIds.Server_ServerCapabilities_MaxStringLength,
  maxByteStringLength: VariableIds.Server_ServerCapabilities_MaxByteStringLength,
  maxNodesPerRead: VariableIds.Server_ServerCapabilities_OperationLimits_MaxNodesPerRead,
  maxNodesPerWrite: VariableIds.Server_ServerCapabilities_OperationLimits_MaxNodesPerWrite,
  maxNodesPerBrowse: VariableIds.Server_ServerCapabilities_OperationLimits_MaxNodesPerBrowse,
  maxNodesPerMethodCall: VariableIds.Server_ServerCapabilities_OperationLimits_MaxNodesPerMethodCall,
  maxMonitoredItemsPerCall: VariableIds.Server_ServerCapabilities_OperationLimits_MaxMonitoredItemsPerCall,
  maxNodesPerTranslate: VariableIds.Server_ServerCapabilities_OperationLimits_MaxNodesPerTranslateBrowsePathsToNodeIds,
} as const;

export type ServerVariable = keyof typeof SERVER_VARIABLES;

/** the variables that change while the server runs: followed with a subscription while the panel is open */
export const LIVE_SERVER_VARIABLES: ServerVariable[] = ["status", "serviceLevel", "diagnosticsEnabled", "diagnostics"];

export function serverVariableNodeId(name: ServerVariable): NodeId {
  return resolveNodeId(SERVER_VARIABLES[name]);
}

export interface ServerSnapshot {
  /** the value of each variable the server has (missing: not exposed, or not readable) */
  values: Partial<Record<ServerVariable, any>>;
  /** time of one Read request, there and back */
  roundTripMs: number;
  /** server clock minus this machine's clock, corrected for half the round trip */
  clockOffsetMs?: number;
  readAt: Date;
}

/** read every server variable in one request */
export async function readServerSnapshot(session: IBasicSessionAsync): Promise<ServerSnapshot> {
  const names = Object.keys(SERVER_VARIABLES) as ServerVariable[];
  const sent = Date.now();
  const dataValues = await session.read(names.map((name) => ({ nodeId: serverVariableNodeId(name), attributeId: AttributeIds.Value })));
  const received = Date.now();
  const values: ServerSnapshot["values"] = {};
  names.forEach((name, i) => {
    if (dataValues[i].statusCode.isGood()) values[name] = dataValues[i].value.value;
  });
  const serverTime: Date | undefined = values.status?.currentTime;
  return {
    values,
    roundTripMs: received - sent,
    clockOffsetMs: serverTime instanceof Date ? serverTime.getTime() - (sent + received) / 2 : undefined,
    readAt: new Date(received),
  };
}

/**
 * Follow the live server variables with monitored items on `subscription`
 * (sampled every second). Resolves with a function that removes them.
 */
export async function watchServerVariables(
  subscription: ClientSubscription,
  onChange: (name: ServerVariable, value: any) => void,
  samplingInterval = 1000
): Promise<() => Promise<void>> {
  const items: ClientMonitoredItem[] = [];
  for (const name of LIVE_SERVER_VARIABLES) {
    const item = await subscription.monitor(
      { nodeId: serverVariableNodeId(name), attributeId: AttributeIds.Value },
      { samplingInterval, discardOldest: true, queueSize: 1 },
      TimestampsToReturn.Neither
    );
    item.on("changed", (dataValue: DataValue) => {
      if (dataValue.statusCode.isGood()) onChange(name, dataValue.value.value);
    });
    items.push(item);
  }
  return async () => {
    await Promise.all(items.map((item) => item.terminate().catch(() => undefined)));
  };
}

/** one entry of a diagnostics array, or why the server did not give it */
export type Readable<T> = { ok: true; value: T } | { ok: false; status: string };

export interface SessionsDiagnostics {
  /** SessionDiagnosticsDataType[]: who is connected, since when, what they do */
  sessions: Readable<any[]>;
  /** SessionSecurityDiagnosticsDataType[]: the user and security of each session (often needs a secure session and rights) */
  security: Readable<any[]>;
  /** SubscriptionDiagnosticsDataType[]: every subscription of every session */
  subscriptions: Readable<any[]>;
  readAt: Date;
}

/** the session, session security and subscription diagnostics, in one Read */
export async function readSessionsDiagnostics(session: IBasicSessionAsync): Promise<SessionsDiagnostics> {
  const ids = [
    VariableIds.Server_ServerDiagnostics_SessionsDiagnosticsSummary_SessionDiagnosticsArray,
    VariableIds.Server_ServerDiagnostics_SessionsDiagnosticsSummary_SessionSecurityDiagnosticsArray,
    VariableIds.Server_ServerDiagnostics_SubscriptionDiagnosticsArray,
  ];
  const dataValues = await session.read(ids.map((id) => ({ nodeId: resolveNodeId(id), attributeId: AttributeIds.Value })));
  const readable = (dataValue: DataValue): Readable<any[]> =>
    dataValue.statusCode.isGood()
      ? { ok: true, value: Array.from(dataValue.value.value ?? []) }
      : { ok: false, status: dataValue.statusCode.name };
  return {
    sessions: readable(dataValues[0]),
    security: readable(dataValues[1]),
    subscriptions: readable(dataValues[2]),
    readAt: new Date(),
  };
}

/** every Max… capability and operation limit the server has, by browse name ("MaxNodesPerRead", …) */
export async function readAllLimits(session: IBasicSessionAsync): Promise<{ name: string; value: number; nodeId: NodeId }[]> {
  const names = Object.keys(VariableIds).filter((k) => /^Server_ServerCapabilities_(OperationLimits_)?Max[A-Za-z]+$/.test(k)) as (keyof typeof VariableIds)[];
  const nodeIds = names.map((k) => resolveNodeId(VariableIds[k]));
  const dataValues = await session.read(nodeIds.map((nodeId) => ({ nodeId, attributeId: AttributeIds.Value })));
  const limits: { name: string; value: number; nodeId: NodeId }[] = [];
  names.forEach((k, i) => {
    const value = dataValues[i].value.value;
    if (dataValues[i].statusCode.isGood() && typeof value === "number") limits.push({ name: k.split("_").pop()!, value, nodeId: nodeIds[i] });
  });
  return limits;
}

export function isGood(status: StatusCode | undefined): boolean {
  return !status || status === StatusCodes.Good || status.isGood();
}
