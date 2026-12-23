import type { SpectrumMetadata } from "@spex/protocol";
import { describe, expect, it, vi } from "vitest";

import { seriesOf } from "./series-file";

/** A backend that opens every file as `opened`. */
function backend(opened: string) {
  return {
    openSpectrum: vi.fn(async () => ({ id: "s1", path: opened }) as SpectrumMetadata),
    closeSpectrum: vi.fn(async () => undefined),
  };
}
const closed = () => false;

describe("seriesOf", () => {
  it("turns one plane into its series, in the folder as it was given", async () => {
    const p = backend("/real/data/mask/test%03d.fid");
    await expect(seriesOf(p, "link/mask/test002.fid", closed)).resolves.toBe("link/mask/test%03d.fid");
    expect(p.closeSpectrum).toHaveBeenCalledWith("s1");
    await expect(seriesOf(backend("p%04d.fid"), "p0012.fid", closed)).resolves.toBe("p%04d.fid");
  });

  it("leaves a file alone that is a whole spectrum", async () => {
    await expect(seriesOf(backend("/d/mask2024.fid"), "/d/mask2024.fid", closed)).resolves.toBe("/d/mask2024.fid");
    // A link to a plane of another series: that series is not beside the link.
    await expect(seriesOf(backend("/d/test%03d.fid"), "/d/first1.fid", closed)).resolves.toBe("/d/first1.fid");
  });

  it("does not open names that cannot be a plane", async () => {
    const p = backend("x");
    await expect(seriesOf(p, "mask/test%03d.fid", closed)).resolves.toBe("mask/test%03d.fid");
    await expect(seriesOf(p, "run2/mask.fid", closed)).resolves.toBe("run2/mask.fid");
    expect(p.openSpectrum).not.toHaveBeenCalled();
  });

  it("does not close a spectrum in use, and keeps a file that is none", async () => {
    const p = backend("mask/test%03d.fid");
    await seriesOf(p, "mask/test001.fid", (id) => id === "s1");
    expect(p.closeSpectrum).not.toHaveBeenCalled();
    p.openSpectrum.mockRejectedValueOnce(new Error("not NMRPipe format"));
    await expect(seriesOf(p, "notes1.txt", closed)).resolves.toBe("notes1.txt");
  });
});
