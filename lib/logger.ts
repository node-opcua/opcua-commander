import { format } from "util";

/** the Info window keeps the last lines only: blessed makes one element per line */
export const MAX_LOG_LINES = 1000;
/** log lines are written to the screen in batches, at most this often (ms) */
const FLUSH_DELAY = 100;

let logBuffer: string[] = [];
let logWindow: any = null;
let pending: string[] = [];
let flushTimer: NodeJS.Timeout | undefined;
const oldConsoleLog = console.log;

/** write the queued lines in one go, drop the oldest beyond MAX_LOG_LINES, render once */
export function flushLog(): void {
  if (flushTimer) {
    clearTimeout(flushTimer);
    flushTimer = undefined;
  }
  if (!logWindow || pending.length === 0) return;
  const lines = pending;
  pending = [];
  const items: any[] = logWindow.items;
  // follow the end of the log, unless the user scrolled up to read it
  const following = items.length === 0 || (logWindow.selected ?? 0) >= items.length - 1;
  const total = items.length + lines.length;
  if (total > MAX_LOG_LINES) {
    const kept = items.slice(Math.max(0, items.length - (MAX_LOG_LINES - Math.min(lines.length, MAX_LOG_LINES)))).map((el: any) => el.getContent());
    logWindow.setItems([...kept, ...lines].slice(-MAX_LOG_LINES));
  } else {
    for (const line of lines) logWindow.addItem(line);
  }
  if (following) logWindow.select(logWindow.items.length - 1);
  logWindow.screen.render();
}

function queue(str: string): void {
  pending.push(...str.split("\n"));
  if (pending.length > MAX_LOG_LINES) pending = pending.slice(-MAX_LOG_LINES);
  if (!flushTimer) flushTimer = setTimeout(flushLog, FLUSH_DELAY);
}

export function initLogger() {
  console.log = (...args: any[]) => {
    const str = format(args[0], ...args.slice(1));
    if (logWindow) {
      queue(str);
    } else {
      logBuffer.push(str);
      // Also call old console log so it's visible before blessed starts
      oldConsoleLog.apply(console, args);
    }
  };
}

export function setLogWindow(window: any) {
  logWindow = window;
  if (logWindow && logBuffer.length > 0) {
    logBuffer.forEach((str) => queue(str));
    logBuffer = [];
    flushLog();
  }
}
