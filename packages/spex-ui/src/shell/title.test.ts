import type { AxisMetadata, SpectrumMetadata } from "@spex/protocol";
import { describe, expect, it } from "vitest";

import { DEFAULT_PLANE } from "../state/store";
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

const rows = (label: string, size: number): AxisMetadata => ({ ...axis(label, size, false), interleaved: true });

const fid3d: SpectrumMetadata = {
  id: "s1",
  path: "fid/test%03d.fid",
  dims: 3,
  // The rows of 22 and the planes of 80 complex points, each a point of its own.
  axes: [axis("HN", 512, true), rows("15N", 44), rows("13C", 160)],
  fileTemplate: "test%03d.fid",
  dataRange: null,
  noiseMad: null,
};

describe("nmrDrawTitle", () => {
  it("writes a 3D FID series as nmrDraw does", () => {
    expect(nmrDrawTitle(fid3d, { ...DEFAULT_PLANE, z: 0, a: 0 })).toBe("3D, Plane Series: ./fid/test001.fid (512x2)(22x2)(80x2) 13C=1");
  });

  it("names the file of the shown plane: every file of a FID is a plane", () => {
    expect(nmrDrawTitle(fid3d, { ...DEFAULT_PLANE, z: 2, a: 0 })).toBe("3D, Plane Series: ./fid/test003.fid (512x2)(22x2)(80x2) 13C=3");
  });

  it("names the position on the axis not shown, and the whole series, for XZ and YZ planes", () => {
    expect(nmrDrawTitle(fid3d, { ...DEFAULT_PLANE, xAxis: 0, yAxis: 2, y: 6, z: 9 })).toBe(
      "3D, Plane Series: ./fid/test%03d.fid (512x2)(22x2)(80x2) 15N=7",
    );
    expect(nmrDrawTitle(fid3d, { ...DEFAULT_PLANE, xAxis: 1, yAxis: 2, x: 4 })).toMatch(/test%03d\.fid .* HN=5$/);
  });

  it("counts two files per complex point of a transformed axis", () => {
    const [x, y] = fid3d.axes;
    const half = { ...fid3d, axes: [x!, y!, axis("13C", 80, true, "freq")] };
    expect(nmrDrawTitle(half, { ...DEFAULT_PLANE, z: 2, a: 0 })).toBe("3D, Plane Series: ./fid/test005.fid (512x2)(22x2)(80x2) 13C=3");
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
    expect(nmrDrawTitle(ft2, { ...DEFAULT_PLANE, z: 0, a: 0 })).toBe("2D, Plane: ./2d_real.ft2 (512)(256)");
  });

  it("writes a 1D file as nmrDraw does, real or complex", () => {
    const one = (path: string, size: number, complex: boolean, domain: "time" | "freq"): SpectrumMetadata => ({
      id: "s3",
      path,
      dims: 1,
      axes: [axis("1H", size, complex, domain)],
      fileTemplate: null,
      dataRange: null,
      noiseMad: null,
    });
    expect(nmrDrawTitle(one("one.ft1", 1024, true, "freq"), { ...DEFAULT_PLANE, z: 0, a: 0 })).toBe("1D File: ./one.ft1 (1024x2)");
    expect(nmrDrawTitle(one("1d_real.ft1", 512, false, "freq"), { ...DEFAULT_PLANE, z: 0, a: 0 })).toBe("1D File: ./1d_real.ft1 (512x1)");
    expect(nmrDrawTitle(one("/data/run/test.fid", 16384, true, "time"), { ...DEFAULT_PLANE, z: 0, a: 0 })).toBe("1D File: ./run/test.fid (16384x2)");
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
    expect(planeFile(ft4, { ...DEFAULT_PLANE, z: 1, a: 2 })).toBe("ft/t03002.ft4");
    expect(nmrDrawTitle(ft4, { ...DEFAULT_PLANE, z: 1, a: 2 })).toBe("4D, Plane Series: ./ft/t03002.ft4 (8)(8)(4)(3) C=2 CA=3");
  });
});
