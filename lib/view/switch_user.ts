/**
 * Switch user (key [i]): re-activate the session as another user, without a
 * new connection, so the subscriptions and monitored items stay.
 *
 *   ┌ Switch user ─────────────────────────────────────────────┐
 *   │ Running as UserName operator                              │
 *   │ This endpoint accepts: Anonymous, UserName, X509          │
 *   │                                                           │
 *   │ a anonymous    u user name & password    c X509    Esc    │
 *   └───────────────────────────────────────────────────────────┘
 *
 * Only the identity types the endpoint accepts are offered. When the server
 * refuses the new identity, the session keeps the previous one and the reason
 * is shown, with a retry.
 */
import os from "os";
import path from "path";
import blessed from "blessed";
import { UserIdentityInfo, UserTokenType } from "node-opcua-client";
import { loadCertificateIdentity, Model, SwitchUserResult } from "../model/model.js";
import type { ChoicePrompt } from "./choice_prompt.js";
import type { TextPrompt } from "./text_prompt.js";

const TOKEN_NAMES: Partial<Record<UserTokenType, string>> = {
  [UserTokenType.Anonymous]: "Anonymous",
  [UserTokenType.UserName]: "UserName",
  [UserTokenType.Certificate]: "X509",
  [UserTokenType.IssuedToken]: "IssuedToken",
};

/** "~/certs/user.pem" → "/home/me/certs/user.pem" */
export function expandHome(file: string): string {
  const trimmed = file.trim();
  if (trimmed === "~") return os.homedir();
  if (trimmed.startsWith("~/")) return path.join(os.homedir(), trimmed.slice(2));
  return trimmed;
}

export interface SwitchUserMemory {
  userName?: string;
  certificateFile?: string;
  privateKeyFile?: string;
}

/**
 * Open the switch-user dialog. `onDone` gets the outcome once the server has
 * answered (not called when the user cancels).
 */
export function openSwitchUser(
  model: Model,
  choicePrompt: ChoicePrompt,
  textPrompt: TextPrompt,
  memory: SwitchUserMemory = {},
  onDone?: (result: SwitchUserResult) => void
): void {
  const accepted = model.acceptedUserTokenTypes();
  // a session without endpoint information: offer them all, the server decides
  const offers = (type: UserTokenType) => accepted.length === 0 || accepted.includes(type);
  const acceptedText = accepted.length ? accepted.map((t) => TOKEN_NAMES[t] ?? String(t)).join(", ") : "unknown";

  const apply = async (identity: UserIdentityInfo) => {
    const result = await model.switchUser(identity);
    if (!result.ok) {
      console.log(`✖ user not changed: ${result.reason} - still running as ${model.currentUser}`);
      choicePrompt.open(
        "User not changed",
        [`{error-fg}${blessed.escape(result.reason)}{/error-fg}`, `Still running as {bold}${blessed.escape(model.currentUser)}{/bold}`],
        [
          { key: "r", label: "try again", run: () => openSwitchUser(model, choicePrompt, textPrompt, memory, onDone) },
          { key: "escape", label: "close" },
        ]
      );
    }
    onDone?.(result);
  };

  const askUserName = () =>
    textPrompt.open({
      title: "Switch user: user name",
      label: "User name",
      initial: memory.userName ?? "",
      required: true,
      submitLabel: "next",
      onSubmit: (userName) => {
        memory.userName = userName;
        textPrompt.open({
          title: `Switch user: password of ${userName}`,
          label: "Password",
          mask: true,
          submitLabel: "switch",
          onSubmit: (password) => apply({ type: UserTokenType.UserName, userName, password }),
        });
      },
    });

  const askCertificate = () =>
    textPrompt.open({
      title: "Switch user: X509 certificate",
      label: "Certificate file {muted-fg}(PEM or DER){/muted-fg}",
      initial: memory.certificateFile ?? "",
      required: true,
      submitLabel: "next",
      onSubmit: (certificateFile) => {
        memory.certificateFile = certificateFile;
        textPrompt.open({
          title: "Switch user: private key",
          label: "Private key file {muted-fg}(PEM){/muted-fg}",
          initial: memory.privateKeyFile ?? "",
          required: true,
          submitLabel: "switch",
          onSubmit: async (privateKeyFile) => {
            memory.privateKeyFile = privateKeyFile;
            let identity: UserIdentityInfo;
            try {
              identity = loadCertificateIdentity(expandHome(certificateFile), expandHome(privateKeyFile)).identity;
            } catch (err) {
              const reason = (err as Error).message;
              console.log(`✖ user not changed: ${reason}`);
              choicePrompt.open("User not changed", [`{error-fg}${blessed.escape(reason)}{/error-fg}`], [
                { key: "r", label: "try again", run: askCertificate },
                { key: "escape", label: "close" },
              ]);
              onDone?.({ ok: false, reason });
              return;
            }
            await apply(identity);
          },
        });
      },
    });

  const choices = [
    ...(offers(UserTokenType.Anonymous) ? [{ key: "a", label: "anonymous", run: () => apply({ type: UserTokenType.Anonymous }) }] : []),
    ...(offers(UserTokenType.UserName) ? [{ key: "u", label: "user name & password", run: askUserName }] : []),
    ...(offers(UserTokenType.Certificate) ? [{ key: "c", label: "X509 certificate", run: askCertificate }] : []),
    { key: "escape", label: "cancel" },
  ];
  choicePrompt.open(
    "Switch user",
    [
      `Running as {bold}${blessed.escape(model.currentUser)}{/bold}`,
      `This endpoint accepts: ${blessed.escape(acceptedText)}`,
      "{muted-fg}the session stays open: subscriptions and monitored items are kept{/muted-fg}",
    ],
    choices
  );
}
