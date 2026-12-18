import type { NusScriptParams, ProcAxis, ProcParams } from "@spex/protocol";
import { describe, expect, it } from "vitest";

import {
  canExtrapolate,
  extrapOutput,
  extrapProblems,
  nusDefaultOutput,
  nusFiles,
  nusFormChanged,
  nusFormOf,
  nusOwnsPath,
  nusProblems,
  nusProjectionFiles,
  setExtrap,
  setNusZf,
  usesMask,
  usesSample,
  withExtrapPlan,
  withNusChoice,
  withoutExtrap,
} from "./nus-form";

function indirect(off: string): ProcAxis {
  return {
    sol: "none",
    lp: null,
    apod: { window: "SP", q1: off, q2: "0.95", q3: "1", elb: "0.0", glb: "0.0", goff: "0.0", c: null },
    zf: { mode: "zf", count: 1, auto: true },
    ft: { neg: false, alt: false, auto: false },
    p0: "0.0",
    p1: "0.0",
    ext: null,
    baseline: null,
  };
}

function defaults2d(): ProcParams {
  return {
    input: "test.fid",
    output: "test.ft2",
    x: { ...indirect("0.5"), sol: "sol", ext: { x1: "3%", xn: "47%", sw: true }, baseline: { ord: null } },
    y: indirect("0.5"),
    z: null,
    intermediate: null,
    exchangeYz: false,
    exchangeYa: false,
    pseudo3d: false,
  };
}

function defaults3d(): ProcParams {
  return {
    ...defaults2d(),
    input: "fid/test%03d.fid",
    output: "ft/test%03d.ft3",
    y: indirect("0.50"),
    z: indirect("0.50"),
    intermediate: "ft2/test%05d.ft2",
  };
}

/** The service's NUS defaults for the demo HNCA (IST, Extrapolate on). */
const HNCA: NusScriptParams = {
  method: "ist",
  ndim: 3,
  input: "fid/test%03d.fid",
  mask: "mask/test%03d.fid",
  sample: null,
  output: "ist/test%03d.ft3",
  extrapolate: true,
  axisArgs: ["-xEXTX1", "3%", "-xEXTXN", "47%"],
};

describe("NUS mode", () => {
  it("names outputs as nmrDraw does (§0.1)", () => {
    expect(nusDefaultOutput("ist", 3, true)).toBe("ist/test%03d.ft3");
    expect(nusDefaultOutput("ist", 3, false)).toBe("ist_nonuszf/test%03d.ft3");
    expect(nusDefaultOutput("rist", 3, true)).toBe("rist/test%03d.ft3");
    expect(nusDefaultOutput("smile", 3, true)).toBe("smile/test%03d.ft3");
    expect(nusDefaultOutput("hmsIst", 3, true)).toBe("hms_ist/test%03d.ft3");
    expect(nusDefaultOutput("maxEnt", 3, true)).toBe("maxent/test%03d.ft3");
    expect(nusDefaultOutput("nesta", 2, true)).toBe("nesta.ft2");
  });

  it("knows which methods take the mask and the schedule", () => {
    expect([usesMask("ist"), usesSample("ist")]).toEqual([true, false]);
    expect([usesMask("smile"), usesSample("smile")]).toEqual([false, true]);
    expect([usesMask("nesta"), usesSample("nesta")]).toEqual([true, true]);
    expect([usesMask("hmsIst"), usesSample("hmsIst")]).toEqual([false, true]);
  });

  it("keeps both Settings files and follows the menu with a default output", () => {
    const f = nusFormOf(HNCA);
    expect(f).toMatchObject({ mask: "mask/test%03d.fid", sample: "nuslist", ndim: 3 });
    const smile = withNusChoice(f, { method: "smile" });
    expect(smile.output).toBe("smile/test%03d.ft3");
    expect(withNusChoice(smile, { extrapolate: false }).output).toBe("smile_nonuszf/test%03d.ft3");
    // A typed output stays.
    const typed = withNusChoice({ ...f, output: "mine/test%03d.ft3" }, { method: "rist" });
    expect(typed.output).toBe("mine/test%03d.ft3");
  });

  it("compares the form with the script on disk", () => {
    const f = nusFormOf(HNCA);
    expect(nusFormChanged(f, HNCA)).toBe(false);
    expect(nusFormChanged(f, null)).toBe(true);
    expect(nusFormChanged(withNusChoice(f, { extrapolate: false }), HNCA)).toBe(true);
    // IST takes no schedule: changing it changes nothing.
    expect(nusFormChanged({ ...f, sample: "other" }, HNCA)).toBe(false);
    expect(nusFormChanged({ ...f, mask: "m/test%03d.fid" }, HNCA)).toBe(true);
  });

  it("reports what Update would refuse", () => {
    const f = nusFormOf(HNCA);
    expect(nusProblems(f)).toEqual([]);
    expect(nusProblems({ ...f, output: "ist.ft3" })[0]).toMatch(/file template/);
    expect(nusProblems({ ...f, mask: "" })[0]).toMatch(/NUS Mask/);
    expect(nusProblems({ ...f, method: "smile", sample: " " })[0]).toMatch(/NUS Schedule/);
    expect(nusProblems({ ...f, method: "maxEnt", ndim: 2, output: "maxent.ft2" })[0]).toMatch(/3D data only/);
  });

  it("finds the mask, the reconstruction and nusproj beside the script", () => {
    const f = nusFormOf(HNCA);
    expect(nusFiles("data/hnca/nmrproc.com", f)).toEqual({
      mask: "data/hnca/mask/test%03d.fid",
      sample: "data/hnca/nuslist",
      output: "data/hnca/ist/test%03d.ft3",
    });
    expect(nusProjectionFiles("data/hnca/nmrproc.com", f)!.map((b) => b.path)).toEqual([
      "data/hnca/nusproj/projXY.dat",
      "data/hnca/nusproj/projXZ.dat",
      "data/hnca/nusproj/projYZ.dat",
    ]);
    expect(nusProjectionFiles("x/nmrproc.com", { ...f, ndim: 2 })).toBeNull();
    expect(nusOwnsPath("data/hnca/nmrproc.com", f, "data/hnca/./nusproj/projXZ.dat")).toBe(true);
    expect(nusOwnsPath("data/hnca/nmrproc.com", f, "data/hnca/mask/test%03d.fid")).toBe(true);
    expect(nusOwnsPath("data/hnca/nmrproc.com", f, "data/hnca/ft/test%03d.ft3")).toBe(false);
  });
});

