import { readFileSync } from "fs";
import { describe, expect, it } from "vitest";
import { version } from "../lib/version.js";

describe("version", () => {
  it("is the one in package.json", () => {
    const { version: published } = JSON.parse(readFileSync("package.json", "utf8"));
    expect(version).toBe(published);
    expect(version).toMatch(/^\d+\.\d+\.\d+/);
  });
});
