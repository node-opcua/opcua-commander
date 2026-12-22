/**
 * Width-safe text with blessed tags ("{red-fg}…{/red-fg}", "{bold}", "{open}"):
 * a box wraps a line that is too long at a space of its own choosing, which
 * breaks columns and puts a lone word on a line. These helpers make every
 * line fit before the box sees it.
 */

type Token = { tag: string } | { text: string };

function tokens(line: string): Token[] {
  const out: Token[] = [];
  const re = /\{(\/?[a-z0-9-]*)\}/g;
  let last = 0;
  for (let m = re.exec(line); m; m = re.exec(line)) {
    if (m.index > last) out.push({ text: line.slice(last, m.index) });
    // {open} and {close} stand for "{" and "}": one character of text
    if (m[1] === "open" || m[1] === "close") out.push({ text: m[1] === "open" ? "\u0000" : "\u0001" });
    else out.push({ tag: m[1] });
    last = m.index + m[0].length;
  }
  if (last < line.length) out.push({ text: line.slice(last) });
  return out;
}

const unescape = (text: string) => text.replace(/\u0000/g, "{open}").replace(/\u0001/g, "{close}");

/** the width of a line on screen, without its tags */
export function visibleWidth(line: string): number {
  return tokens(line).reduce((n, t) => n + ("text" in t ? [...t.text].length : 0), 0);
}

/**
 * Word-wrap a tagged line to `width`: the tags open at a break are closed at
 * the end of the line and opened again on the next one. A word longer than the
 * width is cut. Continuation lines start with `indent`.
 */
export function wrapTagged(line: string, width: number, indent = ""): string[] {
  if (width <= 0 || visibleWidth(line) <= width) return [line];
  const lines: string[] = [];
  const open: string[] = [];
  let current = "";
  let used = 0;
  const closeAll = () => open.slice().reverse().map((t) => `{/${t}}`).join("");
  const reopen = () => open.map((t) => `{${t}}`).join("");
  const breakLine = () => {
    lines.push((current + closeAll()).replace(/\s+((\{\/[a-z0-9-]*\})*)$/, "$1"));
    current = indent + reopen();
    used = [...indent].length;
  };
  for (const token of tokens(line)) {
    if ("tag" in token) {
      current += `{${token.tag}}`;
      if (token.tag.startsWith("/")) {
        const i = open.lastIndexOf(token.tag.slice(1));
        if (i >= 0) open.splice(i, 1);
        else if (token.tag === "/") open.length = 0;
      } else if (token.tag) open.push(token.tag);
      continue;
    }
    // words and the spaces after them
    for (const piece of token.text.match(/\S+\s*|\s+/g) ?? []) {
      const word = piece.replace(/\s+$/, "");
      let chars = [...word];
      if (used + chars.length > width && used > [...indent].length) breakLine();
      while (used + chars.length > width) {
        const room = Math.max(1, width - used);
        current += unescape(chars.slice(0, room).join(""));
        chars = chars.slice(room);
        breakLine();
      }
      current += unescape(chars.join(""));
      used += chars.length;
      const spaces = [...piece].length - [...word].length;
      if (spaces && used < width) {
        const kept = Math.min(spaces, width - used);
        current += " ".repeat(kept);
        used += kept;
      }
    }
  }
  if (current.trim()) lines.push(current);
  return lines;
}

/** every line of `lines` fitted to `width` */
export function fitLines(lines: string[], width: number): string[] {
  return lines.flatMap((line) => wrapTagged(line, width, "  "));
}
