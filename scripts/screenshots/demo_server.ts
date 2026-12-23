/**
 * The OPC UA server the README screenshots are taken against: a small plant
 * with analog values (units and ranges), alarms, methods, a binary value, and
 * RSA and ECC endpoints. Values follow slow curves so that each run looks alike.
 */
import fs from "fs";
import os from "os";
import path from "path";
import {
  DataType,
  MessageSecurityMode,
  OPCUACertificateManager,
  OPCUAServer,
  SecurityPolicy,
  StatusCodes,
  Variant,
  makeRoles,
  nodesets,
  standardUnits,
} from "node-opcua";

export interface DemoServer {
  server: OPCUAServer;
  endpointUrl: string;
  nodeIds: Record<string, string>;
  stop(): Promise<void>;
}

export async function startDemoServer(port: number, folder: string): Promise<DemoServer> {
  const serverCertificateManager = new OPCUACertificateManager({ rootFolder: path.join(folder, "server-pki"), automaticallyAcceptUnknownCertificate: true });
  await serverCertificateManager.initialize();
  // the pictures are public: name the server after the demo, never after the machine that takes them
  const applicationUri = "urn:sterfive:demo-plant";
  const certificateFile = path.join(folder, "server-pki", "demo_plant.pem");
  await serverCertificateManager.createSelfSignedCertificate({
    applicationUri,
    outputFile: certificateFile,
    subject: "/CN=Demo Plant/O=Sterfive/L=Orleans/C=FR",
    dns: ["localhost"],
    startDate: new Date(),
    validity: 365 * 5,
  });
  const server = new OPCUAServer({
    port,
    // the AutoID types: the reader of the conveyor gives structures, with a union, an optional field and an array
    nodeset_filename: [nodesets.standard, nodesets.di, nodesets.autoId],
    hostname: "localhost",
    serverCertificateManager,
    certificateFile,
    privateKeyFile: path.join(folder, "server-pki", "own", "private", "private_key.pem"),
    securityModes: [MessageSecurityMode.None, MessageSecurityMode.Sign, MessageSecurityMode.SignAndEncrypt],
    securityPolicies: [
      SecurityPolicy.None,
      SecurityPolicy.Basic256Sha256,
      SecurityPolicy.Aes128_Sha256_RsaOaep,
      SecurityPolicy.Aes256_Sha256_RsaPss,
      SecurityPolicy.ECC_nistP256,
      SecurityPolicy.ECC_nistP256_AesGcm,
    ],
    buildInfo: { productName: "Sterfive Demo Plant", softwareVersion: "2.197.1", manufacturerName: "Sterfive" },
    serverInfo: { applicationUri, applicationName: { text: "Demo Plant" }, productUri: "urn:sterfive:demo-plant" },
    userManager: {
      isValidUser: (user: string, password: string) => (user === "operator" && password === "operator") || (user === "admin" && password === "admin"),
      getUserRoles: (user: string) => makeRoles(user === "admin" ? "AuthenticatedUser;SecurityAdmin" : "AuthenticatedUser;Operator"),
    } as any,
  });
  await server.initialize();
  const addressSpace = server.engine.addressSpace!;
  addressSpace.installAlarmsAndConditionsService();
  const namespace = addressSpace.getOwnNamespace();
  // a second namespace: the tree shows each one in its own colour
  const plantNs = addressSpace.registerNamespace("http://sterfive.com/UA/DemoPlant/");

  const started = Date.now();
  const wave = (period: number, phase = 0) => Math.sin(((Date.now() - started) / 1000 / period) * 2 * Math.PI + phase);

  const plant = plantNs.addFolder(addressSpace.rootFolder.objects, { browseName: "Plant" });
  const boiler = plantNs.addObject({
    browseName: "Boiler1",
    organizedBy: plant,
    eventNotifier: 1,
    eventSourceOf: addressSpace.rootFolder.objects.server,
    description: "Steam boiler, hall B",
  });
  plantNs.addObject({ browseName: "Boiler2", organizedBy: plant, description: "Steam boiler, hall C" });
  const conveyor = plantNs.addObject({ browseName: "Conveyor", organizedBy: plant });
  const reader = plantNs.addObject({ browseName: "RfidReader", componentOf: conveyor });
  const autoId = addressSpace.getNamespace("http://opcfoundation.org/UA/AutoID/");
  const timestamp = new Date();
  const lastScan = plantNs.addVariable({
    componentOf: reader,
    browseName: "LastScan",
    dataType: autoId.findDataType("RfidScanResult")!.nodeId,
    value: {
      dataType: DataType.ExtensionObject,
      value: addressSpace.constructExtensionObject(autoId.findDataType("RfidScanResult")!, {
        codeType: "EPC",
        scanData: { string: "PALLET-004217" },
        timestamp,
        sighting: [
          { antenna: 1, strength: -41, timestamp, currentPowerLevel: 27 },
          { antenna: 2, strength: -58, timestamp, currentPowerLevel: 27 },
        ],
      }),
    },
  });

  const analog = (browseName: string, unit: any, low: number, high: number, value: () => number, description: string) =>
    plantNs.addAnalogDataItem({
      componentOf: boiler,
      browseName,
      description,
      engineeringUnits: unit,
      engineeringUnitsRange: { low, high },
      dataType: "Double",
      minimumSamplingInterval: 100,
      value: { get: () => new Variant({ dataType: DataType.Double, value: Math.round(value() * 1000) / 1000 }) },
    });
  const temperature = analog("Temperature", standardUnits.degree_celsius, 0, 120, () => 82 + 6 * wave(40), "Water temperature at the outlet");
  const pressure = analog("Pressure", standardUnits.bar, 0, 10, () => 6.2 + 0.4 * wave(25, 1), "Steam pressure");
  const level = analog("Level", standardUnits.percent, 0, 100, () => 93 + 2 * wave(60, 2), "Drum water level");
  analog("FlowRate", standardUnits.cubic_metre_per_hour, 0, 50, () => 31 + 3 * wave(15, 3), "Feed water flow");
  analog("ValveOpening", standardUnits.percent, 0, 100, () => 47 + 10 * wave(30, 4), "Feed valve opening");
  analog("FlueGasO2", standardUnits.percent, 0, 21, () => 3.4 + 0.3 * wave(20, 5), "Oxygen in the flue gas");
  plantNs.addVariable({ componentOf: boiler, browseName: "State", dataType: "String", value: { dataType: DataType.String, value: "Heating" } });
  plantNs.addVariable({ componentOf: boiler, browseName: "BurnerOn", dataType: "Boolean", value: { dataType: DataType.Boolean, value: true } });
  plantNs.addVariable({ componentOf: boiler, browseName: "OperatingHours", dataType: "UInt32", value: { get: () => new Variant({ dataType: DataType.UInt32, value: 18342 + Math.floor((Date.now() - started) / 3600e3) }) } });
  // a camera frame: a JPEG header and some bytes, for the value inspector
  const jpeg = Buffer.concat([
    Buffer.from("ffd8ffe000104a46494600010100000100010000ffdb004300080606070605080707070909080a0c140d0c0b0b0c1912130f141d1a1f1e1d1a1c1c20242e2720222c231c1c2837292c30313434341f27393d38323c2e333432", "hex"),
    Buffer.from(Array.from({ length: 34000 }, (_, i) => (i * 37 + 11) % 256)),
  ]);
  const snapshot = plantNs.addVariable({ componentOf: boiler, browseName: "CameraSnapshot", dataType: "ByteString", value: { dataType: DataType.ByteString, value: jpeg } });

  const setPoint = { value: 85 };
  const start = plantNs.addMethod(boiler, {
    browseName: "Start",
    description: "Start the burner and heat up to a target temperature",
    inputArguments: [
      { name: "TargetTemperature", description: { text: "°C, 40 to 110" }, dataType: DataType.Double },
      { name: "Mode", description: { text: "Eco, Normal or Boost" }, dataType: DataType.String },
    ],
    outputArguments: [
      { name: "Accepted", description: { text: "the command was accepted" }, dataType: DataType.Boolean },
      { name: "Message", dataType: DataType.String },
    ],
  });
  start.bindMethod(async (inputArguments, _context) => {
    const target = inputArguments[0].value as number;
    const ok = target >= 40 && target <= 110;
    if (ok) setPoint.value = target;
    return {
      statusCode: StatusCodes.Good,
      outputArguments: [
        { dataType: DataType.Boolean, value: ok },
        { dataType: DataType.String, value: ok ? `heating to ${target} °C in ${inputArguments[1].value} mode` : "target out of range" },
      ],
    };
  });
  const stop = plantNs.addMethod(boiler, { browseName: "Stop", description: "Stop the burner", inputArguments: [], outputArguments: [] });
  stop.bindMethod(async (_inputArguments, _context) => ({ statusCode: StatusCodes.Good, outputArguments: [] }));

  // three alarms, all active: the drum level is high, the outlet temperature is high, the steam pressure is low
  const levelAlarm = plantNs.instantiateExclusiveLimitAlarm("ExclusiveLimitAlarmType", {
    componentOf: boiler,
    conditionSource: boiler,
    browseName: "DrumLevelHigh",
    inputNode: level,
    highHighLimit: 98,
    highLimit: 90,
    lowLimit: 20,
    lowLowLimit: 10,
    optionals: ["ConfirmedState", "Confirm"],
  });
  const temperatureAlarm = plantNs.instantiateExclusiveLimitAlarm("ExclusiveLimitAlarmType", {
    componentOf: boiler,
    conditionSource: boiler,
    browseName: "OutletTemperatureHigh",
    inputNode: temperature,
    highHighLimit: 110,
    highLimit: 75,
    lowLimit: 30,
    lowLowLimit: 20,
    optionals: ["ConfirmedState", "Confirm"],
  });
  const pressureAlarm = plantNs.instantiateExclusiveLimitAlarm("ExclusiveLimitAlarmType", {
    componentOf: boiler,
    conditionSource: boiler,
    browseName: "SteamPressureLow",
    inputNode: pressure,
    highHighLimit: 9.5,
    highLimit: 9,
    lowLimit: 7,
    lowLowLimit: 2,
  });
  for (const alarm of [levelAlarm, temperatureAlarm, pressureAlarm]) alarm.setEnabledState(true);
  // namespace 1: a few nodes of the server's own namespace
  const diagnostics = namespace.addObject({ browseName: "Simulation", organizedBy: addressSpace.rootFolder.objects });
  namespace.addVariable({ componentOf: diagnostics, browseName: "Tick", dataType: "UInt32", value: { get: () => new Variant({ dataType: DataType.UInt32, value: Math.floor((Date.now() - started) / 1000) }) } });

  await server.start();
  const endpointUrl = `opc.tcp://localhost:${port}`;
  return {
    server,
    endpointUrl,
    nodeIds: {
      boiler: boiler.nodeId.toString(),
      temperature: temperature.nodeId.toString(),
      lastScan: lastScan.nodeId.toString(),
      level: level.nodeId.toString(),
      snapshot: snapshot.nodeId.toString(),
      start: start.nodeId.toString(),
    },
    async stop() {
      await server.shutdown();
      await serverCertificateManager.dispose();
    },
  };
}

/** a folder that is removed with everything in it */
export function scratchFolder(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), "opcua-commander-screenshots-"));
}
