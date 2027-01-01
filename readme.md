<h1 align="center">OPC UA Commander</h1>

<p align="center">
  <b>A complete OPC UA client in your terminal.</b><br>
  Browse, monitor, call, acknowledge and diagnose any OPC UA server, over SSH, in a container or on an edge gateway.
</p>

<p align="center">
  <a href="https://www.npmjs.com/package/opcua-commander"><img alt="npm" src="https://img.shields.io/npm/v/opcua-commander.svg?style=flat-square"></a>
  <a href="https://snapcraft.io/opcua-commander"><img alt="snap" src="https://img.shields.io/badge/snap-opcua--commander-82BEA0?style=flat-square&logo=snapcraft"></a>
  <a href="LICENSE"><img alt="license" src="https://img.shields.io/npm/l/opcua-commander.svg?style=flat-square"></a>
  <img alt="security" src="https://img.shields.io/badge/security-RSA%20%C2%B7%20ECC%20%C2%B7%20PQC%20aware-2ea44f?style=flat-square">
  <a href="https://github.com/node-opcua/node-opcua"><img alt="node-opcua" src="https://img.shields.io/badge/built%20on-node--opcua-0e7fc0?style=flat-square"></a>
</p>

<p align="center">
  <img src="docs/screenshots/tour.svg" alt="A tour of opcua-commander: the address space and live values, the value inspector, the endpoints, a method call, alarms and the server view">
</p>

## Try it now

One command, no install, against Sterfive's public demo server:

```bash
npx opcua-commander -e opc.tcp://opcuademo.sterfive.com:26543
```

Then press **`?`** for help, **`e`** for the endpoints, **`s`** for the server view and **`q`** to quit.

## Why opcua-commander

