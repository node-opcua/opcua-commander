/**
 * The connection status dot, on the top right of the Info border, next to the
 * security badge:
 *   ● connected            green
 *   ● connecting…          orange
 *   ● no answer 12s        orange: keep-alives are missing, the server may be gone
 *   ● reconnecting #3 45s  orange: the channel was lost, node-opcua is retrying
 *   ● disconnected         red
 */
import type { ConnectionState } from "../model/model.js";

const GREEN = "{green-fg}";
const ORANGE = "{#ff9900-fg}";
const RED = "{red-fg}";

/** 75 → "1m15s" */
export function shortDuration(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000));
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m${String(s % 60).padStart(2, "0")}s`;
  return `${Math.floor(m / 60)}h${String(m % 60).padStart(2, "0")}m`;
}

/** the dot and a few words, as blessed tags */
export function connectionStatusTags(state: ConnectionState, now = new Date()): string {
  const elapsed = shortDuration(now.getTime() - state.since.getTime());
  switch (state.kind) {
    case "connected":
      return `${GREEN}●{/} {gray-fg}connected{/gray-fg}`;
    case "connecting":
      return `${ORANGE}●{/} ${ORANGE}connecting…{/}`;
    case "no-keepalive":
      return `${ORANGE}●{/} ${ORANGE}no answer ${elapsed}{/}`;
    case "reconnecting":
      return `${ORANGE}●{/} ${ORANGE}reconnecting${state.attempts ? ` #${state.attempts}` : ""} ${elapsed}{/}`;
    case "disconnected":
    default:
      return `${RED}●{/} ${RED}disconnected{/}`;
  }
}

/** true while the status shows a growing duration, so it must be redrawn every second */
export function statusIsTicking(state: ConnectionState): boolean {
  return state.kind === "reconnecting" || state.kind === "no-keepalive";
}
