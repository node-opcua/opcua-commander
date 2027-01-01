import { EventEmitter } from "events";
import os from "os";
import fs from "fs";
import { exploreCertificate, certificateMatchesPrivateKey, readPrivateKey, readCertificate } from "node-opcua-crypto";

import chalk from "chalk";
import {
  NamespaceInfo,
  readAllLimits,
  readNamespaces,
  readServerSnapshot,
  readSessionsDiagnostics,
  ServerSnapshot,
  ServerVariable,
  SessionsDiagnostics,
  watchServerVariables,
} from "./server_info.js";
const {
  bgBlueBright,
  yellow,
  cyanBright,
  greenBright, 
  magenta, bgCyanBright, cyan, bgGreenBright, bgWhiteBright, yellowBright, green, magentaBright, red, gray
} = chalk;
import {
  AccessLevelFlag,
  accessLevelFlagToString,
  AttributeIds,
  browseAll,
  BrowseDirection,
  ClientAlarm,
  ClientAlarmList,
  ClientMonitoredItem,
  ClientSession,
  ClientSubscription,
  DataType,
  DataTypeExtractStrategy,
  DataTypeIds,
  DataValue,
  ExpandedNodeId,
  installAlarmMonitoring,
  MessageSecurityMode,
  MonitoringMode,
  NodeClass,
  LocalizedText,
  NodeId,
  OPCUAClient,
  ReadValueIdOptions,
  ReferenceDescription,
  resolveNodeId,
  sameNodeId,
  StatusCode,
  SecurityPolicy,
  TimestampsToReturn,
  UserIdentityInfo,
  UserTokenType,
  Variant,
  VariantArrayType,
} from "node-opcua-client";
import { OPCUACertificateManager } from "node-opcua-certificate-manager";
import { StatusCodes } from "node-opcua-status-code";
import { findBasicDataType } from "node-opcua-pseudo-session";
import { getStandardDataTypeFactory } from "node-opcua-factory";

import { extractBrowsePath } from "../utils/extract_browse_path.js";
import { TreeItem } from "../widget/tree_item.js";
import { DataTypes, TypeInfo } from "./data_types.js";
import {
  DEFAULT_MONITORING_SETTINGS,
  ModifyMonitoringResult,
  MonitoredItemDetails,
  MonitoringSettings,
  refusedReason,
  toMonitoringParameters,
} from "./monitoring_settings.js";
import { EngineeringInfo, formatRangeCell, formatScalar, formatValueCell, withUnit } from "./value_format.js";

const HAS_PROPERTY = resolveNodeId("HasProperty");

/** the status code of a refusal ("BadTooManySubscriptions"), or the message when it has none */
const refusalReason = (err: unknown): string => {
  const { message } = err as Error;
  return /\bBad\w+/.exec(message)?.[0] ?? message;
};
const explainRefusal = (reason: string): string =>
  reason === "BadTooManySubscriptions" ? `${reason} (the server has no subscription left: its clients use them all)` : reason;

/** the width of the Value column of the Monitored Items list */
const MONITORED_VALUE_WIDTH = 40;
import { buildEndpointReport, discoverEndpoints, EndpointReport } from "./endpoints.js";
import { ConnectionFailure, ConnectionStage, diagnoseConnectionError } from "./connection_diagnosis.js";
import type { ClientCertificateInfo } from "../make_certificate.js";
import { describePolicy, policyShortName, securityModeName } from "../security/security.js";

const attributeKeys: string[] = [];
for (let i = 1; i <= AttributeIds.AccessLevelEx - 1; i++) {
  attributeKeys.push(AttributeIds[i]);
}

const data = {
  reconnectionCount: 0,
  tokenRenewalCount: 0,
  receivedBytes: 0,
  sentBytes: 0,
  sentChunks: 0,
  receivedChunks: 0,
  backoffCount: 0,
  transactionCount: 0,
};

/** a Variable about to be written */
export interface WritableVariable {
  nodeId: NodeId;
  name: string;
  type: TypeInfo;
  valueRank: number;
  arrayDimensions?: ArrayLike<number> | null;
  /** AccessLevel and UserAccessLevel have CurrentWrite */
  writable: boolean;
  userWritable: boolean;
  variant: Variant | null;
  statusCode: StatusCode;
}

export interface MethodArgumentInfo {
  name: string;
  description: string;
  dataTypeId: NodeId;
  /** e.g. "Double", "Duration", "MyEnumType" */
  dataTypeName: string;
  /** the built-in type the value is encoded with */
  dataType: DataType;
  valueRank: number;
  /** a structure or a value of any type, that needs more than a text field */
  type?: TypeInfo;
  /** for an enumeration: value → name */
  enumValues?: Map<number, string>;
}

export interface MethodInfo {
  methodId: NodeId;
  methodName: string;
  /** the object the method is called on */
  objectId?: NodeId;
  objectName: string;
  executable: boolean;
  userExecutable: boolean;
  inputArguments: MethodArgumentInfo[];
  outputArguments: MethodArgumentInfo[];
}

export interface MethodCallOutcome {
  statusCode: StatusCode;
  inputArgumentResults: StatusCode[];
  outputArguments: Variant[];
  durationMs: number;
}

/** "BadIdentityTokenRejected (0x80210000)…" → the status name and its description when known */
export function activationFailureReason(err: Error): string {
  const message = err.message ?? String(err);
  const name = message.match(/Bad[A-Za-z]+/)?.[0];
  if (!name) return message.trim();
  const description = (StatusCodes as unknown as Record<string, StatusCode | undefined>)[name]?.description;
  return description ? `${name}: ${description}` : name;
}

export interface ClientStatistics {
  sessionId?: string;
  sessionTimeoutMs?: number;
  user: string;
  subscriptions: number;
  monitoredItems: number;
  transactionCount: number;
  sentBytes: number;
  receivedBytes: number;
  tokenRenewalCount: number;
  reconnectionCount: number;
}

/** what can be done to an alarm from the Alarms panel */
export type AlarmAction = "acknowledge" | "confirm" | "comment";

/** the health of the connection, for the status dot */
export type ConnectionStateKind = "connecting" | "connected" | "no-keepalive" | "reconnecting" | "disconnected";
export interface ConnectionState {
  kind: ConnectionStateKind;
  /** reconnection attempts since the connection was lost */
  attempts: number;
  /** when this state started */
  since: Date;
}

export type ConnectResult = { ok: true; restoredMonitoredItems?: number } | { ok: false; failure: ConnectionFailure };

export interface ReconnectOptions {
  securityMode?: MessageSecurityMode;
  securityPolicy?: SecurityPolicy;
  userIdentity?: UserIdentityInfo;
}

/** a short description of a user identity, for messages: "Anonymous", "UserName user1", "X509 certificate" */
export function describeUserIdentity(userIdentity: UserIdentityInfo | undefined): string {
  if (!userIdentity || userIdentity.type === UserTokenType.Anonymous) return "Anonymous";
  if (userIdentity.type === UserTokenType.UserName) return `UserName ${(userIdentity as { userName?: string }).userName ?? ""}`.trim();
  if (userIdentity.type === UserTokenType.Certificate) return "X509 certificate";
  return "user token";
}

/** the EURange and EngineeringUnits properties of a variable, as text and as numbers */
interface EUProperties extends EngineeringInfo {
  euRange?: string;
  engineeringUnits?: string;
}

/** a variable found under an object, for "monitor all its variables" */
export interface ChildVariable {
  nodeId: NodeId;
  /** the browse path below the object: "Pump1.Speed" */
  displayName: string;
}

export interface NodeChild {
  arrow: string;
  displayName: string;
  nodeId: NodeId;
  nodeClass: NodeClass;
  typeDefinition?: ExpandedNodeId;
  typeDefinitionName?: string;
}

export function makeUserIdentity(argv: any): UserIdentityInfo {
  let userIdentity: UserIdentityInfo = { type: UserTokenType.Anonymous }; // anonymous

  if (argv.userName && argv.password) {
    userIdentity = {
      type: UserTokenType.UserName,
      userName: argv.userName,
      password: argv.password,
    };
  } else if (argv.userCertificate && argv.userCertificatePrivateKey) {
    const { identity, subject, issuer, validity } = loadCertificateIdentity(argv.userCertificate, argv.userCertificatePrivateKey);
    console.log(cyan("Using User Certificate:"));
    console.log(cyan("  subject:  "), green(subject));
    console.log(cyan("  issuer:   "), green(issuer));
    console.log(cyan("  validity: "), green(validity));
    userIdentity = identity;
  }
  return userIdentity;
}

/**
 * Read an X509 user certificate and its private key (PEM or DER) for an
 * X509IdentityToken. Throws a readable error when a file is missing or when
 * the key does not belong to the certificate.
 */
