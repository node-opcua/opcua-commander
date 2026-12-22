import { describe, expect, it } from "vitest";
import { isLogNoise } from "../lib/logger.js";

describe("the Info log", () => {
  it("leaves out node-opcua's warning about the events that bracket a ConditionRefresh", () => {
    const warning = (nodeId: string) =>
      `16:20:08.956Z :client_alarm_tools            :97     not acknowledgeable condition ---- ${nodeId}  Variant { dataType: 0, arrayType: 0, value: null }`;
    expect(isLogNoise(warning("ns=0;i=2787"))).toBe(true); // RefreshStartEventType
    expect(isLogNoise(warning("ns=0;i=2788"))).toBe(true); // RefreshEndEventType
    // the same warning about any other event still shows: it would say something is wrong
    expect(isLogNoise(warning("ns=0;i=2041"))).toBe(false);
    expect(isLogNoise(warning("ns=0;i=27870"))).toBe(false);
    expect(isLogNoise("✔ DrumLevelHigh acknowledged")).toBe(false);
  });
});
