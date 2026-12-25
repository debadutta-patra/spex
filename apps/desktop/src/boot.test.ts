import { describe, expect, it } from "vitest";

import { DEFAULT_SPECTRUM, startSpectrum } from "./boot";

describe("DEFAULT_SPECTRUM", () => {
  it("is relative, so it resolves against SPEX_DATA_ROOT", () => {
    expect(DEFAULT_SPECTRUM).toBe("2d_real.ft2");
    expect(DEFAULT_SPECTRUM.startsWith("/")).toBe(false);
  });
});

describe("startSpectrum", () => {
  const named = { startFile: async () => "/data/a.ft2" };
  const none = { startFile: async () => null };
  const failing = { startFile: () => Promise.reject(new Error("no answer")) };

  it("is the file of the command line", async () => {
    await expect(startSpectrum(named, true)).resolves.toBe("/data/a.ft2");
    await expect(startSpectrum(named, false)).resolves.toBe("/data/a.ft2");
  });

  it("is the default in development only: an installed app starts empty", async () => {
    for (const provider of [none, failing]) {
      await expect(startSpectrum(provider, true)).resolves.toBe(DEFAULT_SPECTRUM);
      await expect(startSpectrum(provider, false)).resolves.toBeUndefined();
    }
  });
});
