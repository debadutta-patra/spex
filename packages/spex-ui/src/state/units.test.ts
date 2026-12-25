import type { AxisMetadata, SpectrumMetadata } from "@spex/protocol";
import { describe, expect, it } from "vitest";

import { createSpexStore } from "./store";
import { availableUnits, defaultAxisUnit, isTimeDomainPlane, nextAxisUnit, planeUnits, resolveAxisUnit } from "./units";

const axis = (label: string, domain: "time" | "freq", cal = true): AxisMetadata => ({
  label,
  size: 64,
  // An uncalibrated axis (no sweep width): only points.
  swHz: cal ? 2000 : NaN,
  origHz: cal ? 100 : NaN,
  obsMhz: cal ? 600 : NaN,
  complex: domain === "time",
  domain,
});

const spectrum = (id: string, axes: AxisMetadata[]): SpectrumMetadata => ({
  id,
  path: `${id}.dat`,
  dims: axes.length,
  axes,
  fileTemplate: null,
  dataRange: null,
  noiseMad: null,
});

const fid = spectrum("fid", [axis("HN", "time"), axis("15N", "time")]);
const ft2 = spectrum("ft2", [axis("HN", "freq"), axis("15N", "freq")]);

describe("axis units", () => {
  it("default to points in the time domain and ppm in the frequency domain", () => {
    expect(defaultAxisUnit(axis("H", "time"))).toBe("pts");
    expect(defaultAxisUnit(axis("H", "freq"))).toBe("ppm");
    expect(defaultAxisUnit(axis("H", "freq", false))).toBe("pts");
    expect(defaultAxisUnit({ ...axis("H", "freq"), obsMhz: 0 })).toBe("hz");
    expect(defaultAxisUnit(undefined)).toBe("pts");
  });

  it("take an override only where the axis is calibrated for it", () => {
    expect(resolveAxisUnit(axis("H", "time"), "ppm")).toBe("ppm");
    expect(resolveAxisUnit(axis("H", "freq", false), "ppm")).toBe("pts");
    expect(availableUnits(axis("H", "freq", false))).toEqual(["pts"]);
    expect(planeUnits(fid, { xAxis: 0, yAxis: 1, x: 0, y: 0, z: 0, a: 0 }, [null, "hz"])).toEqual(["pts", "hz"]);
  });

  it("cycle pts → Hz → ppm → pts, skipping what an axis cannot show", () => {
    expect(nextAxisUnit(axis("H", "freq"), "pts")).toBe("hz");
    expect(nextAxisUnit(axis("H", "freq"), "hz")).toBe("ppm");
    expect(nextAxisUnit(axis("H", "freq"), "ppm")).toBe("pts");
    expect(nextAxisUnit(axis("H", "freq", false), "pts")).toBe("pts");
  });

  it("recognise a time-domain plane", () => {
    expect(isTimeDomainPlane(fid, { xAxis: 0, yAxis: 1 })).toBe(true);
    expect(isTimeDomainPlane(ft2, { xAxis: 0, yAxis: 1 })).toBe(false);
    expect(isTimeDomainPlane(spectrum("half", [axis("HN", "freq"), axis("15N", "time")]), { xAxis: 0, yAxis: 1 })).toBe(true);
  });
});

describe("store: units and time-domain defaults", () => {
  it("opens a FID as a Dot Plot, with a grey absolute-value PixMap one key away", () => {
    const store = createSpexStore();
    const { actions } = store.getState();
    actions.openSpectrum(ft2);
    actions.setDrawMode("pixmap");
    actions.openSpectrum(fid);
    expect(store.getState().drawMode).toBe("dot");
    expect(store.getState().pixmap).toMatchObject({ abs: true, lut: "grayscale", log: true });
    actions.setDrawMode("pixmap");
    actions.openSpectrum(ft2);
    expect(store.getState().drawMode).toBe("contour");
    expect(store.getState().pixmap).toMatchObject({ abs: false, lut: "hsv" });
  });

  it("opens half-processed data as a PixMap in the contours' colours", () => {
    const store = createSpexStore();
    const { actions } = store.getState();
    const half = spectrum("half", [axis("HN", "freq"), axis("15N", "time")]);
    for (const before of [ft2, fid]) {
      actions.openSpectrum(before);
      actions.openSpectrum(half);
      expect(store.getState().drawMode).toBe("pixmap");
      expect(store.getState().pixmap).toMatchObject({ abs: false, lut: "hsv" });
    }
    actions.openSpectrum(ft2);
    expect(store.getState().drawMode).toBe("contour");
  });

  it("keeps the user's draw mode between two spectra, and between two FIDs", () => {
    for (const first of [ft2, fid]) {
      const store = createSpexStore();
      const { actions } = store.getState();
      actions.openSpectrum(first);
      actions.setDrawMode("both");
      actions.openSpectrum(spectrum("other", first.axes));
      expect(store.getState().drawMode).toBe("both");
    }
  });

  it("cycles and resets units per axis", () => {
    const store = createSpexStore();
    const { actions } = store.getState();
    actions.openSpectrum(ft2);
    const units = () => planeUnits(ft2, store.getState().plane, store.getState().axisUnits);
    expect(units()).toEqual(["ppm", "ppm"]);
    actions.cycleAxisUnits();
    expect(units()).toEqual(["pts", "pts"]);
    actions.cycleAxisUnits();
    expect(units()).toEqual(["hz", "hz"]);
    actions.setAxisUnit(1, "ppm");
    expect(units()).toEqual(["hz", "ppm"]);
    actions.setAxisUnit(1, null);
    expect(units()).toEqual(["hz", "ppm"]);
    // Another spectrum starts from its defaults.
    actions.openSpectrum(fid);
    expect(store.getState().axisUnits).toEqual([]);
    expect(planeUnits(fid, store.getState().plane, store.getState().axisUnits)).toEqual(["pts", "pts"]);
  });

  it("ignores an axis that does not exist", () => {
    const store = createSpexStore();
    store.getState().actions.setAxisUnit(7, "hz");
    expect(store.getState().axisUnits).toEqual([]);
  });
});
