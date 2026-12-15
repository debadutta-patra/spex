import { describe, expect, it } from "vitest";

import { DEFAULT_SPECTRUM } from "./boot";

describe("DEFAULT_SPECTRUM", () => {
  it("is relative, so it resolves against SPEX_DATA_ROOT", () => {
    expect(DEFAULT_SPECTRUM).toBe("2d_real.ft2");
    expect(DEFAULT_SPECTRUM.startsWith("/")).toBe(false);
  });
});
