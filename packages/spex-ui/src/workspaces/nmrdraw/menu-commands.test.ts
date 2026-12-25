import { describe, expect, it } from "vitest";

import { hiddenAxes } from "../../state/plane-axes";
import { DEFAULT_PLANE } from "../../state/store";
import { extractAxes, NMRPIPE_PRESETS, parametersText, parseNmrPipeCommand, pointCoords } from "./menu-commands";

describe("NMRPipe Command", () => {
  it("has nmrDraw's ten presets, each one a function spex runs", () => {
    expect(NMRPIPE_PRESETS.map((p) => p.command)).toEqual([
      "SOL",
      "POLY -time",
      "SP -off 0.5 -end 1.0 -pow 1",
      "ZF -auto",
      "FT -auto",
      "EXT -left -sw",
      "LP -fb",
      "PS -p0 0.0 -p1 0.0",
      "HT",
      "POLY -auto -ord 1",
    ]);
    for (const p of NMRPIPE_PRESETS) {
      expect(() => parseNmrPipeCommand(p.command), p.command).not.toThrow();
    }
  });

  it("reads one stage, with or without nmrPipe -fn", () => {
    expect(parseNmrPipeCommand("  FT -auto ")).toEqual({ fn: "FT", args: "-auto" });
    expect(parseNmrPipeCommand("nmrPipe -fn EM -lb 5")).toEqual({ fn: "EM", args: "-lb 5" });
    expect(parseNmrPipeCommand("-fn HT")).toEqual({ fn: "HT", args: "" });
    expect(() => parseNmrPipeCommand("TP")).toThrow(/not one of/);
    expect(() => parseNmrPipeCommand("")).toThrow(/Type a function/);
  });
});

describe("Extract 2D axes", () => {
  const xy = DEFAULT_PLANE;

  it("names the plot axes H and V and the hidden ones Z and A", () => {
    expect(hiddenAxes(xy, 4)).toEqual([2, 3]);
    expect(extractAxes("HZ", xy, 3)).toEqual([0, 2]);
    expect(extractAxes("VZ", xy, 3)).toEqual([1, 2]);
    expect(extractAxes("HA", xy, 4)).toEqual([0, 3]);
    expect(extractAxes("VA", xy, 4)).toEqual([1, 3]);
    expect(extractAxes("ZA", xy, 4)).toEqual([2, 3]);
    // An XZ view: Z is the hidden Y axis.
    expect(extractAxes("HZ", { ...xy, yAxis: 2 }, 3)).toEqual([0, 1]);
  });

  it("refuses an axis the data does not have", () => {
    expect(() => extractAxes("HZ", xy, 2)).toThrow(/2D data has no Z axis/);
    expect(() => extractAxes("HA", xy, 3)).toThrow(/3D data has no A axis/);
  });

  it("fixes the hidden axes at the plane shown", () => {
    expect(pointCoords({ ...xy, z: 4 }, { x: 10.4, y: 3.6 })).toEqual([10, 4, 4, 0]);
    expect(pointCoords({ ...xy, yAxis: 2, y: 5, z: 4 }, { x: 1, y: 2 })).toEqual([1, 5, 2, 0]);
  });
});

describe("Parameters", () => {
  it("puts CWD and Input above the showhdr block", () => {
    expect(parametersText("hsqc", "hsqc/test.ft2", "FILE: test.ft2\n")).toBe("CWD: hsqc\nInput: hsqc/test.ft2\n\nFILE: test.ft2\n");
  });
});