export function loadCertificateIdentity(
  certificateFile: string,
  privateKeyFile: string
): { identity: UserIdentityInfo; subject: string; issuer: string; validity: string } {
  if (!fs.existsSync(certificateFile)) {
    throw new Error("Cannot find user certificate file: " + certificateFile);
  }
  if (!fs.existsSync(privateKeyFile)) {
    throw new Error("Cannot find user certificate private key file: " + privateKeyFile);
  }
  const certificateData = readCertificate(certificateFile);
  const privateKeyPEM = fs.readFileSync(privateKeyFile, "utf-8");
  const privateKey = readPrivateKey(privateKeyFile);
  if (!certificateMatchesPrivateKey(certificateData, privateKey)) {
    throw new Error("User certificate and private key do not match!");
  }
  const certInfo = exploreCertificate(certificateData);
  // the parsed name also carries its raw entries: keep the named, readable parts only
  const formatX500Name = (name: any) =>
    Object.entries(name)
      .filter(([, v]) => typeof v === "string" || typeof v === "number")
      .map(([k, v]) => `${k}=${v}`)
      .join(", ");
  return {
    identity: { type: UserTokenType.Certificate, certificateData, privateKey: privateKeyPEM },
    subject: formatX500Name(certInfo.tbsCertificate.subject),
    issuer: formatX500Name(certInfo.tbsCertificate.issuer),
    validity: certInfo.tbsCertificate.validity.notBefore.toISOString() + " - " + certInfo.tbsCertificate.validity.notAfter.toISOString(),
  };
}

/** the outcome of a user switch: on refusal the session keeps the previous user */
export type SwitchUserResult = { ok: true } | { ok: false; reason: string };

export interface Model {
  on(eventName: "connectionError", eventHandler: (err: Error) => void): this;
  on(eventName: "alarmChanged", eventHandler: (list: ClientAlarmList) => void): this;
  on(eventName: "monitoredItemListUpdated", eventHandler: (monitoredItemsListData: any) => void): this;
  on(eventName: "monitoredItemChanged", eventHandler: (monitoredItemsListData: any, node: any, dataValue: DataValue) => void): this;
  on(eventName: "nodeChanged", eventHandler: (nodeId: NodeId) => void): this;
  on(eventName: "connectionStateChanged", eventHandler: (state: ConnectionState) => void): this;
  on(eventName: "userChanged", eventHandler: (identity: string) => void): this;
}

const hasComponentNodeId = resolveNodeId("HasComponent").toString();
const hasPropertyNodeId = resolveNodeId("HasProperty").toString();
const hasSubTypeNodeId = resolveNodeId("HasSubtype").toString();
const organizesNodeId = resolveNodeId("Organizes").toString();
function referenceToSymbol(ref: ReferenceDescription) {
  // "+-->" // aggregate
  switch (ref.referenceTypeId.toString()) {
    case organizesNodeId:
      return "─o──";
    case hasComponentNodeId:
      return "──┼";
    case hasPropertyNodeId:
      return "──╫";
    case hasSubTypeNodeId:
      return "───▷";
    default:
      return "-->";
  }
}
function symbol(ref: ReferenceDescription) {
  const s = " ";
  if (ref.typeDefinition.toString() === "ns=0;i=61") {
    return [yellow("[F]"), yellow("[F]")]; // ["🗀", "🗁"]; // "📁⧇Ⓞ"
  }
  switch (ref.nodeClass) {
    case NodeClass.Object:
      return [cyanBright("[O]"), cyanBright("[O]")];
    case NodeClass.Variable:
      return [greenBright("[V]"), greenBright("[V]")];
    case NodeClass.Method:
      return [magenta("[M]"), magenta("[M]")];
    case NodeClass.ObjectType:
      return [bgCyanBright("[O]"), cyan("[OT]")];
    case NodeClass.VariableType:
      return [bgGreenBright("[V]"), yellow("Ⓥ")];
    case NodeClass.ReferenceType:
      return [bgWhiteBright.black("[R]"), yellowBright("➾")];
    case NodeClass.DataType:
      return [bgBlueBright("[D]"), bgBlueBright("Ⓓ")];
    case NodeClass.View:
      return [magentaBright("[V]"), magentaBright("Ⓓ")];
  }
  return s;
}

export class Model extends EventEmitter {
  private client?: OPCUAClient;
  private session?: ClientSession;
  private subscription?: ClientSubscription;
  private subscriptionRequest?: Promise<ClientSubscription | undefined>;
  /** why there is no subscription, as the server says it (BadTooManySubscriptions, …) */
  public subscriptionFailure?: string;
  private userIdentity: UserIdentityInfo = { type: UserTokenType.Anonymous };
  public verbose: boolean = false;
  private endpointUrl: string = "";
  private monitoredItemsListData: any[] = [];
  /** the monitored nodes, by NodeId string: they survive a reconnection (switching endpoint) */
  private monitoredNodes = new Map<string, any>();
  /** the health of the connection: connected, reconnecting (with attempts), … */
  public connectionState: ConnectionState = { kind: "disconnected", attempts: 0, since: new Date() };
  /** monitored nodes to create again once a reconnection succeeds */
  private nodesToRestore: any[] = [];
  /** the value changes received since the subscription was created */
  public changeCount = 0;
  private clientAlarms: ClientAlarmList = new ClientAlarmList();
  /** the alarms were asked for once: they are followed again on each new session */
  private alarmsWanted = false;
  private alarmsRequest?: { session: ClientSession; done: Promise<boolean> };
  /** why the alarms are not followed, as the server says it */
  public alarmsFailure?: string;
  private enumDefinitionCache: Map<string, Map<number, string> | null> = new Map();
  private typeNameCache: Map<string, string> = new Map();
  private dataTypesOf?: { session: ClientSession; types: DataTypes };
  private multiStateCache: Map<string, string[]> = new Map();
  private euPropertiesCache: Map<string, EUProperties> = new Map();

  public data: any;
  public showNamespace = false;
  /** the certificates of this client (RSA, and ECC P-256 for the ECC policies) */
  public clientCertificates: ClientCertificateInfo[] = [];
  private securityMode: MessageSecurityMode = MessageSecurityMode.None;
  private securityPolicy: SecurityPolicy = SecurityPolicy.None;
  /** what initialize was given, to connect again after a failure */
  private clientParameters?: {
    certificateFile: string;
    clientCertificateManager: OPCUACertificateManager;
    applicationName: string;
    applicationUri: string;
  };
  /** why the last connection attempt failed, if it did */
  public lastFailure?: ConnectionFailure;
  public subtypeMode = false;
  public constructor() {
    super();
    this.data = data;
  }

  public clearCache() {
    this.enumDefinitionCache.clear();
    this.typeNameCache.clear();
    this.multiStateCache.clear();
    this.euPropertiesCache.clear();
  }

  public async initialize(
    endpoint: string,
    securityMode: MessageSecurityMode,
    securityPolicy: SecurityPolicy,
    certificateFile: string,
    clientCertificateManager: OPCUACertificateManager,
    applicationName: string,
    applicationUri: string
  ) {
    this.endpointUrl = endpoint;
    this.securityMode = securityMode;
    this.securityPolicy = securityPolicy;
    this.clientParameters = { certificateFile, clientCertificateManager, applicationName, applicationUri };

    this.client = OPCUAClient.create({
      endpointMustExist: false,

      // the first connection gives up after a few seconds, so that a wrong URL or a
      // server that is down shows the recovery screen instead of retrying forever.
      // (node-opcua always retries without limit to re-establish a connection that was lost)
      connectionStrategy: { maxRetry: 2, initialDelay: 1000, maxDelay: 4000 },

      securityMode,
      securityPolicy,

      defaultSecureTokenLifetime: 40000, // 40 seconds

      certificateFile,

      clientCertificateManager,

      applicationName,
      applicationUri,

      clientName: "Opcua-Commander-" + os.hostname(),
      keepSessionAlive: true,

      // a type is read when it is first needed: reading them all takes 10 seconds on a large server
      dataTypeExtractStrategy: DataTypeExtractStrategy.Lazy,
    });

    (this.client as any).on("send_request", function () {
      data.transactionCount++;
    });

    (this.client as any).on("send_chunk", function (chunk: any) {
      data.sentBytes += chunk.length;
      data.sentChunks++;
    });

    (this.client as any).on("receive_chunk", function (chunk: any) {
      data.receivedBytes += chunk.length;
      data.receivedChunks++;
    });

    // events of a client replaced by reconnect() must not change the status of the new one
    const client = this.client;
    const current = () => client === this.client;

    (this.client as any).on("backoff", (number: any, delay: any) => {
      data.backoffCount += 1;
      console.log(yellow(`backoff  attempt #${number} retrying in ${delay / 1000.0} seconds`));
      if (current() && this.connectionState.kind === "reconnecting") {
        this.setConnectionState("reconnecting", this.connectionState.attempts + 1);
      }
    });

    (this.client as any).on("connection_lost", () => {
      if (current()) this.setConnectionState("reconnecting", 0);
    });

    (this.client as any).on("start_reconnection", () => {
      console.log(red(" !!!!!!!!!!!!!!!!!!!!!!!!  Starting reconnection !!!!!!!!!!!!!!!!!!! " + this.endpointUrl));
      this.clearCache();
      if (current() && this.connectionState.kind !== "reconnecting") this.setConnectionState("reconnecting", 0);
    });

    (this.client as any).on("reconnection_attempt_has_failed", () => {
      if (current()) this.setConnectionState("reconnecting", this.connectionState.attempts + 1);
    });

    (this.client as any).on("connection_reestablished", () => {
      console.log(red(" !!!!!!!!!!!!!!!!!!!!!!!!  CONNECTION RE-ESTABLISHED !!!!!!!!!!!!!!!!!!! " + this.endpointUrl));
      data.reconnectionCount++;
      if (current()) this.setConnectionState(this.session ? "connected" : "connecting");
      if (current() && this.session) void this.restoreMonitoredNodes().catch((err) => console.log("cannot monitor again", err.message));
    });

    (this.client as any).on("after_reconnection", () => {
      if (current() && this.session) this.setConnectionState("connected");
    });

    // monitoring des lifetimes
    (this.client as any).on("lifetime_75", (token: any) => {
      if (this.verbose) {
        console.log(red("received lifetime_75 on " + this.endpointUrl));
      }
    });

    (this.client as any).on("security_token_renewed", () => {
      data.tokenRenewalCount += 1;
      if (this.verbose) {
        console.log(green(" security_token_renewed on " + this.endpointUrl));
      }
    });
  }
  /**
   * The subscription of the monitored items and of the server view, created when
   * there is none yet. A server that refused it is asked again at the next call.
   */
  public async create_subscription(): Promise<ClientSubscription | undefined> {
    if (this.subscription) return this.subscription;
    // several callers at once share one request
    this.subscriptionRequest ??= this.requestSubscription().finally(() => (this.subscriptionRequest = undefined));
    return this.subscriptionRequest;
  }

