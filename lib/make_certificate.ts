
import envPaths from "env-paths";
import { makeApplicationUrn } from "node-opcua-client";
import { OPCUACertificateManager } from "node-opcua-certificate-manager";
import fs from "fs";
import path from "path";
import os from "os";

const paths = envPaths("opcua-commander");

export interface ClientCertificateInfo {
    /** the family of the key: RSA certificates are used by the RSA policies, ECC ones by the ECC_* policies */
    family: "rsa" | "ecc";
    /** the OPC UA certificate type, e.g. RsaSha256 or EccNistP256 */
    certificateType: string;
    certificateFile: string;
    privateKeyFile: string;
}

export interface MakeCertificateOptions {
    /** where the PKI lives; defaults to the opcua-commander config folder */
    pkiFolder?: string;
    /** be quiet (used by the --endpoints listing and tests) */
    silent?: boolean;
}

export async function makeCertificate(options: MakeCertificateOptions = {}) {

    const configFolder = paths.config;

    const pkiFolder = options.pkiFolder ?? path.join(configFolder, "pki");
    const certificateManager = new OPCUACertificateManager({
        rootFolder: pkiFolder
    });

    if (!options.silent) {
        console.log("PKI Folder = ", pkiFolder);
    }

    const clientCertificateManager = new OPCUACertificateManager({
        rootFolder: pkiFolder,
        automaticallyAcceptUnknownCertificate: true,
        name: "pki"
    });

    await clientCertificateManager.initialize();

    const certificateFile = path.join(pkiFolder, "own/certs/opcua_commander_certificate.pem");
    const privateKeyFile = clientCertificateManager.privateKey;
    if (!fs.existsSync(privateKeyFile)) {
        throw new Error("Cannot find privateKeyFile " + privateKeyFile);
    }

    const applicationName =  "OPCUA-COMMANDER";
    const applicationUri = makeApplicationUrn(os.hostname(),applicationName);
    const subject = `/CN=${applicationName}/O=Sterfive;/L=France`;

    if (!fs.existsSync(certificateFile)) {

        await certificateManager.createSelfSignedCertificate({
            applicationUri,
            outputFile: certificateFile,
            subject,
            dns: [],
            // ip: [],
            startDate: new Date(),
            validity: 365 * 10,
        });
    }
    // only needed to make the certificate: stop its file watchers
    await certificateManager.dispose();

    const certificates: ClientCertificateInfo[] = [
        { family: "rsa", certificateType: "RsaSha256", certificateFile, privateKeyFile },
    ];

    // The ECC security policies need a certificate whose key is on the curve P-256.
    // node-opcua keeps it in a second "slot" of the same PKI (own/ecc-nistP256/...),
    // sharing the trust list with the RSA certificate. We make it now rather than on
    // the first ECC connection so that the user knows which file the server must trust.
    try {
        const eccSlot = await clientCertificateManager.ensureSlot("EccNistP256");
        if ((await eccSlot.getStatus()) === "empty") {
            await eccSlot.createSelfSignedCertificate({
                applicationUri,
                subject,
                dns: [os.hostname()],
                startDate: new Date(),
                validity: 365 * 10,
            });
            if (!options.silent) {
                console.log("Created ECC (NIST P-256) client certificate", eccSlot.certificateFile);
            }
        }
        certificates.push({
            family: "ecc",
            certificateType: eccSlot.certificateType,
            certificateFile: eccSlot.certificateFile,
            privateKeyFile: eccSlot.privateKey,
        });
    } catch (err) {
        // not fatal: the client makes the ECC certificate itself on the first ECC connection
        if (!options.silent) {
            console.log("Could not prepare the ECC client certificate:", (err as Error).message);
        }
    }

    return { certificateFile, clientCertificateManager, applicationName, applicationUri, certificates };
}
