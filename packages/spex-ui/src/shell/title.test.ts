import type { AxisMetadata, SpectrumMetadata } from "@spex/protocol";
import { describe, expect, it } from "vitest";

import { displayPath, formatTemplate, nmrDrawTitle, planeFile } from "./title";

const axis = (label: string, size: number, complex: boolean, domain: "time" | "freq" = "time"): AxisMetadata => ({
  label,
  size,
  swHz: 1000,
  origHz: 0,
  obsMhz: 100,
  complex,
  domain,
});

const fid3d: SpectrumMetadata = {
  id: "s1",
  path: "fid/test%03d.fid",
  dims: 3,
  axes: [axis("HN", 512, true), axis("15N", 22, true), axis("13C", 80, true)],
  fileTemplate: "test%03d.fid",
  dataRange: null,
  noiseMad: null,
};

describe("nmrDrawTitle", () => {
  it("writes a 3D FID series as nmrDraw does", () => {
    expect(nmrDrawTitle(fid3d, { z: 0, a: 0 })).toBe("3D, Plane Series: ./fid/test001.fid (512x2)(22x2)(80x2) 13C=1");
  });

  it("names the file of the shown plane (two files per complex point)", () => {
    expect(nmrDrawTitle(fid3d, { z: 2, a: 0 })).toBe("3D, Plane Series: ./fid/test005.fid (512x2)(22x2)(80x2) 13C=3");
  });

  it("writes a real 2D spectrum without plane numbers", () => {
    const ft2: SpectrumMetadata = {
      id: "s2",
      path: "2d_real.ft2",
      dims: 2,
      axes: [axis("HN", 512, false, "freq"), axis("N15", 256, false, "freq")],
      fileTemplate: null,
      dataRange: null,
      noiseMad: null,
    };
    expect(nmrDrawTitle(ft2, { z: 0, a: 0 })).toBe("2D, Plane: ./2d_real.ft2 (512)(256)");
  });

  it("shortens an absolute path to its last directory", () => {
    expect(displayPath("/data/hsqc/test.fid")).toBe("./hsqc/test.fid");
    expect(displayPath("./a/b.ft2")).toBe("./a/b.ft2");
  });

  it("fills one or two template fields", () => {
    expect(formatTemplate("t%03d.ft3", [7])).toBe("t007.ft3");
    expect(formatTemplate("t%02d%03d.ft4", [2, 15])).toBe("t02015.ft4");
    const ft4: SpectrumMetadata = {
      ...fid3d,
      path: "ft/t%02d%03d.ft4",
      dims: 4,
      axes: [axis("H", 8, false), axis("N", 8, false), axis("C", 4, false), axis("CA", 3, false)],
    };
    expect(planeFile(ft4, { z: 1, a: 2 })).toBe("ft/t03002.ft4");
    expect(nmrDrawTitle(ft4, { z: 1, a: 2 })).toBe("4D, Plane Series: ./ft/t03002.ft4 (8)(8)(4)(3) C=2 CA=3");
  });
});