  private async requestSubscription(): Promise<ClientSubscription | undefined> {
    const session = this.session;
    if (!session) {
      throw new Error("Invalid Session");
    }
    const parameters = {
      requestedPublishingInterval: 500,
      requestedLifetimeCount: 1000,
      requestedMaxKeepAliveCount: 12,
      maxNotificationsPerPublish: 100,
      publishingEnabled: true,
      priority: 10,
    };
    try {
      const subscription = await session.createSubscription2(parameters);
      if (session !== this.session) return undefined; // disconnected meanwhile: it went with its session
      this.subscription = subscription;
      this.subscriptionFailure = undefined;
      this.changeCount = 0;
      console.log("subscription created");
    } catch (err) {
      if (session !== this.session) return undefined;
      this.subscriptionFailure = refusalReason(err);
      console.log("Cannot create subscription:", explainRefusal(this.subscriptionFailure));
    }
    this.emit("monitoredItemListUpdated", this.monitoredItemsListData);
    return this.subscription;
  }

  public async doConnect(endpointUrl: string, userIdentity: UserIdentityInfo): Promise<ConnectResult> {
    this.userIdentity = userIdentity;
    this.lastFailure = undefined;
    this.setConnectionState("connecting");
    console.log(
      "connecting to ....",
      endpointUrl,
      "with",
      securityModeName(this.securityMode),
      policyShortName(this.securityPolicy),
      this.isEcc() ? "(Elliptic Curve Cryptography)" : ""
    );
    const fail = (stage: ConnectionStage, err: unknown): ConnectResult => {
      const failure = diagnoseConnectionError(err, {
        stage,
        endpointUrl,
        security:
          this.securityMode === MessageSecurityMode.None
            ? "None"
            : `${securityModeName(this.securityMode)} · ${policyShortName(this.securityPolicy)}`,
        secure: this.securityMode !== MessageSecurityMode.None,
        certificateFamily: this.isEcc() ? "ECC" : "RSA",
        identity: describeUserIdentity(userIdentity),
      });
      this.lastFailure = failure;
      this.setConnectionState("disconnected");
      console.log(red(` Cannot ${stage === "channel" ? "connect" : "create a session"}: ${failure.title}`));
      console.log(gray("  " + failure.rawMessage));
      this.emit("connectionError", err, failure);
      return { ok: false, failure };
    };

    try {
      await this.client!.connect(endpointUrl);
    } catch (err) {
      return fail("channel", err);
    }

    try {
      this.session = await this.client!.createSession(this.userIdentity);
    } catch (err) {
      const result = fail("session", err);
      await this.client!.disconnect().catch(() => undefined);
      return result;
    }
    const session = this.session;
    session.on("session_closed", () => {
      console.log(" Warning => Session closed");
      this.clearCache();
      if (session === this.session && this.connectionState.kind !== "reconnecting") this.setConnectionState("disconnected");
    });
    session.on("keepalive", () => {
      if (this.verbose) console.log("session keepalive");
      if (session === this.session && this.connectionState.kind === "no-keepalive") this.setConnectionState("connected");
    });
    session.on("keepalive_failure", () => {
      console.log("session keepalive failure");
      if (session === this.session && this.connectionState.kind === "connected") this.setConnectionState("no-keepalive");
    });
    this.setConnectionState("connected");
    console.log("connected to ....", endpointUrl);
    await this.create_subscription();
    this.emit("connected");
    return { ok: true };
  }

  /**
   * Connect again, to the same URL, after a failure: with the same settings (retry),
   * another endpoint (securityMode / securityPolicy) or another user identity.
   */
  public async reconnect(options: ReconnectOptions = {}): Promise<ConnectResult> {
    if (!this.clientParameters) {
      throw new Error("reconnect called before initialize");
    }
    // the monitored items die with the session: remember them, to create them again on the new one
    for (const node of this.monitoredNodes.values()) {
      node.monitoredItem = null;
      if (!this.nodesToRestore.includes(node)) this.nodesToRestore.push(node);
    }
    this.monitoredNodes.clear();
    this.monitoredItemsListData = [];
    this.emit("monitoredItemListUpdated", this.monitoredItemsListData);

    await this.disconnect().catch(() => undefined);
    this.clearCache();
    const { certificateFile, clientCertificateManager, applicationName, applicationUri } = this.clientParameters;
    await this.initialize(
      this.endpointUrl,
      options.securityMode ?? this.securityMode,
      options.securityPolicy ?? this.securityPolicy,
      certificateFile,
      clientCertificateManager,
      applicationName,
      applicationUri
    );
    const result = await this.doConnect(this.endpointUrl, options.userIdentity ?? this.userIdentity ?? { type: UserTokenType.Anonymous });
    if (!result.ok) {
      return result;
    }
    if (this.alarmsWanted) await this.installAlarmMonitoring();
    return { ok: true, restoredMonitoredItems: await this.restoreMonitoredNodes() };
  }

  /** monitor the nodes that wait for a reconnection; returns how many there were */
  private async restoreMonitoredNodes(): Promise<number> {
    const nodes = this.nodesToRestore;
    this.nodesToRestore = [];
    for (const node of nodes) {
      await this.monitor_item({ node } as TreeItem);
    }
    return nodes.length;
  }

  /**
   * The variables of an object, for "monitor all": its own variables (components,
   * not properties), and with `deep` the variables of its sub-objects too, named
   * by their path below the object ("Pump1.Speed"). At most `limit` variables.
   */
  public async findChildVariables(
    nodeId: NodeId,
    { deep = false, limit = 300, maxDepth = 6 }: { deep?: boolean; limit?: number; maxDepth?: number } = {}
  ): Promise<{ variables: ChildVariable[]; truncated: boolean }> {
    if (!this.session) return { variables: [], truncated: false };
    const variables: ChildVariable[] = [];
    const seen = new Set<string>([nodeId.toString()]);
    let level: { nodeId: NodeId; path: string }[] = [{ nodeId, path: "" }];
    for (let depth = 0; depth < (deep ? maxDepth : 1) && level.length; depth++) {
      const results = await browseAll(
        this.session,
        level.map((n) => ({
          nodeId: n.nodeId,
          referenceTypeId: "HierarchicalReferences",
          includeSubtypes: true,
          browseDirection: BrowseDirection.Forward,
          nodeClassMask: NodeClass.Object | NodeClass.Variable,
          resultMask: 63,
        }))
      );
      const next: { nodeId: NodeId; path: string }[] = [];
      results.forEach((result, i) => {
        for (const ref of result.references ?? []) {
          // properties (EURange, EngineeringUnits, …) describe a variable: they are not monitored
          if (sameNodeId(ref.referenceTypeId, HAS_PROPERTY)) continue;
          const key = ref.nodeId.toString();
          if (seen.has(key)) continue;
          seen.add(key);
          const name = ref.displayName?.text || ref.browseName.name || key;
          const path = level[i].path ? `${level[i].path}.${name}` : name;
          if (ref.nodeClass === NodeClass.Variable) {
            if (variables.length >= limit) return;
            variables.push({ nodeId: ref.nodeId as NodeId, displayName: path });
          }
          // structured variables have component variables too
          next.push({ nodeId: ref.nodeId as NodeId, path });
        }
      });
      if (variables.length >= limit) return { variables, truncated: true };
      level = next;
    }
    return { variables, truncated: false };
  }

  /** monitor several variables, a few at a time; returns how many were added */
  public async monitorVariables(variables: ChildVariable[], concurrency = 8): Promise<number> {
    const before = this.monitoredNodes.size;
    const queue = variables.filter((v) => !this.monitoredNodes.has(v.nodeId.toString()));
    const worker = async () => {
      for (let v = queue.shift(); v; v = queue.shift()) {
        await this.monitor_item({ node: { nodeId: v.nodeId, displayName: v.displayName } } as TreeItem).catch(() => undefined);
      }
    };
    await Promise.all(Array.from({ length: concurrency }, worker));
    return this.monitoredNodes.size - before;
  }

