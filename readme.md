# OPC UA Commander 🚀

[![Get it from the Snap Store](https://snapcraft.io/static/images/badges/en/snap-store-black.svg)](https://snapcraft.io/opcua-commander)
[![npm version](https://img.shields.io/npm/v/opcua-commander.svg?style=flat-square)](https://www.npmjs.com/package/opcua-commander)
[![License](https://img.shields.io/npm/l/opcua-commander.svg?style=flat-square)](LICENSE)

A premium, interactive, terminal-based visual OPC UA client explorer. Built on top of the powerful [node-opcua](https://github.com/node-opcua/node-opcua) stack and curses-based blessed UI.

**Now with ECC connectivity**: opcua-commander opens OPC UA SecureChannels with **Elliptic Curve Cryptography** (`ECC_nistP256`, `ECC_nistP256_AesGcm`, `ECC_nistP256_ChaChaPoly`) as well as RSA, and ships an **Endpoint Viewer** that shows exactly how a server can be reached.

No bulky heavy GUI dependencies required. It is fast, lightweight, and perfect for remote diagnostics, embedded gateways, or developer console workflows.

---

![OPC UA Commander Demo](https://raw.githubusercontent.com/node-opcua/opcua-commander/master/docs/demo.gif)

---

## 🌟 Key Features

### 🔐 ECC (Elliptic Curve Cryptography) Connectivity (New!)
opcua-commander is an **ECC-capable OPC UA client**. Next to the classic RSA security policies, it connects with the elliptic-curve policies of OPC 10000-7:

| Security policy | Curve | Key exchange | Message protection |
| --- | --- | --- | --- |
| `ECC_nistP256` | NIST P-256 | ECDH (ephemeral) + HKDF, ECDSA-SHA256 | AES-128-CBC + HMAC-SHA256 |
| `ECC_nistP256_AesGcm` *(default of `--ecc`)* | NIST P-256 | ECDH (ephemeral) + HKDF, ECDSA-SHA256 | AES-128-GCM (AEAD) |
| `ECC_nistP256_ChaChaPoly` | NIST P-256 | ECDH (ephemeral) + HKDF, ECDSA-SHA256 | ChaCha20-Poly1305 (AEAD) |

```bash
# ECC with the defaults: ECC_nistP256_AesGcm + SignAndEncrypt
opcua-commander -e opc.tcp://localhost:4840 --ecc

# pick another ECC policy
opcua-commander -e opc.tcp://localhost:4840 --ecc -P ECC_nistP256_ChaChaPoly
```

* **Two client certificates, one PKI**: on first start opcua-commander makes an RSA certificate *and* an ECC (NIST P-256) certificate, in the same PKI folder with a shared trust list. The RSA one is used for RSA policies, the ECC one for ECC policies, automatically.
* **Know which certificate to trust**: the server must trust the certificate of the policy family you use. opcua-commander prints its path at start-up and in `--endpoints`:
  * RSA: `<config>/pki/own/certs/opcua_commander_certificate.pem`
  * ECC: `<config>/pki/own/ecc-nistP256/certs/certificate.pem`
* **Clear security badge**: the Info panel shows how the session is protected at all times (`ECC SignAndEncrypt · ECC_nistP256_AesGcm`, `RSA …`, or `UNSECURED`).
* **Pre-flight check**: before a secure connection, opcua-commander checks that the server really offers the requested mode and policy. If not, it lists what the server *does* offer, so you're not left with an obscure connection error.

> ⚠️ The ECC security policies are **experimental** in node-opcua. Use them to test and interoperate, not yet where security really matters.

### 🛡️ `--mode auto|ecc|rsa|none`: Let the Server Decide (New!)
Don't know which policy a server speaks? Name the kind of security you want, and opcua-commander picks the endpoint:

```bash
opcua-commander -e opc.tcp://localhost:4840 --mode auto    # the most secure policy both sides support, RSA first
opcua-commander -e opc.tcp://localhost:4840 --mode ecc     # the most secure ECC (Elliptic Curve) policy
opcua-commander -e opc.tcp://localhost:4840 --mode rsa     # the most secure RSA policy
opcua-commander -e opc.tcp://localhost:4840 --mode none    # no security at all
```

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

It prints the endpoint it picked and why. `--mode` replaces `-s` / `-P`: use those instead to choose the exact policy yourself.
`--secure` is a shortcut for `--mode auto` (and `--secure --ecc` for `--mode ecc`).

### 🔭 Endpoint Viewer (New!)
Press **`e`** in the application to open the Endpoint Viewer, or run `opcua-commander --endpoints` to print the same information in your terminal and exit.

* Every endpoint of the server, with **RSA / ECC / PQC / NONE** badges, security mode and a relative **security level** bar, the current connection marked `▶`.
* A summary of what the server offers: `✔ RSA  ✔ ECC (ECC_nistP256, ECC_nistP256_AesGcm, …)`, unsecured endpoints flagged, and the best endpoint.
* For each endpoint: the curve, signature, key exchange and cipher of its policy, its user identity tokens (and the policy that protects them), and the **server certificate**: subject, key (`RSA 2048 bits`, `EC prime256v1 / NIST P-256`), validity with expiry warnings, issuer, application URI, DNS names, chain length and SHA-1 thumbprint.
* The exact `opcua-commander` command line that connects to each endpoint (press `l` to copy it into the log).
* **Switch endpoint in place**: select an endpoint and press `Enter`, then `y`. The session is closed, a new one is opened on that endpoint, and your monitored items are created again on it. Endpoints this client cannot use (post-quantum, unsupported policies) say why instead. If the server refuses the new endpoint, the connection recovery screen explains why and lets you pick another one.
* Press `c` to show this client's own RSA and ECC certificates.

#### ⚛️ Post-quantum endpoints (PQC)
Servers are starting to offer **post-quantum** security policies (ML-KEM, ML-DSA, hybrids with ECDH). The OPC Foundation has not standardised them yet, so each server names them its own way. The Endpoint Viewer recognises them by name and tags them **`PQC`** instead of `NONE`:

```
  Offers   ✔ RSA   ✔ ECC (…)   ⚠ unsecured endpoint offered
           ✔ PQC (4 post-quantum policies)  not standard yet: details guessed from the names · this client cannot use them
  Best     RSA  Sign&Encrypt · Aes256_Sha256_RsaPss (#14, level 207)  --mode auto
           the server ranks #19 nistP256_Hybrid_MlKem768_AesGcm (level 208) higher, but this client cannot use it

    19 PQC  Sign&Encrypt nistP256_Hybrid_MlKem768_AesGcm ■■■■■■■■■■ 208  ~ ECDH NIST P-256 + ML-KEM-768 · AES-GCM (AEAD)
```

| In the policy name | Read as |
|---|---|
| `MlKem768`, `ML_KEM_1024`, `Kyber512` | ML-KEM key encapsulation (FIPS 203), ML-KEM-768 when no size is given |
| `Hybrid`, or an `ECC_` policy with ML-KEM | ECDH on the named curve **+** ML-KEM (hybrid) |
| `MlDsa65`, `SlhDsa`, `Falcon` | a post-quantum signature; otherwise the signature stays classical (ECDSA on the named curve, or RSA) |
| `AesGcm`, `Aes256Gcm`, `ChaChaPoly` | AES-GCM or ChaCha20-Poly1305 (AEAD) |

The details view says what each policy protects: a post-quantum *key exchange* keeps recorded traffic secret against a future quantum computer, while classical signatures still authenticate the handshake. Everything about these policies is marked as **guessed from the name**. opcua-commander cannot connect to them yet (node-opcua has no post-quantum SecureChannel), so `--mode auto` keeps to the best endpoint it supports and says when the server ranks a PQC endpoint higher.

```bash
opcua-commander -e opc.tcp://localhost:4840 --endpoints
```

### 🌲 Interactive Address Space Explorer Tree
* **Visual Node Tree**: Fluid, keyboard-driven navigation through the entire OPC UA hierarchical Address Space (Objects, Variables, Types, and Views).
* **Dynamic Node Expand/Collapse**: Smoothly expand and contract branches dynamically to discover child nodes and complex structures on-the-fly.

### 📋 Full Attribute & Property Inspector
* **Live Details**: Displays all standard attributes of the currently selected node (including Node ID, BrowseName, DisplayName, Description, DataType, Value, NodeClass, AccessLevel, UserAccessLevel, Historizing, and more).
* **Attribute Writing**: Edit and write new values to Variable attributes directly from the interactive UI.

### 🔗 Dynamic Reference Explorer
* **Bi-directional Browsing**: Explore all references linked to the selected node. Toggle views to show only Forward references, Backward references, or All references.

### 🎯 Powerful GoTo Node ID Back-Search & Locate (New!)
No more manually clicking and expanding deeply nested folders! Simply press `/` or `f` to focus the search bar:
* **Standard Resolution**: Type a standard Node ID like `ns=2;s=MyVariable` and press **Enter**. The client automatically performs a server-wide hierarchical parent lookup, expands the tree levels, scrolls, and selects the target node.
* **Alternative Formats**: Supports `nsi=2;s=MyVariable` (shorthand for namespace index).
* **Dynamic Namespace URI Resolution (`nsu=`)**: Search using Namespace URIs like `nsu=http://samples.org/UA/MyNamespace;s=MyVariable`. The client automatically queries the server's `NamespaceArray` node at runtime, maps the URI to its integer index, and resolves it!
* **UX Color Indicators**:
  * **Yellow**: Recognized as a valid Node ID pattern while typing.
  * **Green / White**: Successfully navigated to.
  * **Orange**: The node exists, but the server does not support inverse browsing (or cannot trace the parent hierarchy back to the root folder).
  * **Red**: The node does not exist or failed to resolve.
* **Instant Clear**: Press `Ctrl-U` to instantly clear the search box!

### 🧭 Smart Node History & Jump Navigation
* Tracks your browsing history as you explore.
* Easily jump backwards (`Left Arrow` on collapsed root or `Backspace`) and jump forwards through your visited paths for lightning-fast comparisons.

### 📐 Engineering Units & EURange Enrichment
* Automatically reads associated `EURange` and `EngineeringUnits` companion properties.
* Enhances the displayed `Value` attribute on-the-fly (e.g., displaying `42.5 °C`).
* Adds a distinct `EURange` attribute line (e.g., `[ 0, 100 ]`) for clear engineering context.

### 🗂️ HasSubtype Mode Filtering
* When exploring type hierarchies inside the `Types` folder, toggle **Subtype Mode** to restrict navigation to subtype structures (`HasSubtype` references) instead of mixing in standard instances, keeping your types tree clean and organized.

### 📈 Real-time Variable Monitoring & Subscriptions
* Hit `m` on any Variable node to instantly subscribe and start monitoring it in real-time. Live transactions and updates stream directly into your Monitored Items panel.
* Hit `m` on an **Object** (or a folder) to monitor its variables: `y` its own variables, `a` also those of its sub-objects (named by their path, such as `Pump.Speed`), `n` cancel. Properties such as `EURange` are left out, and at most 300 variables are added at once.
* Variables with **engineering units** and an **EURange** (AnalogItems) show their unit next to the value and a gauge of where the value sits in its range: `5.882 bar  ▕█████▉    ▏ 0 … 10`. `▼` / `▲` flag a value below or above the range.
* Values are shown by type: integers without decimals, dates in ISO 8601, arrays as `[3] 1, 2, 3`. Binary values (ByteString) are never written raw: they show as a summary such as `JPEG image · 33.5 kB · ffd8ffe0…`, and control characters in strings are replaced by `·`, so a value cannot garble the terminal.
* Press `Enter` on a monitored item to open the **value inspector**: the full value, following live updates. A ByteString shows as a hex + ASCII dump (`h`), as UTF-8 text (`t`) or as Base64 (`b`). Arrays show one element per line, and structures in full. `p` pauses the live updates.
* Press `u` in the Monitored Items panel to stop monitoring the selected row, or `u` in the tree to stop monitoring the selected node.
* Monitored items survive a reconnection: switching endpoint, or reconnecting from the recovery screen, creates them again on the new session.
* Hundreds of monitored items stay smooth: the list is redrawn at most four times per second, rewriting only the rows that changed, and keeps the selected row (highlighted in blue while the list has the keyboard) on the same item while values update. The Info log keeps its last 1,000 lines and is written in batches.

### 🟢 Connection status
A dot on the top right of the Info panel, next to the security badge, shows the health of the connection:
* 🟢 `● connected`
* 🟠 `● connecting…`, `● no answer 12s` (keep-alives are missing), `● reconnecting #3 45s` (the connection was lost; node-opcua is retrying, attempt 3, for 45 s)
* 🔴 `● disconnected`

### 🚨 Alarms & Conditions: Acknowledge, Confirm, Comment (New!)
Press **`a`** to open the Alarms panel: one row per condition, with its event type, source, message, severity and its state in words (`active · UNACKED`, `inactive · acked · UNCONFIRMED`, `disabled`), coloured by what it waits for.
* Select an alarm and press **`Enter`**: a menu offers only what its state allows — **`a`** acknowledge, **`c`** confirm (when the condition has a ConfirmedState and is acknowledged), **`t`** add a comment.
* Then type a comment (optional for acknowledge and confirm) and press `Enter`. The result shows on the panel border and in the log: `✔ LevelAlarm acknowledged`, or why the server refused it (`BadConditionBranchAlreadyAcked`, `BadUserAccessDenied`, …).
* The selection stays on the same alarm while new events arrive.

### 🩻 Server View (New!)
Press **`s`** to see how the server is doing and **who else is connected**. Every label is the OPC UA name of the field (Part 5: `ServerStatus`, `ServerDiagnosticsSummary`, `SessionDiagnostics`, `SubscriptionDiagnostics`, `ServerCapabilities`, `OperationLimits`…), so what you read is what you find in the address space. A label in parentheses, like `(Uptime)` or `(Status)`, is worked out by opcua-commander and is not an OPC UA field.

* **ServerStatus**: State, ServiceLevel, StartTime, CurrentTime and `(ClockOffset)` from this machine, SecondsTillShutdown, RedundancySupport, Auditing.
* **ServerDiagnosticsSummary**: CurrentSessionCount, CurrentSubscriptionCount, timeouts, rejected requests and sessions (▲ when they rise while you watch).
* **(This client)**: who the session runs as, round trip, monitored items, reconnections, requests and bytes.
* **ServerCapabilities**, **OperationLimits** (`no limit` for 0), **BuildInfo**, **ServerProfileArray**, **LocaleIdArray**.

A line marked **▸** opens a page; **`Backspace`** comes back, and the label shows where you are (`Server › SessionDiagnosticsArray (3) › …`):
* **CurrentSessionCount ▸** — the `SessionDiagnosticsArray`: one row per session (this client marked ●) with SessionName, ClientUserIdOfSession, ApplicationName, ClientConnectionTime, ClientLastContactTime, CurrentSubscriptionsCount, CurrentMonitoredItemsCount, CurrentPublishRequestsInQueue, TotalRequestCount, ErrorCount, UnauthorizedRequestCount, and a `(Status)`: *active*, *idle* (no contact for half the ActualSessionTimeout), *timing out* (80 %), *no publish requests* (has subscriptions but nothing queued).
* **A session ▸** — its `SessionDiagnostics`, `ClientDescription`, `SessionSecurityDiagnostics` (ClientUserIdOfSession, ClientUserIdHistory, AuthenticationMechanism, SecurityMode and SecurityPolicyUri), its subscriptions, and the services it used (ReadCount, CreateMonitoredItemsCount…, with their ErrorCount). A field the server leaves empty shows as `—`, never as anonymous; on your own session, `(User)` says who this client activated it as.
* **ClientCertificate ▸** — the certificate the client sent: Subject, Issuer (self-signed?), SerialNumber, SignatureAlgorithm, PublicKey (RSA size or EC curve), NotBefore / NotAfter and what is left, the SubjectAltName URI checked against the client's ApplicationUri (`(UriMismatch)` when they differ), DNS and IP names, BasicConstraints, KeyUsage, ExtendedKeyUsage, key identifiers, the chain, and the SHA-1 / SHA-256 thumbprints. **`w`** writes it to a PEM file named as a certificate store names it (`<CommonName>[<sha1>].pem`), ready to drop in a server's `trusted/certs` folder.
* **CurrentSubscriptionCount ▸** — the `SubscriptionDiagnosticsArray`: PublishingInterval, Priority, CurrentKeepAliveCount / MaxKeepAliveCount, CurrentLifetimeCount / MaxLifetimeCount, MonitoredItemCount, NotificationsCount, LatePublishRequestCount, MonitoringQueueOverflowCount, DiscardedMessageCount, and a `(Status)`: *ok*, *late* (CurrentLifetimeCount > 0), *expiring* (half of MaxLifetimeCount), *disabled*, *losing data* (overflows or discards rising). **A subscription ▸** shows every `SubscriptionDiagnostics` field.
* **Rejected… ▸** — the rejection counters, and the sessions with errors. **Max… ▸** — every capability and operation limit. **ServerProfileArray ▸** — the full profile list.

These pages read the diagnostics again every second. The users, security modes and certificates come from `SessionSecurityDiagnosticsArray`, which servers give only to a secure session with the rights to see it — node-opcua: a SignAndEncrypt channel and a user with the SecurityAdmin, ConfigureAdmin or Supervisor role. The sessions table then gains a SecurityMode column (None in red). Otherwise the page says why, with **`e`** (endpoints) and **`i`** (switch user) to get there. The server must have its diagnostics on (`EnabledFlag`).

The view opens as a **popup**; **`d`** docks it over the Attributes / References area, where **`Tab`** reaches it like the other panels (and `d` again makes it a popup). The overview follows the width: one column of key figures on a narrow terminal, two or three with every detail on a wide one; **`+`** / **`-`** show more or less. **`g`** goes to the node behind a line in the tree (a session object, a variable to monitor with `m`).

### 🎨 Namespace Table (New!)
Press **`n`** for the namespace table: index, URI, and the version and publication date from the server's NamespaceMetadata objects. Each namespace shows in the colour it has in the tree, the References panel and the Alarms panel; 26 colours, so up to 26 namespaces each get their own (past that, `≡ns1` says which one shares it). **`Enter`** goes to the namespace's metadata object in the tree.

### 👤 Switch User on the Open Session (New!)
Press **`i`** to run the session as another user without reconnecting (OPC UA ActivateSession): subscriptions and monitored items stay.
* The dialog offers only the identity types the endpoint accepts: **`a`** anonymous, **`u`** user name and password (the password is masked), **`c`** X509 certificate and private key files (PEM or DER, `~` allowed).
* The Info border shows who the session runs as (`as UserName operator`).
* When the server refuses the new identity, the session keeps the previous one and the reason is shown (`BadIdentityTokenRejected`, `BadUserAccessDenied`, …), with **`r`** to try again.

### ⚡ Method Calls (New!)
Select a method in the tree and press **`k`**: a dialog shows one field per input argument, with its data type, description and what to type.
* Values are checked as you type: `300` for a `Byte` or `abc` for a `Double` is flagged before anything is sent.
* Enumerations take a name or a number (`Running` or `0`), arrays take `[1, 2, 3]` or `1, 2, 3`, dates take ISO 8601 or `now`, and NodeIds, GUIDs and hex byte strings are supported.
* The output arguments and the status of the call (`✔ Good · 3 ms`, or the server's `Bad…` code) appear in place, so you can call again with other values; each call is also written to the log.
* The values you typed are kept per method for the session.

### 🩺 Connection Recovery (New!)
When opcua-commander cannot connect, it says why and how to fix it instead of showing an empty tree:
* **No server answers** (wrong port, server down, unknown host): the first attempt now gives up after a few seconds instead of retrying forever; press `r` to try again.
* **The server does not trust opcua-commander's certificate**: the screen shows the certificate file and its SHA-1 thumbprint to trust on the server.
* **The user is refused**: press `a` to connect anonymously.
* In every case where the server answers, its endpoints are listed: pick one and press `Enter` to connect to it without restarting. The equivalent command line (`--mode ecc`, `-s … -P …`) is shown for the next time.

### 🔐 Secure Connections & Security Profiles
* Full support for anonymous connections, Username/Password and X509 user certificate authentication.
* Message Security Modes `None`, `Sign`, `SignAndEncrypt`.
* RSA Security Policies `Basic256Sha256`, `Aes128_Sha256_RsaOaep`, `Aes256_Sha256_RsaPss` (and the deprecated `Basic128Rsa15`, `Basic256`), and the **ECC** Security Policies `ECC_nistP256`, `ECC_nistP256_AesGcm`, `ECC_nistP256_ChaChaPoly`.
* Names are case-insensitive. Giving a policy without a mode means `SignAndEncrypt`. Unknown or contradictory options are reported instead of silently falling back to an insecure connection.

### 🖥️ Built-in Logger Console
* Live transaction, message size, subscription events, renewal logs, and error diagnostic reporting inside a separate, clearable log panel.

---

## 🛠️ Installation & Usage

### 📦 Via npm (Global)
```bash
npm install -g opcua-commander
opcua-commander -e opc.tcp://localhost:26543
```
*Note for Ubuntu/Linux users experiencing EACCES permission errors:*
```bash
sudo npm install -g opcua-commander --unsafe-perm=true --allow-root
```

### 🛍️ Via Snap Store
```bash
sudo snap install opcua-commander
opcua-commander -e opc.tcp://localhost:26543
```

### 🐳 Via Docker
Build the docker image:
```bash
docker build . -t opcua-commander
```
Run the docker image:
```bash
docker run -it opcua-commander -e opc.tcp://localhost:26543
```

### 🛠️ From Source
```bash
git clone https://github.com/node-opcua/opcua-commander.git
cd opcua-commander
npm install
npm run build
node bin/opcua-commander -e opc.tcp://localhost:26543
```

### 🔧 Security Command-Line Options
| Option | Meaning |
| --- | --- |
| `-s, --securityMode <mode>` | `None`, `Sign` or `SignAndEncrypt` |
| `-P, -y, --securityPolicy <policy>` | an RSA or ECC policy, e.g. `Aes256_Sha256_RsaPss`, `ECC_nistP256_AesGcm` |
| `--ecc` | connect with ECC: `ECC_nistP256_AesGcm` + `SignAndEncrypt`, unless `-P` / `-s` say otherwise |
| `-m, --mode <mode>` | `auto`, `ecc`, `rsa` or `none`: pick the endpoint from what the server offers |
| `--secure` | same as `--mode auto` (with `--ecc`: `--mode ecc`) |
| `-l, --endpoints` | print the server's endpoints, certificates and connect commands, then exit |

### 🧪 Try ECC Locally
The bundled test server offers RSA **and** ECC endpoints:
```bash
npm run test-server                                   # opc.tcp://localhost:4334
node bin/opcua-commander -e opc.tcp://localhost:4334 --endpoints
node bin/opcua-commander -e opc.tcp://localhost:4334 --ecc
```
On the first ECC connection the server rejects the unknown client certificate: move it from `test-bed/pki/rejected/` to `test-bed/pki/trusted/certs/` and connect again.

---

## 🎹 Interactive Keyboard Shortcuts

### Global
* **`e`**: Open / close the Endpoint Viewer.
* **`?` or `F1`**: Help.
* **`Tab` / `Shift-Tab`**: Cycle focus between panels.

### Endpoint Viewer
* **`Arrow Up / Down`**: Select an endpoint.
* **`Tab`**: Switch between the endpoint list and the details.
* **`Enter`**: Switch the connection to the selected endpoint (asks first: `y` to switch, `n` or `Escape` to cancel).
* **`l`**: Write the command line for the selected endpoint into the log.
* **`c`**: Show / hide this client's RSA and ECC certificates.
* **`R`**: Refresh.
* **`Escape`, `q` or `e`**: Close.

### Value Inspector (`Enter` on a monitored item)
* **`h` / `t` / `b`** or **`Tab`**: Hex + ASCII dump, text, or Base64 (for a ByteString).
* **`Arrow Up / Down`, `PageUp / PageDown`, `g` / `G`**: Scroll.
* **`p`**: Pause / resume the live updates.
* **`Escape`, `q` or `Enter`**: Close.

### Server View (`s`)
* **`↑` / `↓`**, **`PageUp` / `PageDown`**, **`Home` / `End`**: Select a line.
* **`Enter`** / **`→`**: Open the page behind a **▸** line (sessions, a session, subscriptions, a subscription, rejections, limits, profiles); on another line, go to its node in the tree.
* **`Backspace`** / **`←`**: Back to the previous page.
* **`g`**: Go to the node behind the line in the tree.
* **`w`**: On a ClientCertificate page, write the certificate to a PEM file in the current folder.
* **`d`**: Dock over the Attributes / References area (in the `Tab` cycle) or back to a popup.
* **`+`** / **`-`**: More / less detail on the overview. **`R`**: Read everything again.
* **`s`** / **`Esc`**: Close.

### Namespace Table (`n`)
* **`↑` / `↓`**, **`Enter`**: Go to the namespace's metadata object in the tree. **`Esc`** / **`n`**: Close.

### Switch User (`i`)
* **`a`** / **`u`** / **`c`**: Anonymous, user name and password, or X509 certificate (only those the endpoint accepts).
* **`Enter`**: Next field, then switch. **`Ctrl-U`** clears the field. **`Esc`**: Cancel.

### Alarms Panel (`a`)
* **`Arrow Up / Down`**: Select an alarm.
* **`Enter`**: Acknowledge (`a`), confirm (`c`) or comment (`t`) the selected alarm, then type a comment and press `Enter`.
* **`a`**: Close the panel.

### Method Call Dialog (`k` on a method)
* **`Tab` / `Shift-Tab` / `Arrow Up / Down`**: Move between the input arguments.
* **`Backspace`, `Ctrl-U`**: Delete a character, clear the field.
* **`Enter`**: Call the method.
* **`Escape`**: Close.

### Connection Recovery Screen
* **`r`**: Try again with the same settings.
* **`Arrow Up / Down`, `Enter`**: Pick an endpoint of the server and connect to it.
* **`a`**: Connect anonymously (after the server refused the user).
* **`q` or `Ctrl-C`**: Quit.

### Address Space Explorer Tree
* **`Arrow Up / Down`**: Navigate through tree items.
* **`Arrow Right / +`**: Expand folder.
* **`Arrow Left / -`**: Collapse folder.
* **`f` or `/`**: Activate Search/Filter Bar.
* **`m`**: Monitor current node.
* **`k`**: Call the selected method.
* **`H`**: View history/attributes panel.
* **`r`**: Refresh current node children.
* **`q` or `Ctrl-C`**: Quit.

### Search Bar (Active Mode)
* **`F3`**: Next string match (standard search).
* **`Shift-F3`**: Previous string match (standard search).
* **`Ctrl-U`**: Instantly clear the entire search box.
* **`Enter`**: Apply search, or execute GoTo Node ID search if Node ID format is matched.
* **`Escape`**: Cancel search and close the search bar.

---

## 🤝 Contributing
Contributions, bug reports, and suggestions are always welcome! Feel free to open issues or pull requests on [GitHub](https://github.com/node-opcua/opcua-commander).

---

## 💎 Created & Maintained by Sterfive
`opcua-commander` and the underlying [node-opcua](https://github.com/node-opcua/node-opcua) stack are proudly designed, developed, and maintained by **[Sterfive](https://www.sterfive.com/)**, the leading expert organization in industrial IoT, OPC UA technology, custom client/server integrations, and professional support.

Need professional support, custom industrial IoT features, or enterprise-grade OPC UA guidance? Visit **[sterfive.com](https://www.sterfive.com/)** or reach out for expert consulting services.

License: [MIT](LICENSE)

