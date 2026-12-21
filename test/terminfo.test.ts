import { describe, it, expect, vi } from "vitest";
import blessed from "blessed";
import { skippedCapabilities } from "../lib/blessed-terminfo-fix.js";

// iTerm2's own terminfo (TERMINFO=/Applications/iTerm.app/Contents/Resources/terminfo)
const ITERM_SETULC = "\u001b[58::2::%p1%{65536}%/%d::%p1%{256}%/%{255}%&%d::%p1%{255}%&%d%;m";

describe("blessed terminfo compiler", () => {
  it("skips a capability it cannot compile, silently, instead of throwing", () => {
    const tput = Object.create((blessed as any).Tput.prototype);
    tput.options = {};
    const consoleError = vi.spyOn(console, "error");
    const compiled = tput._compile({}, "Setulc", ITERM_SETULC);
    expect(typeof compiled).toBe("function");
    expect(compiled([0xff0000])).toBe("");
    expect(consoleError).not.toHaveBeenCalled();
    expect(skippedCapabilities).toContain("Setulc");
    consoleError.mockRestore();
  });

  it("still compiles ordinary capabilities", () => {
    const tput = Object.create((blessed as any).Tput.prototype);
    tput.options = {};
    const setaf = tput._compile({}, "setaf", "\u001b[%?%p1%{8}%<%t3%p1%d%e%p1%{16}%<%t9%p1%{8}%-%d%e38;5;%p1%d%;m");
    expect(setaf([1])).toBe("\u001b[31m");
  });
});