  private setConnectionState(kind: ConnectionStateKind, attempts = 0): void {
    const previous = this.connectionState;
    if (previous.kind === kind && previous.attempts === attempts) return;
    this.connectionState = { kind, attempts, since: previous.kind === kind ? previous.since : new Date() };
    this.emit("connectionStateChanged", this.connectionState);
  }

  /** true when the node is in the Monitored Items list */
  public isMonitored(nodeId: NodeId | string): boolean {
    return this.monitoredNodes.has(nodeId.toString());
  }

  /** the number of monitored items, including the ones waiting for a reconnection */
  public get monitoredItemCount(): number {
    return this.monitoredNodes.size + this.nodesToRestore.length;
  }

  /** the monitored node of the n-th row of the Monitored Items list, with its last DataValue */
  public monitoredNodeAt(index: number): any | undefined {
    const key = this.monitoredNodeIdAt(index);
    return key ? this.monitoredNodes.get(key) : undefined;
  }

  /** the rows of the Monitored Items list: name, NodeId, value, range */
  public monitoredRows(): string[][] {
    return this.monitoredItemsListData;
  }

  /** the monitored nodes, in the order of the Monitored Items list */
  public monitoredList(): any[] {
    return this.monitoredItemsListData.map((row) => this.monitoredNodes.get(row[1])).filter(Boolean);
  }

  /** the publishing interval the server gave to the subscription, in ms */
  public get publishingInterval(): number | undefined {
    return this.subscription?.publishingInterval;
  }

  /** the parameters of a monitored item: what was asked, and what the server uses */
  public monitoredItemDetails(nodeId: string): MonitoredItemDetails | undefined {
    const node = this.monitoredNodes.get(nodeId);
    const item: ClientMonitoredItem | undefined = node?.monitoredItem;
    if (!item) return undefined;
    return {
      name: String(node.displayName ?? node.browseName ?? nodeId),
      nodeId,
      unit: node.eu?.unit,
      settings: { ...DEFAULT_MONITORING_SETTINGS, ...node.monitoring },
      revised: { samplingInterval: item.monitoringParameters.samplingInterval, queueSize: item.monitoringParameters.queueSize },
      monitoredItemId: item.monitoredItemId,
      subscriptionId: this.subscription?.subscriptionId,
      publishingInterval: this.publishingInterval,
    };
  }

  /** the fastest sampling the server promises for a variable, in ms; undefined when it does not say */
  public async readMinimumSamplingInterval(nodeId: string): Promise<number | undefined> {
    const dataValue = await this.session?.read({ nodeId, attributeId: AttributeIds.MinimumSamplingInterval }).catch(() => undefined);
    const value = dataValue?.statusCode.isGood() ? dataValue.value?.value : undefined;
    return typeof value === "number" && value >= 0 ? value : undefined;
  }

  /**
   * Change the parameters of a monitored item in place (ModifyMonitoredItems,
   * then SetMonitoringMode when the mode changes). They are kept when the item
   * is created again on another session.
   */
  public async modifyMonitoredItem(nodeId: string, settings: MonitoringSettings): Promise<ModifyMonitoringResult> {
    const node = this.monitoredNodes.get(nodeId);
    const item: ClientMonitoredItem | undefined = node?.monitoredItem;
    if (!item || !this.session) return { ok: false, reason: "this node is not monitored any more" };
    const previous: MonitoringSettings = { ...DEFAULT_MONITORING_SETTINGS, ...node.monitoring };
    try {
      const parameters = toMonitoringParameters(settings, !!item.monitoringParameters.filter);
      const result = await item.modify(parameters);
      if (result.statusCode.isNotGood()) throw new Error(result.statusCode.name);
      // modify() leaves the parameters of the client's item as they were: they are the ones used after a lost connection
      const used = item.monitoringParameters;
      used.samplingInterval = result.revisedSamplingInterval;
      used.queueSize = result.revisedQueueSize;
      used.discardOldest = settings.discardOldest;
      used.filter = (parameters.filter as any) ?? null;
      node.monitoring = { ...settings, monitoringMode: previous.monitoringMode };

      if (settings.monitoringMode !== previous.monitoringMode) {
        const status = (await item.setMonitoringMode(settings.monitoringMode)) as StatusCode | undefined;
        if (status && status.isNotGood()) throw new Error(status.name);
        node.monitoring.monitoringMode = settings.monitoringMode;
      }
    } catch (err) {
      return { ok: false, reason: refusedReason((err as Error).message) };
    } finally {
      this.emit("monitoredItemListUpdated", this.monitoredItemsListData);
    }
    return { ok: true, details: this.monitoredItemDetails(nodeId)! };
  }

  /** the NodeId of the n-th row of the Monitored Items list */
  public monitoredNodeIdAt(index: number): string | undefined {
    return this.monitoredItemsListData[index]?.[1];
  }

  /** true when the SecureChannel uses one of the ECC security policies */
  public isEcc(): boolean {
    return describePolicy(this.securityPolicy).family === "ecc";
  }

  /** the client certificate the server sees for the current security policy */
  public getActiveClientCertificateFile(): string {
    const family = this.isEcc() ? "ecc" : "rsa";
    const cert = this.clientCertificates.find((c) => c.family === family);
    return cert?.certificateFile || this.client?.certificateFile || "";
  }

  public getConnectionInfo() {
    return {
      endpointUrl: this.endpointUrl,
      securityMode: this.securityMode,
      securityPolicy: this.securityPolicy as string,
      isEcc: this.isEcc(),
      connected: !!this.session,
      identity: describeUserIdentity(this.userIdentity),
      activeCertificateFile: this.getActiveClientCertificateFile(),
      clientCertificates: this.clientCertificates,
    };
  }

  /** the endpoints of the server, without a session: works when connecting failed */
  public async discoverServerEndpoints(timeout = 5000): Promise<EndpointReport> {
    if (!this.clientParameters) {
      throw new Error("discoverServerEndpoints called before initialize");
    }
    return discoverEndpoints(this.endpointUrl, { ...this.clientParameters, timeout });
  }

  /** the endpoints of the server we are connected to (GetEndpoints on the current channel) */
  public async getEndpointReport(): Promise<EndpointReport> {
    if (!this.client) {
      throw new Error("not connected");
    }
    const endpoints = await this.client.getEndpoints();
    return buildEndpointReport(this.endpointUrl, endpoints);
  }

  public async disconnect(): Promise<void> {
    this.setConnectionState("disconnected");
    if (this.session) {
      const session = this.session;
      this.session = undefined;
      this.subscription = undefined;
      this.subscriptionRequest = undefined;
      this.subscriptionFailure = undefined;
      this.alarmsRequest = undefined;
      this.alarmsFailure = undefined;
      await session.close().catch(() => undefined);
    }
    await this.client?.disconnect();
  }

  /** The DataTypes of the server this session is connected to. */
  public get dataTypes(): DataTypes {
    if (!this.session) throw new Error("not connected");
    if (this.dataTypesOf?.session !== this.session) {
      this.dataTypesOf = { session: this.session, types: new DataTypes(this.session, (id) => this.getEnumerationMap(id)) };
    }
    return this.dataTypesOf.types;
  }

  /** What the write dialog needs about a Variable: its type, its rights and its value. */
  public async readForWriting(nodeId: NodeId): Promise<WritableVariable> {
    if (!this.session) throw new Error("not connected");
    const [value, dataType, valueRank, arrayDimensions, accessLevel, userAccessLevel, displayName] = await this.session.read(
      [
        AttributeIds.Value,
        AttributeIds.DataType,
        AttributeIds.ValueRank,
        AttributeIds.ArrayDimensions,
        AttributeIds.AccessLevel,
        AttributeIds.UserAccessLevel,
        AttributeIds.DisplayName,
      ].map((attributeId) => ({ nodeId, attributeId }))
    );
    if (!(dataType.value?.value instanceof NodeId)) {
      throw new Error(`the server does not give the DataType of ${nodeId.toString()} (${dataType.statusCode.name})`);
    }
    const writable = (level: DataValue) => level.value?.value === undefined || level.value.value === null || (level.value.value & AccessLevelFlag.CurrentWrite) !== 0;
    return {
      nodeId,
      name: displayName.value?.value?.text ?? nodeId.toString(),
      type: await this.dataTypes.describe(dataType.value.value),
      valueRank: valueRank.value?.value ?? -1,
      arrayDimensions: arrayDimensions.value?.value,
      writable: writable(accessLevel),
      userWritable: writable(userAccessLevel),
      variant: value.value,
      statusCode: value.statusCode,
    };
  }

  /** Write the Value attribute, whole. */
  public async writeValue(nodeId: NodeId, value: Variant): Promise<StatusCode> {
    if (!this.session) throw new Error("not connected");
    const statusCode = await this.session.write({ nodeId, attributeId: AttributeIds.Value, value: { value } });
    this.emit("nodeChanged", nodeId);
    return statusCode;
  }

