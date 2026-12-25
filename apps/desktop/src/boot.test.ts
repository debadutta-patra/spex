import { describe, expect, it } from "vitest";

import { DEFAULT_SPECTRUM, startView } from "./boot";

describe("DEFAULT_SPECTRUM", () => {
  it("is relative, so it resolves against SPEX_DATA_ROOT", () => {
    expect(DEFAULT_SPECTRUM).toBe("2d_real.ft2");
    expect(DEFAULT_SPECTRUM.startsWith("/")).toBe(false);
  });
});

describe("startView", () => {
  const named = (file: string | null, conversionDir: string | null) => ({ startRequest: async () => ({ file, conversionDir }) });
  const failing = { startRequest: () => Promise.reject(new Error("no answer")) };

  it("is the file of the command line", async () => {
    for (const dev of [true, false]) {
      await expect(startView(named("/data/a.ft2", null), dev)).resolves.toEqual({ file: "/data/a.ft2" });
    }
  });

  it("is the conversion page for raw data", async () => {
    for (const dev of [true, false]) {
      await expect(startView(named(null, "/data/hsqc"), dev)).resolves.toEqual({
        initialWorkspace: "conversion",
        initialConversionDir: "/data/hsqc",
      });
    }
  });

  it("is the default in development only: an installed app starts empty", async () => {
    for (const provider of [named(null, null), failing]) {
      await expect(startView(provider, true)).resolves.toEqual({ file: DEFAULT_SPECTRUM });
      await expect(startView(provider, false)).resolves.toEqual({ file: undefined });
    }
  });
});
