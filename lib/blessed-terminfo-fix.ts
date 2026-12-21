/**
 * blessed 0.1.81 compiles every terminfo capability into a JavaScript function.
 * Recent terminfo entries have capabilities its compiler does not understand: for
 * example iTerm2, which sets TERMINFO to its own database, describes the
 * underline color as
 *
 *     Setulc=\E[58::2::%p1%{65536}%/%d::%p1%{256}%/%{255}%&%d::%p1%{255}%&%d%;m
 *
 * blessed then prints "Error on xterm-256color.Setulc" with the generated code
 * on stderr and throws away the whole terminfo for its internal xterm copy.
 *
 * Here a capability that cannot be compiled is left out instead, quietly: the
 * rest of the terminal's own terminfo is kept. opcua-commander never uses those
 * capabilities.
 */
import blessed from "blessed";

type CompiledCapability = ((...args: unknown[]) => unknown) | string;

const Tput = (blessed as unknown as { Tput: { prototype: Record<string, unknown> } }).Tput;
const PATCHED = Symbol.for("opcua-commander.tput-compile-patched");

export const skippedCapabilities: string[] = [];

if (Tput && typeof Tput.prototype._compile === "function" && !Tput.prototype[PATCHED as unknown as string]) {
  const originalCompile = Tput.prototype._compile as (this: unknown, info: unknown, key: string, str: string) => CompiledCapability;
  Tput.prototype._compile = function (this: unknown, info: unknown, key: string, str: string): CompiledCapability {
    const consoleError = console.error;
    console.error = () => undefined; // blessed reports the failure itself, before throwing
    try {
      return originalCompile.call(this, info, key, str);
    } catch {
      skippedCapabilities.push(key);
      return () => "";
    } finally {
      console.error = consoleError;
    }
  };
  Tput.prototype[PATCHED as unknown as string] = true;
}
