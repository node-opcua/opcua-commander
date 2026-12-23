#!/usr/bin/env node
// checked before the program is loaded, so that an old Node.js gets this message and not a crash
const major = Number(process.versions.node.split(".")[0]);
if (major < 20) {
  console.error(`opcua-commander needs Node.js 20 or later (this is ${process.versions.node}).`);
  process.exit(1);
}
await import("./bundle.cjs");
