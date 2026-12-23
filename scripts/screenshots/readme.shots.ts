/**
 * The README screenshots: the real opcua-commander interface, drawn in a
 * terminal that renders into memory, driven with key presses against the demo
 * plant server, and saved as SVG pictures in docs/screenshots.
 *
 *   npm run screenshots
 *
 * To look at every screen in another theme, without touching the README's:
 *
 *   SCREENSHOT_THEME=light SCREENSHOT_FOLDER=/tmp/light npm run screenshots
 */
process.env.TERM = "xterm-256color";
import fs from "fs";
import path from "path";
import { it } from "vitest";
import { MessageSecurityMode, SecurityPolicy, UserTokenType } from "node-opcua-client";

import { Model } from "../../lib/model/model.js";
import { makeCertificate } from "../../lib/make_certificate.js";
import { View } from "../../lib/view/view.js";
import { initLogger, setLogWindow, flushLog } from "../../lib/logger.js";
import { findTheme } from "../../lib/theme/select.js";
import { headlessScreen } from "../../test/headless_screen.js";
import { scratchFolder, startDemoServer } from "./demo_server.js";
import { screenText, screenToSvg, tourScene, tourSvg } from "./screen_svg.js";

const COLUMNS = 150;
const ROWS = 44;
const OUTPUT = process.env.SCREENSHOT_FOLDER || path.join(__dirname, "../../docs/screenshots");
const THEME = findTheme(process.env.SCREENSHOT_THEME || "dark", true);
const PORT = Number(process.env.SCREENSHOT_PORT || 48010);

/** the animated tour (docs/screenshots/tour.svg): its screens in this order, and what the title says on each */
const TOUR: [name: string, caption: string][] = [
  ["main", "browse the address space, monitor live values"],
  ["inspector", "inspect any value: hex, text or Base64"],
  ["endpoints", "endpoints and security: RSA, ECC, post-quantum"],
  ["method", "call methods, arguments checked as you type"],
  ["alarms", "acknowledge, confirm and comment alarms"],
  ["server", "server health, sessions and subscriptions"],
];

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