- **Everything a GUI client does, without a GUI.** Browse the address space, read and write attributes, monitor values, call methods, acknowledge alarms, switch users.
- **Runs wherever you can open a shell.** Use it over SSH on a gateway, in a Docker container or on a headless PLC box. It needs nothing but Node.js.
- **Secure by default, and it says how.** It speaks RSA and Elliptic Curve (ECC) policies and recognises post-quantum endpoints. `--mode auto` picks the strongest endpoint the server offers. When a connection fails, it tells you why and how to fix it.
- **An admin's view of the server.** See who is connected, with which certificate and which security mode, and how each session and subscription is doing.
- **Built on [node-opcua](https://github.com/node-opcua/node-opcua)**, the OPC UA stack for Node.js, by the team that maintains it.

---

## A tour

### Explore the address space

The tree shows every node with its type, and each namespace in its own colour (**`n`** shows the namespace table). The panel on the right shows the attributes of the selected node, with units and EURange; **`r`** switches it to the node's references, grouped by ReferenceType, each target with its type definition and its NodeId (**`f`** forward, **`b`** backward, **`a`** all). **`Enter`** on a reference jumps to its target.

- **Go straight to a node**: press **`/`**, type `ns=2;s=MyVariable`, `nsu=http://…;i=1001` or a name, and press **`Enter`**. The tree expands down to the node.
- **Go back and forward** through the nodes you visited with **`[`** and **`]`**.
- **Write a value** with **`w`**, from a number to a whole structure ([see below](#write-structures-unions-and-arrays)).
- **Toggle subtype mode** with **`h`**, to walk type hierarchies through `HasSubtype` only.

<p align="center"><img src="docs/screenshots/main.svg" alt="The address space tree, the attributes of an AnalogItem, and live values with their units and range gauges"></p>

<p align="center"><img src="docs/screenshots/references.svg" alt="The references of a boiler, grouped by ReferenceType: HasTypeDefinition, HasComponent, with the type definition and the NodeId of each target"></p>

### Monitor live values

Press **`m`** on a variable to monitor it. On an object, **`m`** offers to monitor all its variables (**`y`**), or those of its sub-objects too (**`a`**).

- **Units and gauges.** AnalogItems show their unit and where the value sits in its EURange: `6.597 bar ▕██████▋   ▏ 0 … 10`.
- **Readable values.** Integers have no decimals, dates are in ISO 8601, and arrays show as `[3] 1, 2, 3`. Binary values never garble the terminal: they show as `JPEG image · 33.3 kB · ffd8ffe0…`.
- **Smooth with hundreds of items.** Only the rows that changed are redrawn, and the selection stays on its item while values update.
- **Inspect a value** with **`Enter`**. A ByteString shows as a hex + ASCII dump, text or Base64. Arrays and structures show in full, and the view follows live updates.
- **See and change the settings** of a monitored item with **`p`**: SamplingInterval, QueueSize, DiscardOldest, MonitoringMode, and the filter (Trigger, DeadbandType, DeadbandValue). The dialog shows what you ask for next to what the server really uses, and says when the server revised it. The settings are kept when the connection comes back.

<p align="center"><img src="docs/screenshots/monitoring.svg" alt="The settings of a monitored item: what is requested and what the server uses, with an absolute deadband of 0.5 °C"></p>

<p align="center"><img src="docs/screenshots/inspector.svg" alt="The value inspector: a 33 kB JPEG ByteString as a hex and ASCII dump"></p>

### Endpoints and security: RSA, ECC and post-quantum

Press **`e`**, or run `opcua-commander -e <url> --endpoints`, to see how a server can be reached. The viewer lists every endpoint with its family badge (**RSA**, **ECC**, **PQC**, **NONE**), its security mode and its security level. For each one it shows:

- the signature, key exchange and cipher of its policy;
- its user identity tokens;
- the server certificate, with its key size or curve, its validity and its thumbprint;
- the exact command line that connects to it.

Select another endpoint and press **`Enter`** to switch the session to it in place. Your monitored items follow.

<p align="center"><img src="docs/screenshots/endpoints.svg" alt="The endpoint viewer: RSA and ECC endpoints, security levels, and the details of the selected endpoint"></p>

```bash
opcua-commander -e opc.tcp://host:4840 --mode auto   # the most secure endpoint both sides support
opcua-commander -e opc.tcp://host:4840 --mode ecc    # the most secure Elliptic Curve endpoint
opcua-commander -e opc.tcp://host:4840 --ecc         # ECC_nistP256_AesGcm + SignAndEncrypt
```

The Info panel border always shows how the session is protected (`RSA SignAndEncrypt · Aes256_Sha256_RsaPss`, `ECC …` or `UNSECURED`) and who it runs as. A dot shows the connection's health: 🟢 connected, 🟠 no answer or reconnecting, 🔴 disconnected.

### Write structures, unions and arrays

Press **`w`** on a variable. A simple value is typed and checked in place, then **`Enter`** writes it. A structure or an array opens as a **Name / Type / Value** tree, built from the DataTypes of the server:

- **fields**, the inherited ones included, each checked against its type as you type;
- **optional fields**: **`Space`** adds one, **`Ctrl-D`** removes it;
- **unions**: **`Enter`** chooses the member;
- **arrays**: **`Ctrl-N`** adds an element, **`Ctrl-D`** removes it. Matrices are edited in place;
- **abstract types** (`BaseDataType`, `Number`, `Structure`, …): **`Ctrl-T`** chooses the concrete type, in a list you can filter.

**`Ctrl-S`** writes the value, **`Ctrl-R`** reads it again and forgets your changes. What you don't touch is sent back exactly as it was read.

<p align="center"><img src="docs/screenshots/write.svg" alt="Writing an RfidScanResult: a union with its member, an optional field, and an array of structures"></p>

### Call methods

Select a method and press **`k`**. The dialog has one field per input argument, with its data type and description, and checks what you type before anything is sent. Enumerations, arrays, dates, NodeIds, GUIDs and byte strings are supported, and **`→`** opens a structure or an array in the same tree as for writing. The output arguments and the status of the call appear in place, so you can call again straight away.

<p align="center"><img src="docs/screenshots/method.svg" alt="The method call dialog: input arguments checked as typed, and the output arguments of the call"></p>

### Alarms and conditions

Press **`a`** for the alarms. Each condition shows its source, message, severity and its state in words (`active · UNACKED`, `active · acked · UNCONFIRMED`). Select one and press **`Enter`** to **acknowledge**, **confirm** or **comment** it. The menu offers only what the alarm's state allows. If the server refuses, the reason is shown (`BadUserAccessDenied`, …).

<p align="center"><img src="docs/screenshots/alarms.svg" alt="The alarms panel: three active conditions, one acknowledged with a comment"></p>

### The server view: who is connected, and how

Press **`s`** for the server's health: ServerStatus, the diagnostics summary, capabilities, operation limits and build information. Every label is its OPC UA name, so you'll find the same field in the address space. A line marked **▸** opens a page:

- **every session** connected to the server, with its application, user, security mode, activity and status (*active*, *idle*, *timing out*);
- **a session's details**: its diagnostics, its subscriptions, and the services it used;
- **the client certificate** each session sent: subject, issuer, validity, key usage, the URI check against the ApplicationUri, and thumbprints. **`w`** saves it as a PEM file, ready to trust on a server;
- **every subscription**: publishing interval, keep-alive and lifetime counters, queue overflows, and a status (*ok*, *late*, *losing data*).

The view opens as a popup; **`d`** docks it beside the tree.

<p align="center"><img src="docs/screenshots/server.svg" alt="The server view: ServerStatus and ServerDiagnosticsSummary, with links to sessions and subscriptions"></p>

### Switch user, recover a connection

- **`i`** runs the session as another user, without reconnecting (ActivateSession): anonymous, user name and password, or an X509 certificate. Subscriptions stay.
- **When a connection fails**, opcua-commander shows why instead of an empty tree:
  - no server answers;
  - the server doesn't trust this client's certificate (the file and thumbprint to trust are shown);
  - the user is refused.

  Where the server answers, its endpoints are listed: pick one to connect to it without restarting.

### Dark, light, or your own theme

opcua-commander asks the terminal for its background and starts in dark or in light to match. Press **`t`** to choose another theme: each one is shown on the live screen as you move, **`Enter`** keeps it for the next time, **`Esc`** goes back.

- Built in: `dark`, `light`, `catppuccin-mocha`, `catppuccin-latte`, `dracula`, `gruvbox-dark`, `gruvbox-light`, `nord`, `solarized-dark`, `solarized-light`, `tokyo-night`, and `terminal`, which keeps the colours of your terminal.
- **Any [btop](https://github.com/aristocratos/btop) theme**: those installed with btop or in `~/.config/btop/themes` are in the list, and `--theme ./my.theme` takes a file.
- Popups have a background of their own, a shade of the theme's, so they stand out from the panels behind them.
- Whatever the theme, a text too close to its background is made lighter or darker until it reads (a contrast of at least 4.5 to 1).

<p align="center"><img src="docs/screenshots/themes.svg" alt="The theme picker over the main view, showing the light theme"></p>

---

## Install

| | |
| --- | --- |
| **npm** | `npm install -g opcua-commander` |
| **npx** (no install) | `npx opcua-commander -e opc.tcp://host:4840` |
| **Homebrew** (macOS, Linux) | `brew install sterfive/tap/opcua-commander` |
| **Snap** | `sudo snap install opcua-commander` |
| **Docker** | `docker build . -t opcua-commander && docker run -it opcua-commander -e opc.tcp://host:4840` |
| **From source** | `git clone https://github.com/node-opcua/opcua-commander.git && cd opcua-commander && npm install && npm run build && node bin/opcua-commander -e opc.tcp://host:4840` |

opcua-commander needs Node.js 22.13 or newer. On the first start it makes its own RSA and ECC client certificates, and prints where they are, so you can make a server trust them.

## Command line

| Option | Meaning |
| --- | --- |
| `-e, --endpoint <url>` | the server to connect to, e.g. `opc.tcp://localhost:4840` |
| `-m, --mode <mode>` | `auto`, `ecc`, `rsa` or `none`: pick the endpoint from what the server offers |
| `--secure` | same as `--mode auto` (with `--ecc`: `--mode ecc`) |
| `--ecc` | connect with ECC: `ECC_nistP256_AesGcm` + `SignAndEncrypt`, unless `-P` / `-s` say otherwise |
| `-s, --securityMode <mode>` | `None`, `Sign` or `SignAndEncrypt` |
| `-P, -y, --securityPolicy <policy>` | an RSA or ECC policy, e.g. `Aes256_Sha256_RsaPss`, `ECC_nistP256_AesGcm` |
| `-u, --userName <name>`, `-p, --password <password>` | log in with a user name and password |
| `-c, --userCertificate <file>`, `-k, --userCertificatePrivateKey <file>` | log in with an X509 user certificate |
| `-l, --endpoints` | print the server's endpoints, certificates and connect commands, then exit |
| `--theme <theme>` | `auto` (dark or light, like the terminal), a built-in theme, a btop theme by name, or a `.theme` file |
| `--showNamespace` | show the namespace index in the tree |

Names are case-insensitive. A policy without a mode means `SignAndEncrypt`. Unknown or contradictory options are reported instead of falling back to an insecure connection.

## Keyboard

| Where | Keys |
| --- | --- |
| **Anywhere** | **`?`** help · **`Tab`** / **`Shift-Tab`** next / previous panel · **`e`** endpoints · **`s`** server view · **`n`** namespaces · **`a`** alarms · **`i`** switch user · **`t`** theme · **`q`** quit |
| **Tree** | **`↑ ↓`** move · **`→ +`** expand · **`← -`** collapse · **`/`** or **`f`** find or go to a NodeId · **`m`** monitor · **`k`** call a method · **`w`** write · **`r`** attributes ↔ references · **`[`** **`]`** back / forward · **`h`** subtype mode |
| **Find bar** | **`Enter`** go · **`F3`** / **`Shift-F3`** next / previous match · **`Ctrl-U`** clear · **`Esc`** cancel |
| **References** | **`f`** forward · **`b`** backward · **`a`** all · **`Enter`** go to the target |
| **Monitored items** | **`Enter`** inspect the value · **`p`** settings · **`u`** stop monitoring |
| **Value inspector** | **`h`** hex · **`t`** text · **`b`** Base64 · **`p`** pause · **`Esc`** close |
| **Endpoint viewer** | **`Enter`** switch to the endpoint · **`l`** log its command line · **`c`** this client's certificates · **`R`** refresh · **`Esc`** close |
| **Server view** | **`Enter`** / **`→`** open a ▸ line · **`Backspace`** / **`←`** back · **`g`** go to the node · **`w`** save a certificate · **`d`** dock / popup · **`+`** **`-`** more / less detail · **`R`** read again · **`Esc`** close |
| **Alarms** | **`Enter`** acknowledge, confirm or comment the selected alarm · **`a`** close |
| **Write**, structures | **`↑ ↓`** move · **`← →`** close / open, or choose · **`Enter`** member, type or next field · **`Space`** add an optional field · **`Ctrl-N`** new element · **`Ctrl-D`** remove · **`Ctrl-T`** type · **`Ctrl-S`** write · **`Ctrl-R`** read again · **`Esc`** close |
| **Method call** | **`Tab`** / **`↑ ↓`** next argument · **`→`** edit a structure or an array · **`Ctrl-U`** clear · **`Enter`** call · **`Esc`** close |
| **Info log** | **`c`** clear |

---

## In depth

<details>
<summary><b>ECC (Elliptic Curve Cryptography) policies</b></summary>

Next to the classic RSA policies, opcua-commander connects with the elliptic-curve policies of OPC 10000-7:

| Security policy | Curve | Key exchange | Message protection |
| --- | --- | --- | --- |
| `ECC_nistP256` | NIST P-256 | ECDH (ephemeral) + HKDF, ECDSA-SHA256 | AES-128-CBC + HMAC-SHA256 |
| `ECC_nistP256_AesGcm` *(default of `--ecc`)* | NIST P-256 | ECDH (ephemeral) + HKDF, ECDSA-SHA256 | AES-128-GCM (AEAD) |
| `ECC_nistP256_ChaChaPoly` | NIST P-256 | ECDH (ephemeral) + HKDF, ECDSA-SHA256 | ChaCha20-Poly1305 (AEAD) |

- **Two client certificates, one PKI.** On first start, opcua-commander makes an RSA certificate *and* an ECC (NIST P-256) certificate, in the same PKI folder with a shared trust list. Each policy family uses its own certificate automatically.
- **The server must trust the certificate of the family you use**:
  - RSA: `<config>/pki/own/certs/opcua_commander_certificate.pem`
  - ECC: `<config>/pki/own/ecc-nistP256/certs/certificate.pem`
- **Pre-flight check.** Before a secure connection, opcua-commander checks that the server offers the requested mode and policy. If it doesn't, it lists what the server *does* offer.

> ⚠️ The ECC security policies are **experimental** in node-opcua. Use them to test and interoperate, not yet where security really matters.

</details>

<details>
<summary><b>How <code>--mode</code> picks an endpoint</b></summary>

| Mode | Picks |
| --- | --- |
| `auto` | the best secure endpoint: **RSA over ECC** for the widest compatibility, ECC only when the server offers nothing else |
| `ecc` | the best ECC endpoint (`ECC_nistP256*`); fails if the server has none |
| `rsa` | the best RSA endpoint; fails if the server has none |
| `none` | `SecurityPolicy None`, `MessageSecurityMode None`, without asking the server |

For `auto`, `ecc` and `rsa`, opcua-commander reads the server's endpoints and prefers, in order:
1. a secured endpoint whose policy opcua-commander supports (never `None`);
2. `SignAndEncrypt` over `Sign`, and a current policy over a deprecated one (`Basic128Rsa15`, `Basic256`);
3. the highest `SecurityLevel` advertised by the server.

It prints the endpoint it picked and why. `--mode` replaces `-s` / `-P`: use those to choose the exact policy yourself.

</details>

<details>
<summary><b>Post-quantum (PQC) endpoints</b></summary>

Servers are starting to offer post-quantum security policies (ML-KEM, ML-DSA, hybrids with ECDH). The OPC Foundation has not standardised them yet, so each server names them its own way. The endpoint viewer recognises them by name and tags them **`PQC`**:

```
  Offers   ✔ RSA   ✔ ECC (…)   ⚠ unsecured endpoint offered
           ✔ PQC (4 post-quantum policies)  not standard yet: details guessed from the names · this client cannot use them
  Best     RSA  Sign&Encrypt · Aes256_Sha256_RsaPss (#14, level 207)  --mode auto
           the server ranks #19 nistP256_Hybrid_MlKem768_AesGcm (level 208) higher, but this client cannot use it
```

| In the policy name | Read as |
|---|---|
| `MlKem768`, `ML_KEM_1024`, `Kyber512` | ML-KEM key encapsulation (FIPS 203), ML-KEM-768 when no size is given |
| `Hybrid`, or an `ECC_` policy with ML-KEM | ECDH on the named curve **+** ML-KEM (hybrid) |
| `MlDsa65`, `SlhDsa`, `Falcon` | a post-quantum signature; otherwise the signature stays classical |
| `AesGcm`, `Aes256Gcm`, `ChaChaPoly` | AES-GCM or ChaCha20-Poly1305 (AEAD) |

A post-quantum *key exchange* keeps recorded traffic secret against a future quantum computer, while classical signatures still authenticate the handshake. opcua-commander cannot connect to these endpoints yet (node-opcua has no post-quantum SecureChannel), so `--mode auto` keeps to the best endpoint it supports and says when the server ranks a PQC endpoint higher.

</details>

<details>
<summary><b>The server view, field by field</b></summary>

Labels are the OPC UA names of Part 5 (`ServerStatus`, `ServerDiagnosticsSummary`, `SessionDiagnostics`, `SubscriptionDiagnostics`, `ServerCapabilities`, `OperationLimits`…). A label in parentheses, like `(Uptime)` or `(Status)`, is worked out by opcua-commander and is not an OPC UA field.

- **ServerStatus**: State, ServiceLevel, StartTime, CurrentTime and `(ClockOffset)` from this machine, SecondsTillShutdown, RedundancySupport, Auditing.
- **ServerDiagnosticsSummary**: session and subscription counts, timeouts, rejected requests and sessions (▲ when they rise while you watch).
- **(This client)**: who the session runs as, round trip, monitored items, reconnections, requests and bytes.
- **SessionDiagnosticsArray ▸**: one row per session (this client marked ●). The `(Status)` column reads:
  - *idle*: no contact for half the ActualSessionTimeout;
  - *timing out*: no contact for 80 % of it;
  - *no publish requests*: the session has subscriptions but nothing queued.
- **A session ▸**: `SessionDiagnostics`, `ClientDescription`, `SessionSecurityDiagnostics`, its subscriptions, and the services it used, with their error counts. A field the server leaves empty shows as `—`, never as anonymous.
- **ClientCertificate ▸**: Subject, Issuer, SerialNumber, SignatureAlgorithm, PublicKey, validity, SubjectAltName (URI checked against the ApplicationUri), BasicConstraints, KeyUsage, ExtendedKeyUsage, the chain, SHA-1 / SHA-256 thumbprints. **`w`** writes it as `<CommonName>[<sha1>].pem`, as a certificate store names it.
- **SubscriptionDiagnosticsArray ▸**: PublishingInterval, Priority, keep-alive and lifetime counters, MonitoredItemCount, NotificationsCount, LatePublishRequestCount, MonitoringQueueOverflowCount, DiscardedMessageCount. The `(Status)` is one of *ok*, *late*, *expiring*, *disabled* or *losing data*.

Users, security modes and certificates come from `SessionSecurityDiagnosticsArray`, which servers give only to a secure session with the rights to see it. On node-opcua that means a SignAndEncrypt channel and a user with the SecurityAdmin, ConfigureAdmin or Supervisor role. Otherwise the page says why, with **`e`** and **`i`** to get there. The server must have its diagnostics on (`EnabledFlag`).

</details>

<details>
<summary><b>Go to a NodeId</b></summary>

Press **`/`** (or **`f`**) and type:
- a NodeId: `ns=2;s=MyVariable`, `i=2253`, or `nsi=2;s=MyVariable`;
- a NodeId with a namespace URI: `nsu=http://samples.org/UA/MyNamespace;s=MyVariable`. opcua-commander looks the URI up in the server's NamespaceArray;
- any text, to find it in the tree (**`F3`** / **`Shift-F3`** for the next / previous match).

The input turns **yellow** when it reads as a NodeId. After **`Enter`**, it turns **green** if the node was found, **orange** if the node exists but the server can't trace its parents back to the root (no inverse browsing), and **red** if the node doesn't exist.

</details>

<details>
<summary><b>Try ECC locally</b></summary>

The bundled test server offers RSA **and** ECC endpoints:

```bash
npm run test-server                                   # opc.tcp://localhost:4334
node bin/opcua-commander -e opc.tcp://localhost:4334 --endpoints
node bin/opcua-commander -e opc.tcp://localhost:4334 --ecc
```

On the first ECC connection the server rejects the unknown client certificate: move it from `test-bed/pki/rejected/` to `test-bed/pki/trusted/certs/` and connect again.

</details>

---

## Contributing

Bug reports, ideas and pull requests are welcome on [GitHub](https://github.com/node-opcua/opcua-commander). `npm test` runs the tests. `npm run screenshots` draws the pictures of this page again, and the animated tour at the top, from the real interface against a demo plant server.

## Made by Sterfive

opcua-commander and the [node-opcua](https://github.com/node-opcua/node-opcua) stack it is built on are developed and maintained by **[Sterfive](https://www.sterfive.com/)**, specialists in OPC UA and industrial IoT.

Need support, a custom OPC UA client or server, or help with OPC UA security? See **[sterfive.com](https://www.sterfive.com/)**.

License: [MIT](LICENSE)