  public async extractBrowsePath(nodeId: NodeId): Promise<string> {
    return await extractBrowsePath(this.session!, nodeId);
  }
  public async monitor_item(treeItem: TreeItem) {
    if (!this.session) return;
    const subscription = await this.create_subscription();
    if (!subscription || !this.session) return;
    const node = treeItem.node;
    const key = node.nodeId.toString();
    if (this.monitoredNodes.has(key)) return;
    this.monitoredNodes.set(key, node);

    // Fetch DataType if not already present on the node
    if (!node.dataTypeNodeId) {
      try {
        const dataValue = await this.session.read({
          nodeId: node.nodeId,
          attributeId: AttributeIds.DataType
        });
        if (dataValue.statusCode === StatusCodes.Good) {
          node.dataTypeNodeId = dataValue.value.value;
        }
      } catch (err) {
        // ignore
      }
    }

    // a unit and a range make the value easier to read: "23.5 °C" and a gauge
    if (!node.eu) {
      node.eu = await this.getEngineeringInfo(node.nodeId).catch(() => ({}));
    }

    const monitoring: MonitoringSettings = { ...DEFAULT_MONITORING_SETTINGS, ...node.monitoring };
    subscription.monitor(
      {
        nodeId: node.nodeId,
        attributeId: AttributeIds.Value,
        //, dataEncoding: { namespaceIndex: 0, name:null }
      },
      toMonitoringParameters(monitoring),
      TimestampsToReturn.Both,
      monitoring.monitoringMode,
      (err: Error | null, monitoredItem?: ClientMonitoredItem) => {
        if (this.monitoredNodes.get(key) !== node || this.subscription !== subscription) {
          // removed from the list, or on another session, before the server answered
          monitoredItem?.terminate().catch(() => undefined);
          return;
        }
        if (err || !monitoredItem) {
          this.monitoredNodes.delete(key);
          // no answer from the server: the connection is lost, ask again once it is back
          if (err && !(err as any).response && !this.nodesToRestore.includes(node)) this.nodesToRestore.push(node);
          console.log("cannot create monitored item", err ? err.message : "unknown error");
          return;
        }

        node.monitoredItem = monitoredItem;
        node.monitoring = monitoring;
        node.lastDataValue = undefined;

        const monitoredItemData = [node.displayName, node.nodeId.toString(), "…", formatRangeCell(null, node.eu)];

        this.monitoredItemsListData.push(monitoredItemData);

        this.emit("monitoredItemListUpdated", this.monitoredItemsListData);
        //   xxx                monitoredItemsList.setRows(monitoredItemsListData);

        monitoredItem.on("changed", async (dataValue: DataValue) => {
          node.lastDataValue = dataValue;
          this.changeCount++;
          // binary and long values are summarised: raw bytes would garble the terminal
          console.log(" value ", node.displayName ?? node.browseName, node.nodeId.toString(), " changed to ", green(formatValueCell(dataValue.value, 100)));

          let enumStr: string | null = null;
          if (node.dataTypeNodeId && dataValue.value && typeof dataValue.value.value === "number") {
             enumStr = await this.getEnumerationMaybe(node.dataTypeNodeId, dataValue.value.value);
          }

          const value = withUnit(formatValueCell(dataValue.value, MONITORED_VALUE_WIDTH), node.eu);
          // a bad status comes without a value most of the time; an uncertain one with its last value
          node.valueText = enumStr || (dataValue.value && dataValue.value.dataType !== DataType.Null ? value : "—");
          if (!dataValue.statusCode.isGood() && !dataValue.statusCode.isGoodish()) {
            node.valueAsString = dataValue.statusCode.name;
          } else if (enumStr) {
            node.valueAsString = enumStr;
          } else {
            node.valueAsString = value;
          }
          monitoredItemData[2] = node.valueAsString;
          monitoredItemData[3] = formatRangeCell(dataValue.value, node.eu);

          this.emit("monitoredItemChanged", this.monitoredItemsListData, node, dataValue);
        });
      }
    );
  }

  public unmonitor_item(treeItem: TreeItem) {
    return this.unmonitorNodeId(treeItem.node.nodeId.toString());
  }

  /** stop monitoring a node, by its NodeId string; false when it was not monitored */
  public unmonitorNodeId(key: string): boolean {
    const waiting = this.nodesToRestore.length;
    this.nodesToRestore = this.nodesToRestore.filter((n) => n.nodeId.toString() !== key);
    const node = this.monitoredNodes.get(key);
    if (!node) {
      return this.nodesToRestore.length < waiting;
    }
    this.monitoredNodes.delete(key);
    const index = this.monitoredItemsListData.findIndex((entry) => entry[1] === key);
    if (index > -1) {
      this.monitoredItemsListData.splice(index, 1);
    }
    const monitoredItem: ClientMonitoredItem | undefined = node.monitoredItem;
    node.monitoredItem = null;
    node.monitoring = undefined; // monitored again later, it starts from the defaults
    this.emit("monitoredItemListUpdated", this.monitoredItemsListData);
    monitoredItem?.terminate().catch(() => undefined);
    return true;
  }

  /**
   * Follow the alarms of the server, and again on each new session. Never throws:
   * false when the server refused (`alarmsFailure` says why); the next call tries again.
   */
  public async installAlarmMonitoring(): Promise<boolean> {
    this.alarmsWanted = true;
    const session = this.session;
    if (!session) return false;
    if (this.alarmsRequest?.session !== session) this.alarmsRequest = { session, done: this.followAlarms(session) };
    return this.alarmsRequest.done;
  }

  private async followAlarms(session: ClientSession): Promise<boolean> {
    try {
      const alarms = await installAlarmMonitoring(session);
      if (session !== this.session) return false; // disconnected meanwhile
      this.alarmsFailure = undefined;
      this.clientAlarms = alarms;
      alarms.on("alarmChanged", () => {
        if (alarms !== this.clientAlarms) return;
        alarms.purgeUnusedAlarms();
        this.emit("alarmChanged", alarms);
      });
      this.emit("alarmChanged", alarms); // the alarms of the previous session are gone
      return true;
    } catch (err) {
      // node-opcua keeps its unfinished list on the session, and would return it, for ever empty, to the next call
      const unfinished = session as any;
      await unfinished.$subscriptionForAlarmList?.terminate().catch(() => undefined);
      unfinished.$subscriptionForAlarmList = unfinished.$clientAlarmList = undefined;
      if (session !== this.session) return false;
      this.alarmsRequest = undefined;
      this.alarmsFailure = refusalReason(err);
      console.log("Cannot follow the alarms:", explainRefusal(this.alarmsFailure));
      this.emit("alarmChanged", this.clientAlarms); // the panel says why
      return false;
    }
  }

  /** the user the session runs as: "Anonymous", "UserName operator", "X509 certificate" */
  public get currentUser(): string {
    return describeUserIdentity(this.userIdentity);
  }

  /** the user token types the endpoint of the session accepts (Anonymous, UserName, Certificate, IssuedToken) */
  public acceptedUserTokenTypes(): UserTokenType[] {
    const endpoint = (this.session as any)?.endpoint ?? (this.client as any)?.endpoint;
    const tokens: { tokenType: UserTokenType }[] = endpoint?.userIdentityTokens ?? [];
    return [...new Set(tokens.map((t) => t.tokenType))];
  }

  /**
   * Re-activate the session as another user (OPC UA ActivateSession), without
   * a new connection: subscriptions and monitored items stay. When the server
   * refuses the new identity, the session keeps the previous one and the
   * reason (BadIdentityTokenRejected, BadUserAccessDenied, …) is returned.
   */
  public async switchUser(identity: UserIdentityInfo): Promise<SwitchUserResult> {
    const session = this.session as any;
    if (!session || !this.client) {
      return { ok: false, reason: "not connected" };
    }
    const previous = session.userIdentityInfo;
    try {
      const client = session._client ?? this.client;
      if (typeof client._activateSession === "function") {
        // the activation changeUser() wraps: it keeps the server's reason, which changeUser turns into BadUserAccessDenied
        await new Promise<void>((resolve, reject) => client._activateSession(session, identity, (err: Error | null) => (err ? reject(err) : resolve())));
      } else {
        const status: StatusCode = await session.changeUser(identity);
        if (!status.isGood()) throw new Error(status.name);
      }
    } catch (err) {
      session.userIdentityInfo = previous;
      return { ok: false, reason: activationFailureReason(err as Error) };
    }
    session.userIdentityInfo = identity;
    // a reconnection after this re-activates the session as the new user too
    this.userIdentity = identity;
    console.log(chalk.green("✔ now running as " + this.currentUser));
    this.emit("userChanged", this.currentUser);
    return { ok: true };
  }

  /** the namespace table, with each namespace's version and publication date when the server publishes them */
  public async readNamespaces(): Promise<NamespaceInfo[]> {
    if (!this.session) return [];
    return await readNamespaces(this.session);
  }

  /** status, capabilities, limits and diagnostics of the server, in one Read */
  public async readServerSnapshot(): Promise<ServerSnapshot | undefined> {
    if (!this.session) return undefined;
    return await readServerSnapshot(this.session);
  }

  /** who is connected: the sessions, their security and their subscriptions, as the server reports them */
  public async readSessionsDiagnostics(): Promise<SessionsDiagnostics | undefined> {
    if (!this.session) return undefined;
    return await readSessionsDiagnostics(this.session);
  }

