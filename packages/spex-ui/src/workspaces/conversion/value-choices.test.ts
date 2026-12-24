import { describe, expect, it } from "vitest";

import { bruker3d } from "./fixtures.test-util";
import { valueChoices } from "./value-choices";

const choices = {
  swHz: [
    { value: 9661.8357, source: "1/(2*IN0)" },
    { value: 7500, source: "acqus(SW_h)" },
  ],
  obsMhz: [
    { value: 600.2371, source: "(SFO1) 1H", nucleus: "1H", carPpm: 4.73987 },
    { value: 60.8281, source: "(SFO3) 15N", nucleus: "15N", carPpm: 116.5412 },
    { value: 1.5, source: "(dfrq5) X", nucleus: "X", carPpm: null },
  ],
  carPpm: [
    { value: 4.73987, source: "(H2O)" },
    { value: 116.5412, source: "(SFO3) 15N from 1H 4.740ppm" },
  ],
};
const labels = (list: { label: string }[]) => list.map((c) => c.label.replaceAll("\u00a0", "_"));

describe("the menus of the axis values", () => {
  const spec = { ...bruker3d(), choices };
  const dim = spec.dims[1]!;

  it("have the values of the parameter files, lined up, with their sources", () => {
    const read = { ...dim, carPpm: 116.54119, swHz: 7500, obsMhz: 60.8281 };
    expect(labels(valueChoices(spec, "carPpm", read))).toEqual(["__4.740 (H2O)", "116.541 (SFO3) 15N from 1H 4.740ppm"]);
    expect(labels(valueChoices(spec, "swHz", read))).toEqual(["9661.836 1/(2*IN0)", "7500.000 acqus(SW_h)"]);
    expect(valueChoices(spec, "carPpm", read)[1]!.patch).toEqual({ carPpm: 116.5412 });
  });

  it("also have the value as read when no parameter gives it", () => {
    const [first, ...others] = valueChoices(spec, "carPpm", { ...dim, carPpm: 0 });
    expect(labels([first!])).toEqual(["__0.000 (as read)"]);
    expect(first!.patch).toEqual({ carPpm: 0 });
    expect(others).toHaveLength(2);
  });

  it("a frequency brings its nucleus and its center", () => {
    const patches = valueChoices(spec, "obsMhz", null).map((c) => c.patch);
    expect(patches[1]).toEqual({ obsMhz: 60.8281, label: "15N", carPpm: 116.5412 });
    expect(patches[2]).toEqual({ obsMhz: 1.5, label: "X" });
  });

  it("have general values when the files say nothing", () => {
    for (const none of [bruker3d(), { ...bruker3d(), choices: { swHz: [], obsMhz: [], carPpm: [] } }]) {
      expect(labels(valueChoices(none, "swHz", { ...dim, swHz: 2000 }))).toEqual(["2000 (as read)", "8000", "5000", "1250"]);
    }
  });
});