describe("NUS-style extrapolation", () => {
  it("applies to 2D and 3D, not to one XY plane", () => {
    expect(canExtrapolate(defaults2d())).toBe(true);
    expect(canExtrapolate(defaults3d())).toBe(true);
    expect(canExtrapolate({ ...defaults2d(), xyPlane: { temp: "tmp_xy.fid", z: 1, a: 1, clean: true } })).toBe(false);
    expect(canExtrapolate({ ...defaults2d(), y: null })).toBe(false);
  });

  it("renames a default output as nmrDraw does, and back", () => {
    const ist = setExtrap(defaults2d(), "ist");
    expect(ist.output).toBe("ist.ft2");
    expect(ist.extrap).toMatchObject({ method: "ist", yZf: null, zZf: null });
    expect(setExtrap(ist, "smile").output).toBe("smile.ft2");
    expect(setExtrap(ist, null).output).toBe("test.ft2");
    expect(setExtrap(ist, null).extrap).toBeUndefined();
    expect(setExtrap(defaults3d(), "rist").output).toBe("rist/test%03d.ft3");
    expect(setExtrap({ ...defaults2d(), output: "lp.ft2" }, "ist").output).toBe("ist.ft2");
    expect(setExtrap({ ...defaults2d(), output: "mine.ft2" }, "ist").output).toBe("mine.ft2");
    expect(extrapOutput("3D", "hmsIst")).toBe("hms_ist/test%03d.ft3");
  });

  it("turns LP and Exchange Y/Z off, which -nusZF does not write", () => {
    const p = { ...defaults3d(), exchangeYz: true, y: { ...indirect("0.5"), lp: { mode: "fb" as const, pred: null, ord: 8 } } };
    expect(extrapProblems({ ...p, extrap: { method: "ist", yZf: null, zZf: null, args: [] } })).toHaveLength(2);
    const q = setExtrap(p, "ist");
    expect(q.exchangeYz).toBe(false);
    expect(q.y!.lp).toBeNull();
    expect(extrapProblems(q)).toEqual([]);
  });

  it("takes -yNUSZF/-zNUSZF and the service's flags and sizes", () => {
    let p = setExtrap(defaults3d(), "smile");
    p = setNusZf(p, "yZf", "2");
    p = setNusZf(p, "zZf", "");
    expect(p.extrap).toMatchObject({ yZf: 2, zZf: null });
    expect(setNusZf(defaults2d(), "yZf", "2").extrap).toBeUndefined();
    const plan = { extrapArgs: ["-xEXTX1", "3%"], extrapTd: [32, 64] };
    expect(withExtrapPlan(p.extrap!, plan)).toMatchObject({ args: [], td: [32, 64] });
    expect(withExtrapPlan({ ...p.extrap!, method: "ist" }, plan)).toMatchObject({ args: ["-xEXTX1", "3%"], td: [] });
    expect(extrapProblems({ ...p, extrap: { ...p.extrap!, yZf: 40 } })[0]).toMatch(/up to 16/);
    expect(extrapProblems({ ...p, extrap: { ...p.extrap!, method: "nesta" } })[0]).toMatch(/IST, RIST and SMILE/);
    expect(withoutExtrap(p).extrap).toBeUndefined();
  });
});