  /** every capability and operation limit of the server */
  public async readAllLimits(): Promise<{ name: string; value: number; nodeId: NodeId }[]> {
    if (!this.session) return [];
    return await readAllLimits(this.session);
  }

  /** follow the server status and diagnostics while the server panel is open; resolves with a stop function */
  public async watchServer(onChange: (name: ServerVariable, value: any) => void): Promise<() => Promise<void>> {
    const subscription = this.session && (await this.create_subscription());
    if (!subscription) return async () => undefined;
    return await watchServerVariables(subscription, onChange);
  }

  /** what this client did on the connection, for the server panel */
  public clientStatistics(): ClientStatistics {
    const session = this.session as any;
    return {
      sessionId: session?.sessionId?.toString(),
      sessionTimeoutMs: session?.timeout,
      user: this.currentUser,
      subscriptions: this.subscription ? 1 : 0,
      monitoredItems: this.monitoredItemCount,
      transactionCount: this.data?.transactionCount ?? 0,
      sentBytes: this.data?.sentBytes ?? 0,
      receivedBytes: this.data?.receivedBytes ?? 0,
      tokenRenewalCount: this.data?.tokenRenewalCount ?? 0,
      reconnectionCount: this.data?.reconnectionCount ?? 0,
    };
  }

  /** the alarms and conditions received so far (one per condition) */
  public alarms(): ClientAlarm[] {
    return this.clientAlarms.alarms();
  }

  /**
   * Acknowledge, confirm or comment an alarm (OPC UA Part 9 Acknowledge, Confirm
   * and AddComment methods), with an optional comment. Resolves with the status
   * code of the method call: Good, or why the server refused it
   * (BadConditionBranchAlreadyAcked, BadConditionBranchAlreadyConfirmed, BadUserAccessDenied, …).
   */
  public async alarmAction(alarm: ClientAlarm, action: AlarmAction, comment: string): Promise<StatusCode> {
    if (!this.session) {
      return StatusCodes.BadSessionIdInvalid;
    }
    switch (action) {
      case "acknowledge":
        return await alarm.acknowledge(this.session, comment);
      case "confirm":
        return await alarm.confirm(this.session, comment);
      case "comment":
        return await this.session.addCommentCondition(alarm.conditionId, alarm.eventId, comment);
    }
  }

  /**
   * Attempts to resolve a numeric value to its enumeration string.
   * Checks if the DataType NodeId is a subtype of Enumeration by:
   * 1. Fast path: looking up standard enumerations in the factory
   * 2. Server path: browsing the DataType node for EnumStrings or EnumValues properties
   */
  public async getEnumerationMaybe(
    dataTypeNodeId: NodeId,
    value: number
  ): Promise<string | null> {
    const key = dataTypeNodeId.toString();

    // 1. Check Cache first
    if (this.enumDefinitionCache.has(key)) {
      const map = this.enumDefinitionCache.get(key);
      if (map) {
        return map.get(value) ?? null;
      }
      // if map is null, it means we already tried and it's not an enum or failed
      return null;
    }

    // 2. Fast path: check standard factory for known enumerations (ns=0)
    if (dataTypeNodeId.namespace === 0) {
      const enumName = DataTypeIdsToString[dataTypeNodeId.value.toString()];
      if (enumName) {
        const factory = getStandardDataTypeFactory();
        if (factory.hasEnumeration(enumName)) {
          const enumeration = factory.getEnumeration(enumName);
          if (enumeration) {
            const item = enumeration.typedEnum.get(value);
            if (item) return item.key;
          }
        }
      }
    }

    // 3. Server path: browse the DataType node for EnumStrings or EnumValues
    const enumMap = await this.getEnumerationMap(dataTypeNodeId);
    return enumMap ? enumMap.get(value) ?? null : null;
  }

  /**
   * The values and names of an enumeration DataType, read from its EnumStrings or
   * EnumValues property; null for a DataType that is not an enumeration.
   */
  public async getEnumerationMap(dataTypeNodeId: NodeId): Promise<Map<number, string> | null> {
    const key = dataTypeNodeId.toString();
    if (this.enumDefinitionCache.has(key)) {
      return this.enumDefinitionCache.get(key) ?? null;
    }
    if (!this.session) return null;

    try {
      const browseResult = await this.session.browse({
        nodeId: dataTypeNodeId,
        referenceTypeId: "HasProperty",
        includeSubtypes: true,
        browseDirection: BrowseDirection.Forward,
        resultMask: 0x3f,
      });

      if (!browseResult.references || browseResult.references.length === 0) {
        this.enumDefinitionCache.set(key, null);
        return null;
      }

      let enumMap: Map<number, string> | null = null;

      for (const ref of browseResult.references) {
        const name = ref.browseName.name;

        if (name === "EnumStrings") {
          // EnumStrings: array of LocalizedText indexed by enum value
          const dv = await this.session!.read({
            nodeId: ref.nodeId,
            attributeId: AttributeIds.Value,
          });
          if (dv.value?.value && Array.isArray(dv.value.value)) {
            enumMap = new Map();
            const strings = dv.value.value;
            for (let i = 0; i < strings.length; i++) {
              const lt = strings[i];
              enumMap.set(i, lt.text ?? lt.toString());
            }
            break;
          }
        }

        if (name === "EnumValues") {
          // EnumValues: array of EnumValueType { value: Int64, displayName: LocalizedText }
          const dv = await this.session!.read({
            nodeId: ref.nodeId,
            attributeId: AttributeIds.Value,
          });
          if (dv.value?.value && Array.isArray(dv.value.value)) {
            enumMap = new Map();
            for (const ev of dv.value.value) {
              const evValue = Array.isArray(ev.value) ? ev.value[1] : ev.value;
              enumMap.set(Number(evValue), ev.displayName?.text ?? ev.displayName?.toString());
            }
            break;
          }
        }
      }

      this.enumDefinitionCache.set(key, enumMap);
      return enumMap;

    } catch (err) {
      // ignore
    }

    return null;
  }


  /** Everything the method call dialog needs about a method: its object, arguments and permissions. */
  public async getMethodInfo(methodId: NodeId, parentNodeId?: NodeId): Promise<MethodInfo> {
    if (!this.session) {
      throw new Error("not connected");
    }
    const session = this.session;

    // the object to call the method on: an object that has the method as a component.
    // The tree parent is used when it is one of them (a method can be shared by several objects).
    let objectId: NodeId | undefined;
    const owners = await session.browse({
      nodeId: methodId,
      referenceTypeId: "HasComponent",
      includeSubtypes: true,
      browseDirection: BrowseDirection.Inverse,
      resultMask: 0x3f,
    });
    const ownerIds = (owners.references || []).map((r) => r.nodeId as NodeId);
    if (parentNodeId && ownerIds.some((id) => sameNodeId(id, parentNodeId))) {
      objectId = parentNodeId;
    } else {
      objectId = ownerIds[0] ?? parentNodeId;
    }

    const [methodName, objectName] = await Promise.all([
      this.getBrowseNameMaybe(methodId),
      objectId ? this.getBrowseNameMaybe(objectId) : Promise.resolve(""),
    ]);
    const flags = await session.read([
      { nodeId: methodId, attributeId: AttributeIds.Executable },
      { nodeId: methodId, attributeId: AttributeIds.UserExecutable },
    ]);

    const definition = await session.getArgumentDefinition(methodId);
    const describe = async (args: typeof definition.inputArguments): Promise<MethodArgumentInfo[]> =>
      Promise.all(
        (args || []).map(async (arg) => {
          const dataTypeId = arg.dataType;
          let dataType: DataType = DataType.Null;
          try {
            dataType = await findBasicDataType(session as any, dataTypeId);
          } catch {
            // unknown DataType: the dialog says it cannot build such a value
          }
          const enumValues = dataType === DataType.Int32 ? await this.getEnumerationMap(dataTypeId) : null;
          return {
            name: arg.name || "",
            description: arg.description?.text || "",
            dataTypeId,
            dataTypeName: await this.getBrowseNameMaybe(dataTypeId),
            dataType,
            valueRank: arg.valueRank,
            type: await this.dataTypes.describe(dataTypeId).catch(() => undefined),
            enumValues: enumValues && enumValues.size ? enumValues : undefined,
          };
        })
      );

    return {
      methodId,
      methodName,
      objectId,
      objectName,
      executable: flags[0].value?.value !== false,
      userExecutable: flags[1].value?.value !== false,
      inputArguments: await describe(definition.inputArguments),
      outputArguments: await describe(definition.outputArguments),
    };
  }

  /** Call a method with input arguments that the dialog has already parsed. */
  public async callMethod(info: MethodInfo, inputArguments: Variant[]): Promise<MethodCallOutcome> {
    if (!this.session) {
      throw new Error("not connected");
    }
    if (!info.objectId) {
      throw new Error(`cannot find the object that ${info.methodName} belongs to`);
    }
    const started = Date.now();
    const result = await this.session.call({ objectId: info.objectId, methodId: info.methodId, inputArguments });
    return {
      statusCode: result.statusCode,
      inputArgumentResults: result.inputArgumentResults || [],
      outputArguments: result.outputArguments || [],
      durationMs: Date.now() - started,
    };
  }