it("takes the README screenshots", async () => {
  fs.mkdirSync(OUTPUT, { recursive: true });
  const folder = scratchFolder();
  const demo = await startDemoServer(PORT, folder);
  const certificates = await makeCertificate({ pkiFolder: path.join(folder, "pki"), silent: true });
  certificates.clientCertificateManager.automaticallyAcceptUnknownCertificate = true;

  // two other clients, so that the server view has someone to show
  const others: Model[] = [];
  for (const user of ["operator", "operator"]) {
    const other = new Model();
    await other.initialize(demo.endpointUrl, MessageSecurityMode.None, SecurityPolicy.None, certificates.certificateFile, certificates.clientCertificateManager, "Historian", "urn:sterfive:historian");
    await other.doConnect(demo.endpointUrl, { type: UserTokenType.UserName, userName: user, password: user } as any);
    others.push(other);
  }

  const model = new Model();
  await model.initialize(
    demo.endpointUrl,
    MessageSecurityMode.SignAndEncrypt,
    SecurityPolicy.Aes256_Sha256_RsaPss,
    certificates.certificateFile,
    certificates.clientCertificateManager,
    certificates.applicationName,
    certificates.applicationUri
  );
  initLogger();
  const result = await model.doConnect(demo.endpointUrl, { type: UserTokenType.UserName, userName: "admin", password: "admin" } as any);
  if (!result.ok) throw new Error("cannot connect to the demo server: " + JSON.stringify(result));

  const screen = headlessScreen(COLUMNS, ROWS);
  const view = new View(model, screen, { theme: THEME });
  setLogWindow(view.logWindow);

  const press = (name: string, ch: string | undefined = name.length === 1 ? name : undefined) =>
    screen.program.emit("keypress", ch, { name, full: name, sequence: ch ?? name, ctrl: name.startsWith("C-"), meta: false, shift: false });
  // a real Enter: blessed emits "return" then "enter"
  const enter = () => screen.program.input.emit("keypress", "\r", { name: "return", sequence: "\r", ctrl: false, meta: false, shift: false });
  const type = (text: string) => {
    for (const ch of text) screen.program.emit("keypress", ch, { name: ch, full: ch, sequence: ch, ctrl: false, meta: false, shift: false });
  };
  const waitFor = async (what: string | RegExp, ms = 10000) => {
    const test = () => (typeof what === "string" ? screenText(screen).includes(what) : what.test(screenText(screen)));
    for (const end = Date.now() + ms; Date.now() < end; await sleep(100)) {
      screen.render();
      if (test()) return;
    }
    throw new Error(`the screen never showed ${what}:\n${screenText(screen)}`);
  };
  const scenes = new Map<string, ReturnType<typeof tourScene>>();
  const shot = async (name: string, title: string, settle = 600) => {
    await sleep(settle);
    flushLog();
    screen.render();
    fs.writeFileSync(path.join(OUTPUT, `${name}.svg`), screenToSvg(screen, { title }));
    const caption = TOUR.find(([n]) => n === name)?.[1];
    if (caption) scenes.set(name, tourScene(screen, caption));
    fs.writeFileSync(path.join(OUTPUT, `${name}.txt`), screenText(screen)); // to check the picture without a viewer
  };
  const goTo = async (nodeId: string, shows: string) => {
    view.tree.focus();
    press("/");
    await sleep(100);
    press("C-u");
    type(nodeId);
    enter();
    await waitFor(shows);
    await sleep(300);
  };
  const title = `opcua-commander — ${demo.endpointUrl}`;

  try {
    screen.render();
    await waitFor("RootFolder");

    // 1. the main view: the tree, the attributes of a value, the boiler monitored
    await goTo(demo.nodeIds.boiler, "Boiler1");
    press("m");
    await waitFor(/variables/i);
    press("y");
    await waitFor("ValveOpening", 15000);
    await goTo(demo.nodeIds.temperature, "Temperature");
    await shot("main", title, 2500);

    // 2. the endpoint viewer
    press("e");
    await waitFor("ECC");
    await shot("endpoints", title);
    press("escape");
    await sleep(300);

    // 3. the server view
    view.tree.focus();
    press("s");
    await waitFor("SERVERSTATUS");
    await shot("server", title, 1500);
    press("escape");
    await sleep(300);

    // 4. alarms
    view.tree.focus();
    press("a");
    await waitFor("SteamPressureLow", 15000);
    await waitFor("DrumLevelHigh", 15000);
    await waitFor("OutletTemperatureHigh", 15000);
    // acknowledge the drum level alarm, with a comment
    const alarms = (view as any).alarmBox;
    const levelRow = (alarms.ritems as string[]).findIndex((r) => r.includes("DrumLevelHigh"));
    alarms.select(levelRow);
    enter();
    await waitFor("add a comment");
    press("a");
    await waitFor("Comment");
    type("feed valve throttled, checked on site");
    enter();
    await waitFor("acknowledged", 10000);
    await shot("alarms", title, 1500);
    press("a");
    await sleep(300);

    // 5. a method call
    await goTo(demo.nodeIds.start, "Start");
    press("k");
    await waitFor("TargetTemperature");
    type("95");
    press("tab");
    type("Boost");
    enter();
    await waitFor("Accepted");
    await shot("method", title, 800);
    press("escape");
    await sleep(300);

    // 6. the value inspector on a binary value
    const list = (view as any).monitoredItemsList;
    list.focus();
    const row = (list.ritems as string[]).findIndex((r) => r.includes("CameraSnapshot"));
    if (row > 0) {
      list.select(row);
      enter();
      await waitFor(/ff d8 ff e0/i);
      await shot("inspector", title, 800);
      press("escape");
    }

    // 7. the settings of a monitored item: a deadband on the temperature
    list.focus();
    list.select((view as any)._monitoredShown.indexOf(demo.nodeIds.temperature) * 2); // two lines per item
    press("p");
    await waitFor("SamplingInterval");
    type("250");
    for (let i = 0; i < 5; i++) press("down");
    press("right");
    press("down");
    type("0.5");
    enter();
    await waitFor("the server accepted");
    await shot("monitoring", title);
    press("escape");
    await sleep(300);

    // 8. write a structure: a union, an optional field, an array
    await goTo(demo.nodeIds.lastScan, "LastScan");
    press("w");
    await waitFor("RfidSighting[]", 20000);
    for (let i = 0; i < 3; i++) press("down");
    type(" ");
    enter();
    type("Name");
    enter();
    type("Dock 4");
    press("down");
    press("right");
    press("down");
    press("right");
    press("down");
    press("down");
    await shot("write", title);
    press("escape");
    await sleep(300);

    // 9. the references, by ReferenceType
    await goTo(demo.nodeIds.boiler, "Boiler1");
    press("r");
    await waitFor("Type Definition");
    await waitFor("HasComponent");
    await shot("references", title);
    press("r");

    // 10. the theme picker, on the other kind of theme
    view.tree.focus();
    press("t");
    await waitFor("preview");
    press(THEME.dark ? "down" : "up");
    await shot("themes", title);
    press("escape");

    const missing = TOUR.filter(([name]) => !scenes.has(name)).map(([name]) => name);
    if (missing.length) throw new Error(`the tour misses ${missing.join(", ")}`);
    fs.writeFileSync(
      path.join(OUTPUT, "tour.svg"),
      tourSvg(
        TOUR.map(([name]) => scenes.get(name)!),
        "opcua-commander: the address space, live values, the value inspector, endpoints, a method call, alarms and the server view"
      )
    );
  } finally {
    setLogWindow(null);
    screen.destroy();
    await model.disconnect();
    for (const other of others) await other.disconnect();
    await demo.stop();
    await certificates.clientCertificateManager.dispose();
    fs.rmSync(folder, { recursive: true, force: true });
  }
}, 180000);
