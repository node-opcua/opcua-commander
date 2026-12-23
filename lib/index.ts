/* eslint no-console: off , no-process-exit: off*/
import "./blessed-shim.js";
import "./blessed-terminfo-fix.js";
import { promisify } from "util";
import chalk from "chalk";
import { Model, makeUserIdentity } from "./model/model.js";
import { View } from "./view/view.js";
import { initLogger, setLogWindow } from "./logger.js";
import { MessageSecurityMode, SecurityPolicy } from "node-opcua-client";
import { makeCertificate } from "./make_certificate.js";
import { describePolicy, EndpointFamily, policyShortName, resolveSecuritySettings, securityModeName } from "./security/security.js";
import { chooseSecureEndpoint, discoverEndpoints, findMatchingEndpoint } from "./model/endpoints.js";
import { chalkPainter, endpointRow, maxSecurityLevel, renderEndpointReport } from "./view/endpoint_format.js";
import { version } from "./version.js";

import check from "check-node-version";
import { program } from "./commander_setup.js";

async function check_nodejs() {
  try {
    const result: any = await promisify(check as any)({ node: ">=12" });
    if (result.isSatisfied) {
      return;
    }
    console.log(chalk.red("Your nodejs version is too old: " + result.versions.node.version));
    console.log(chalk.red("Please upgrade to nodejs >= 12"));
    process.exit(1);
  } catch (err) {
    //
  }
}


async function main() {
  initLogger();
  await check_nodejs();

  program.version(version);
  program.parse(process.argv);
  const argv = program.opts();

  const endpoint = argv.endpoint || program.args[0] || "opc.tcp://localhost:26543";

  let security: { securityMode: MessageSecurityMode; securityPolicy: SecurityPolicy; notes: string[]; auto?: { family: EndpointFamily; option: string } };
  try {
    security = resolveSecuritySettings(argv);
  } catch (err) {
    console.log(chalk.red("Error: " + (err as Error).message));
    process.exit(1);
  }

  const { certificateFile, clientCertificateManager, applicationName, applicationUri, certificates } = await makeCertificate({
    silent: !!argv.endpoints,
  });

  // --endpoints : list what the server offers, and leave
  if (argv.endpoints) {
    try {
      const report = await discoverEndpoints(endpoint, { clientCertificateManager, certificateFile, applicationName, applicationUri });
      console.log(renderEndpointReport(report, certificates));
      process.exit(0);
    } catch (err) {
      console.log(chalk.red(`Error: cannot get the endpoints of ${endpoint}: ${(err as Error).message}`));
      process.exit(1);
    }
  }

  // --mode auto|ecc|rsa, --secure : let the server's endpoints decide
  if (security.auto) {
    let report;
    try {
      report = await discoverEndpoints(endpoint, { clientCertificateManager, certificateFile, applicationName, applicationUri });
    } catch (err) {
      console.log(chalk.red(`Error: ${security.auto.option} needs the endpoints of ${endpoint}: ${(err as Error).message}`));
      process.exit(1);
    }
    const family = security.auto.family;
    const choice = chooseSecureEndpoint(report, { family });
    if (!choice) {
      console.log(
        chalk.red(
          `Error (${security.auto.option}): ${endpoint} offers no secure ${family === "any" ? "" : family.toUpperCase() + " "}endpoint that opcua-commander supports.`
        )
      );
      for (const ep of report.endpoints) {
        console.log("  " + endpointRow(ep, chalkPainter, false, maxSecurityLevel(report)));
      }
      process.exit(1);
    }
    security.securityMode = choice.endpoint.securityMode;
    security.securityPolicy = choice.endpoint.policy.uri as SecurityPolicy;
    console.log(
      chalk.green(`${security.auto.option} picked `) +
        chalk.bold(`${securityModeName(security.securityMode)} · ${choice.endpoint.policy.name}`) +
        chalk.gray(` (${choice.reason})`)
    );
  }

  const userIdentity = makeUserIdentity(argv);

  const model = new Model();
  model.showNamespace = !!argv.showNamespace;
  model.clientCertificates = certificates;

  const options = {
    endpoint,
    securityMode: security.securityMode,
    securityPolicy: security.securityPolicy,
    certificateFile: argv.certificateFile,
    privateKeyFile: argv.privateKeyFile,
    userIdentity,
  };

  for (const note of security.notes) {
    console.log(chalk.gray(note));
  }

  const policyInfo = describePolicy(options.securityPolicy);
  if (policyInfo.family === "ecc") {
    const eccCertificate = certificates.find((c) => c.family === "ecc");
    console.log(
      chalk.magentaBright.bold("ECC") +
        chalk.magentaBright(` secure channel: ${policyInfo.name} · ${policyInfo.curve} · ${policyInfo.encryption}`)
    );
    if (eccCertificate) {
      console.log(chalk.gray("  the server must trust the ECC client certificate " + eccCertificate.certificateFile));
    }
    console.log(chalk.yellow("  note: the ECC security policies are experimental in node-opcua"));
  }

  // pre-flight: make sure the server offers the endpoint we are about to ask for,
  // and if it does not, show what it offers instead of failing with an obscure error.
  if (options.securityMode !== MessageSecurityMode.None && !security.auto) {
    try {
      const report = await discoverEndpoints(endpoint, {
        clientCertificateManager,
        certificateFile,
        applicationName,
        applicationUri,
        timeout: 8000,
      });
      if (!findMatchingEndpoint(report, options.securityMode, options.securityPolicy)) {
        console.log(
          chalk.red(
            `\nThe server does not offer ${securityModeName(options.securityMode)} / ${policyShortName(options.securityPolicy)}.`
          )
        );
        if (policyInfo.family === "ecc" && !report.hasEcc) {
          console.log(chalk.yellow("It offers no ECC (Elliptic Curve Cryptography) endpoint at all."));
        }
        console.log("Endpoints offered by " + endpoint + ":");
        for (const ep of report.endpoints) {
          console.log("  " + endpointRow(ep, chalkPainter, false, maxSecurityLevel(report)));
        }
        console.log(chalk.gray("\nRun with --endpoints for the full details."));
        process.exit(1);
      }
    } catch (err) {
      console.log(chalk.gray(`(could not check the endpoints first: ${(err as Error).message})`));
    }
  }

  try {
    await model.initialize(
      options.endpoint,
      options.securityMode,
      options.securityPolicy,
      options.certificateFile || certificateFile,
      clientCertificateManager,
      applicationName,
      applicationUri
    );
    const result = await model.doConnect(options.endpoint, userIdentity);
    const view = new View(model);
    setLogWindow(view.logWindow);
    if (!result.ok) {
      view.showConnectionRecovery(result.failure);
    }
    await view.run();
    await model.disconnect();
    console.log("Done");
    process.exit(0);
  } catch (err) {
    console.log(chalk.red("Error: " + (err as Error).message));
    process.exit(1);
  }
}

main();