  public async browseReferences(nodeId: NodeId): Promise<ReferenceDescription[]> {
    if (!this.session) return [];
    try {
      // all of them: a server may give them in several parts
      const results = await browseAll(this.session, {
        nodeId,
        browseDirection: BrowseDirection.Both,
        includeSubtypes: true,
        resultMask: 63,
      });
      return results.references || [];
    } catch (err) {
      console.log(err);
      return [];
    }
  }

  public async findPathToRoot(nodeId: NodeId): Promise<NodeId[]> {
    if (!this.session) return [];
    const path = [nodeId];
    let current = nodeId;
    const rootFolderId = resolveNodeId("RootFolder");
    try {
      while (!sameNodeId(current, rootFolderId)) {
        const results = await this.session!.browse({
          nodeId: current,
          referenceTypeId: "HierarchicalReferences",
          browseDirection: BrowseDirection.Inverse,
          includeSubtypes: true,
          resultMask: 63,
        });
        if (!results.references || results.references.length === 0) break;
        // Pick the first hierarchical parent
        current = NodeId.resolveNodeId(results.references[0].nodeId);
        path.unshift(current);
        if (path.length > 20) break; // Safety break
      }
    } catch (err) {
      console.log(err);
    }
    return path;
  }

  public async nodeExists(nodeId: NodeId): Promise<boolean> {
    if (!this.session) return false;
    try {
      const dv = await this.session.read({
        nodeId,
        attributeId: AttributeIds.NodeClass,
      });
      return dv.statusCode === StatusCodes.Good;
    } catch (err) {
      return false;
    }
  }

  public async parseNodeId(nodeIdStr: string): Promise<NodeId> {
    if (!this.session) {
      throw new Error("No active session");
    }

    nodeIdStr = nodeIdStr.trim();

    // 1. Handle nsi= by rewriting to ns=
    if (nodeIdStr.startsWith("nsi=")) {
      nodeIdStr = "ns=" + nodeIdStr.substring(4);
    }

    // 2. Handle nsu= format
    if (nodeIdStr.startsWith("nsu=")) {
      const semiColonIndex = nodeIdStr.indexOf(";");
      if (semiColonIndex === -1) {
        throw new Error("Invalid NodeId format. Missing ';' after namespace URI.");
      }
      const uri = nodeIdStr.substring(4, semiColonIndex);
      const identifierPart = nodeIdStr.substring(semiColonIndex + 1);

      // Read NamespaceArray
      const dataValue = await this.session.read({
        nodeId: "ns=0;i=2255",
        attributeId: AttributeIds.Value,
      });

      if (!dataValue || !dataValue.value || !Array.isArray(dataValue.value.value)) {
        throw new Error("Failed to read server NamespaceArray.");
      }

      const namespaceArray: string[] = dataValue.value.value;
      const index = namespaceArray.indexOf(uri);
      if (index === -1) {
        throw new Error(`Namespace URI '${uri}' not found on the server.`);
      }

      nodeIdStr = `ns=${index};${identifierPart}`;
    }

    try {
      return resolveNodeId(nodeIdStr);
    } catch (err: any) {
      throw new Error(`Invalid NodeId format: ${err.message}`);
    }
  }


  public async getBrowseNameMaybe(nodeId: NodeId): Promise<string> {
    const key = nodeId.toString();
    if (this.typeNameCache.has(key)) {
      return this.typeNameCache.get(key)!;
    }
    if (!this.session) return key;
    try {
      const dv = await this.session.read({
        nodeId,
        attributeId: AttributeIds.BrowseName,
      });
      if (dv.statusCode === StatusCodes.Good) {
        const name = dv.value.value.name || dv.value.value.toString();
        this.typeNameCache.set(key, name);
        return name;
      }
    } catch (err) {
      // ignore
    }
    return key;
  }

  private async getMultiStateStringMaybe(nodeId: NodeId, value: number): Promise<string | null> {
    const cacheKey = nodeId.toString();
    if (this.multiStateCache.has(cacheKey)) {
      const strings = this.multiStateCache.get(cacheKey)!;
      return strings[value] || null;
    }

    try {
      // Browse for EnumStrings property
      const browseResult = await this.session!.browse({
        nodeId,
        referenceTypeId: "HasProperty",
        browseDirection: BrowseDirection.Forward,
        resultMask: 63,
      });

      const enumStringsRef = browseResult.references?.find((r) => r.browseName.name === "EnumStrings");
      if (enumStringsRef) {
        const enumStringsValue = await this.session!.read({
          nodeId: enumStringsRef.nodeId,
          attributeId: AttributeIds.Value,
        });

        if (enumStringsValue.statusCode === StatusCodes.Good && Array.isArray(enumStringsValue.value.value)) {
          const enumStrings = enumStringsValue.value.value.map((v: any) => v.text || v.toString());
          this.multiStateCache.set(cacheKey, enumStrings);
          return enumStrings[value] || null;
        }
      }
    } catch (err) {
      // ignore
    }
    return null;
  }

  /** the unit and range of a variable (EngineeringUnits and EURange properties), cached */
  public async getEngineeringInfo(nodeId: NodeId): Promise<EngineeringInfo> {
    const { unit, low, high } = await this.getEURangeAndEngineeringUnitsMaybe(nodeId);
    return { unit, low, high };
  }

  private async getEURangeAndEngineeringUnitsMaybe(nodeId: NodeId): Promise<EUProperties> {
    const key = nodeId.toString();
    if (this.euPropertiesCache.has(key)) {
      return this.euPropertiesCache.get(key)!;
    }

    const result: EUProperties = {};

    if (!this.session) {
      return result;
    }

    try {
      const browseResult = await this.session.browse({
        nodeId,
        referenceTypeId: "HasProperty",
        browseDirection: BrowseDirection.Forward,
        includeSubtypes: true,
        resultMask: 63,
      });

      if (browseResult.references && browseResult.references.length > 0) {
        for (const ref of browseResult.references) {
          const name = ref.browseName.name;
          if (name === "EURange") {
            try {
              const dv = await this.session.read({
                nodeId: ref.nodeId,
                attributeId: AttributeIds.Value,
              });
              if (dv.statusCode === StatusCodes.Good && dv.value?.value) {
                const val = dv.value.value;
                if (typeof val === "object" && val !== null && "low" in val && "high" in val) {
                  result.euRange = `[ ${val.low}, ${val.high} ]`;
                  if (typeof val.low === "number" && typeof val.high === "number") {
                    result.low = val.low;
                    result.high = val.high;
                  }
                }
              }
            } catch (e) {
              // ignore
            }
          } else if (name === "EngineeringUnits") {
            try {
              const dv = await this.session.read({
                nodeId: ref.nodeId,
                attributeId: AttributeIds.Value,
              });
              if (dv.statusCode === StatusCodes.Good && dv.value?.value) {
                const val = dv.value.value;
                if (typeof val === "object" && val !== null) {
                  if (val.displayName && typeof val.displayName === "object") {
                    result.engineeringUnits = val.displayName.text || val.displayName.toString();
                  } else if (val.displayName) {
                    result.engineeringUnits = val.displayName.toString();
                  }
                  if (result.engineeringUnits && result.engineeringUnits !== "null") {
                    result.unit = result.engineeringUnits;
                  }
                }
              }
            } catch (e) {
              // ignore
            }
          }
        }
      }
    } catch (err) {
      // ignore
    }

    this.euPropertiesCache.set(key, result);
    return result;
  }

