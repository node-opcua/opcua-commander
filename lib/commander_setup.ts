import { Command } from "commander";
import { SUPPORTED_POLICIES } from "./security/security.js";
import { BUILT_IN_THEMES } from "./theme/themes.js";

export const program = new Command();

program
  .name("opcua-commander")
  .description("OPCUA TUI Client - RSA and ECC (Elliptic Curve Cryptography) secure connections")
  .argument("[endpoint]", "the endpoint to connect to", "opc.tcp://localhost:26543")
  .option("-e, --endpoint <endpoint>", "the endpoint to connect to")
  .option("-u, --userName <name>", "the user name for user name authentication")
  .option("-p, --password <password>", "the password for user name authentication")
  .option("-c, --userCertificate <path>", "the path to the user certificate file (PEM format)")
  .option("-k, --userCertificatePrivateKey <path>", "the path to the user certificate private key file (PEM format)")
  .option("-n, --certificateFile <path>", "the path to the client certificate file (PEM format)")
  .option("-v, --privateKeyFile <path>", "the path to the client private key file (PEM format)")
  .option("-s, --securityMode <mode>", "the security mode (None, Sign, SignAndEncrypt); defaults to SignAndEncrypt when a policy is given, None otherwise")
  .option("-y, --securityPolicy <policy>", `the security policy (${SUPPORTED_POLICIES.join(", ")})`)
  .option("-P <policy>", "the security policy (alias for -y)")
  .option("--ecc", "connect with Elliptic Curve Cryptography: ECC_nistP256_AesGcm + SignAndEncrypt unless -P / -s say otherwise", false)
  .option(
    "-m, --mode <mode>",
    "pick the security from what the server offers: auto (most secure, RSA first, ECC if nothing else), ecc (best ECC endpoint), rsa (best RSA endpoint), none (no security)"
  )
  .option("--secure", "same as --mode auto (with --ecc: same as --mode ecc)", false)
  .option("-l, --endpoints", "list the endpoints of the server (security modes, RSA / ECC policies, certificates) and exit", false)
  .option(
    "--theme <theme>",
    `the colours: auto (dark or light, like the terminal), ${BUILT_IN_THEMES.map((t) => t.name).join(", ")}, or a btop theme by name or .theme file`
  )
  .option("--showNamespace", "show namespace index in the tree", false)
  .addHelpText(
    "after",
    `
Examples:
  $ opcua-commander -e opc.tcp://localhost:4840 --endpoints        list what the server offers
  $ opcua-commander -e opc.tcp://localhost:4840 --mode auto        best secure policy both sides support
  $ opcua-commander -e opc.tcp://localhost:4840 --mode ecc         best ECC policy both sides support
  $ opcua-commander -e opc.tcp://localhost:4840 --mode rsa         best RSA policy both sides support
  $ opcua-commander -e opc.tcp://localhost:4840 --mode none        no security
  $ opcua-commander -e opc.tcp://localhost:4840 --ecc              ECC (NIST P-256) + AES-128-GCM
  $ opcua-commander -e opc.tcp://localhost:4840 --ecc -P ECC_nistP256_ChaChaPoly
  $ opcua-commander -e opc.tcp://localhost:4840 -P Aes256_Sha256_RsaPss -u user1 -p password1

ECC security policies are experimental in node-opcua: do not rely on them where security matters.
In the application, press [e] to open the endpoint viewer, [t] to choose a theme.`
  );
