import { readFileSync } from "fs";

/**
 * The version of opcua-commander, as published.
 *
 * It is read from package.json at run time, so a release only has to bump that file.
 * package.json is one folder up from lib/ (sources), dist/ (tsc) and bin/ (the bundle) alike,
 * and npm always ships it.
 */
export const version: string = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")).version;