  public async readNodeAttributes(nodeId: NodeId): Promise<{ attribute: string; text: string }[]> {
    if (!this.session) {
      return [];
    }
    const nodesToRead: ReadValueIdOptions[] = attributeKeys.map((attributeIdName: string) => ({
      nodeId,
      attributeId: ((AttributeIds as any)[attributeIdName as any]) as AttributeIds,
    }));

    try {

      const dataValues = await this.session!.read(nodesToRead);
      const results: { attribute: string, text: string }[] = [];

      let dataTypeNodeId: NodeId | null = null;
      const dataTypeIdx = nodesToRead.findIndex(n => n.attributeId === AttributeIds.DataType);
      if (dataTypeIdx >= 0 && dataValues[dataTypeIdx].statusCode === StatusCodes.Good) {
        dataTypeNodeId = dataValues[dataTypeIdx].value.value;
      }

      let nodeClass: NodeClass | null = null;
      const nodeClassIdx = nodesToRead.findIndex(n => n.attributeId === AttributeIds.NodeClass);
      if (nodeClassIdx >= 0 && dataValues[nodeClassIdx].statusCode === StatusCodes.Good) {
        nodeClass = dataValues[nodeClassIdx].value.value as NodeClass;
      }

      // Pre-resolve enumeration string for the Value attribute
      let resolvedEnumString: string | null = null;
      if (dataTypeNodeId) {
        const valueAttrIdx = nodesToRead.findIndex(n => n.attributeId === AttributeIds.Value);
        if (valueAttrIdx >= 0 && dataValues[valueAttrIdx].statusCode === StatusCodes.Good) {
          const v = dataValues[valueAttrIdx].value?.value;
          if (typeof v === "number") {
            resolvedEnumString = await this.getEnumerationMaybe(dataTypeNodeId, v);
            if (!resolvedEnumString) {
              resolvedEnumString = await this.getMultiStateStringMaybe(nodeId, v);
            }
          }
        }
      }

      for (let i = 0; i < nodesToRead.length; i++) {
        const nodeToRead = nodesToRead[i];
        const dataValue = dataValues[i];

        if (dataValue.statusCode !== StatusCodes.Good && nodeToRead.attributeId !== AttributeIds.Value) {
          continue;
        }

        if (nodeToRead.attributeId === AttributeIds.Value) {
          if (nodeClass === NodeClass.Variable || nodeClass === NodeClass.VariableType) {
            let valueText = dataValueValueToString(dataValue, resolvedEnumString);
            let euRange: string | undefined;
            let engineeringUnits: string | undefined;
            try {
              const props = await this.getEURangeAndEngineeringUnitsMaybe(nodeId);
              euRange = props.euRange;
              engineeringUnits = props.engineeringUnits;
            } catch (err) {
              // ignore
            }

            if (engineeringUnits) {
              valueText += " " + engineeringUnits;
            }

            // Push separate entries for a better UX
            results.push({
              attribute: "Value",
              text: valueText
            });
            if (euRange) {
              results.push({
                attribute: "EURange",
                text: euRange
              });
            }
            results.push({
              attribute: "StatusCode",
              text: dataValue.statusCode ? dataValue.statusCode.toString() : "Good"
            });
            if (dataValue.sourceTimestamp && dataValue.sourceTimestamp.getTime() !== 0) {
              let src = dataValue.sourceTimestamp.toISOString();
              if (dataValue.sourcePicoseconds !== undefined && dataValue.sourcePicoseconds !== 0) {
                src += " ns:" + dataValue.sourcePicoseconds;
              }
              results.push({ attribute: "SourceTimestamp", text: src });
            }
            if (dataValue.serverTimestamp && dataValue.serverTimestamp.getTime() !== 0) {
              let srv = dataValue.serverTimestamp.toISOString();
              if (dataValue.serverPicoseconds !== undefined && dataValue.serverPicoseconds !== 0) {
                srv += " ns:" + dataValue.serverPicoseconds;
              }
              results.push({ attribute: "ServerTimestamp", text: srv });
            }
          }
        } else {
          const s = toString1(nodeToRead.attributeId!, dataValue, dataTypeNodeId, null);
          results.push({
            attribute: attributeIdToString[nodeToRead.attributeId!],
            text: s,
          });
        }
      }
      return results;
    } catch (err) {
      console.log(err);
      return [];
    }
  }

public async expand_opcua_node(node: any): Promise<NodeChild[]> {
    if (!this.session) {
      throw new Error("No Session yet");
    }
    if (this.session.isReconnecting) {
      throw new Error("Session is not available (reconnecting)");
    }

    const children: NodeChild[] = [];

    let nodesToBrowse;
    const isTypeNode = node && (
      node.nodeClass === NodeClass.ObjectType ||
      node.nodeClass === NodeClass.VariableType ||
      node.nodeClass === NodeClass.DataType ||
      node.nodeClass === NodeClass.ReferenceType
    );
    if (this.subtypeMode && isTypeNode) {
        nodesToBrowse = [
            {
                nodeId: node.nodeId,
                referenceTypeId: "HasSubtype",
                includeSubtypes: true,
                browseDirection: BrowseDirection.Forward,
                resultMask: 0x3f,
            }
        ];
    } else {
        nodesToBrowse = [
            {
                nodeId: node.nodeId,
                referenceTypeId: "Organizes",
                includeSubtypes: true,
                browseDirection: BrowseDirection.Forward,
                resultMask: 0x3f,
            },
            {
                nodeId: node.nodeId,
                referenceTypeId: "Aggregates",
                includeSubtypes: true,
                browseDirection: BrowseDirection.Forward,
                resultMask: 0x3f,
            },
            {
                nodeId: node.nodeId,
                referenceTypeId: "HasSubtype",
                includeSubtypes: true,
                browseDirection: BrowseDirection.Forward,
                resultMask: 0x3f,
            },
        ];
    }

    try {
      const results = await browseAll(this.session, nodesToBrowse);

      const seenNodes: Set<string> = new Set();
      for (const result of results) {
        if (result.references) {
          for (const ref of result.references) {
            const nodeIdStr = ref.nodeId.toString();
            if (seenNodes.has(nodeIdStr)) continue;
            seenNodes.add(nodeIdStr);

            children.push({
              arrow: referenceToSymbol(ref) + symbol(ref)[0],
              displayName: ref.displayName.text || ref.browseName.toString(),
              nodeId: ref.nodeId,
              nodeClass: ref.nodeClass as number,
              typeDefinition: ref.typeDefinition,
            });
          }
        }
      }

      // Resolve type names
      const typesToRead: { nodeId: NodeId; index: number }[] = [];
      for (let i = 0; i < children.length; i++) {
        const child = children[i] as any;
        if (child.typeDefinition && !child.typeDefinition.isEmpty()) {
          const typeNodeId = NodeId.resolveNodeId(child.typeDefinition);
          const cacheKey = typeNodeId.toString();
          if (this.typeNameCache.has(cacheKey)) {
            child.typeDefinitionName = this.typeNameCache.get(cacheKey);
          } else {
            typesToRead.push({ nodeId: typeNodeId, index: i });
          }
        }
      }

      if (typesToRead.length > 0) {
        // Read browse names of types in batch
        const nodesToRead = typesToRead.map((t) => ({
          nodeId: t.nodeId,
          attributeId: AttributeIds.BrowseName,
        }));
        const dataValues = await this.session!.read(nodesToRead);
        for (let j = 0; j < dataValues.length; j++) {
          const dv = dataValues[j];
          const typeNodeId = typesToRead[j].nodeId;
          const childIndex = typesToRead[j].index;
          let typeName = "";
          if (dv.statusCode === StatusCodes.Good && dv.value.value) {
            typeName = dv.value.value.name || dv.value.value.toString();
            this.typeNameCache.set(typeNodeId.toString(), typeName);
          }
          (children[childIndex] as any).typeDefinitionName = typeName;
        }
      }

      return children;
    } catch (err) {
      console.log(err);
      return [];
    }
  }
}
function invert<T extends { toString(): string }>(o: Record<string, T>) {
  const r: Record<string, string> = {};
  for (const [k, v] of Object.entries(o)) {
    r[v.toString()] = k;
  }
  return r;
}
const attributeIdToString = invert(AttributeIds);
const DataTypeIdsToString = invert(DataTypeIds);

function dataValueValueToString(dataValue: DataValue, resolvedEnumString?: string | null) {
  let s = "";
  if (!dataValue.value || dataValue.value.value === null) {
    s = "<???>";
  } else {
    const value = dataValue.value.value;
    switch (dataValue.value.arrayType) {
      case VariantArrayType.Scalar:
        if (resolvedEnumString) {
          s = resolvedEnumString + " (" + value + ")";
        } else if (typeof value === "number" || typeof value === "boolean" || typeof value === "string" || value instanceof Date || Buffer.isBuffer(value) || value instanceof LocalizedText) {
          // the value itself (all its digits), not the Variant's debug text
          s = typeof value === "number" ? String(value) : formatScalar(dataValue.value.dataType, value, 120);
        } else {
          s = dataValue.value.toString();
        }
        break;
      case VariantArrayType.Array:
        s = dataValue.value.toString();
        break;
      default:
        s = "";
        break;
    }
  }
  return s;
}

function toString1(attribute: AttributeIds, dataValue: DataValue | null, dataTypeNodeId?: NodeId | null, resolvedEnumString?: string | null) {
  if (!dataValue || !dataValue.value || !dataValue.value.hasOwnProperty("value")) {
    return "<null>";
  }
  const value = (dataValue.value as any).value;
  switch (attribute) {
    case AttributeIds.DataType: {
      const name = (value instanceof NodeId && value.namespace === 0) ? DataTypeIdsToString[value.value.toString()] : undefined;
      return (name || "undefined") + " (" + value.toString() + ")";
    }
    case AttributeIds.NodeClass:
      return NodeClass[value] + " (" + value + ")";
    case AttributeIds.IsAbstract:
    case AttributeIds.Historizing:
    case AttributeIds.EventNotifier:
      return value ? "true" : "false";
    case AttributeIds.WriteMask:
    case AttributeIds.UserWriteMask:
      return " (" + value + ")";
    case AttributeIds.DisplayName:
    case AttributeIds.Description:
      // a LocalizedText: its text, and its locale when it has one
      if (!value) {
        return "null";
      }
      return value instanceof LocalizedText ? (value.text ?? "") + (value.locale ? `  [${value.locale}]` : "") : value.toString();
    case AttributeIds.NodeId:
    case AttributeIds.BrowseName:
    case AttributeIds.ValueRank:
    case AttributeIds.ArrayDimensions:
    case AttributeIds.Executable:
    case AttributeIds.UserExecutable:
    case AttributeIds.MinimumSamplingInterval:
      if (!value) {
        return "null";
      }
      return value.toString();
    case AttributeIds.UserAccessLevel:
    case AttributeIds.AccessLevel:
      if (!value) {
        return "null";
      }
      return accessLevelFlagToString(value) + " (" + value + ")";
    default:
      return dataValueValueToString(dataValue, resolvedEnumString);
  }
}

