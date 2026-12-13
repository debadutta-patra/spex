import type { SpectrumMetadata } from "@spex/protocol";
import { describe, expect, it } from "vitest";

import { createSpexStore, initialSpexData, MAX_RECENT_FILES, planeSelected, recentFileAdded } from "./store";

const axis = (label: string, size: number) => ({ label, size, swHz: 1000, origHz: 0, obsMhz: 600 });
const meta = (id: string, sizes = [64, 32]): SpectrumMetadata =>
  ({ id, path: `${id}.ft2`, dims: sizes.length, axes: sizes.map((s, i) => axis(`A${i}`, s)) }) as SpectrumMetadata;

describe("spex store", () => {
  it("opens spectra, activates them and records recent files", () => {
    const store = createSpexStore();
    const { actions } = store.getState();
    actions.openSpectrum(meta("a"));
    actions.setContourLevels({ fhi: 1, mult: 1.4, plev: 5, nlev: 5 });
    actions.commitView({ x0: 0, x1: 10, y0: 0, y1: 5 });
    actions.openSpectrum(meta("b"));
    const s = store.getState();
    expect(s.spectrumOrder).toEqual(["a", "b"]);
    expect(s.activeId).toBe("b");
    expect(s.view).toBeNull();
    expect(s.contour.levels).toBeNull();
    expect(s.recentFiles).toEqual(["b.ft2", "a.ft2"]);
  });

  it("closing the active spectrum activates the last remaining one", () => {
    const store = createSpexStore();
    const { actions } = store.getState();
    actions.openSpectrum(meta("a"));
    actions.openSpectrum(meta("b"));
    actions.closeSpectrum("b");
    expect(store.getState().activeId).toBe("a");
    actions.closeSpectrum("a");
    expect(store.getState().activeId).toBeNull();
  });

  it("clamps plane selection and rejects equal display axes", () => {
    let s = initialSpexData();
    const opened = { ...s, spectra: { c: meta("c", [64, 32, 8]) }, activeId: "c" };
    expect(planeSelected(opened, { z: 20 }).plane).toEqual({ xAxis: 0, yAxis: 1, z: 7, a: 0 });
    expect(planeSelected(opened, { yAxis: 0 })).toEqual({});
    s = { ...opened, view: { x0: 0, x1: 1, y0: 0, y1: 1 } };
    expect(planeSelected(s, { yAxis: 2 })).toMatchObject({ view: null });
  });

  it("keeps recent files unique, newest first, bounded", () => {
    let s = initialSpexData();
    for (let i = 0; i < MAX_RECENT_FILES + 3; i++) {
      s = { ...s, ...recentFileAdded(s, `f${i}`) };
    }
    s = { ...s, ...recentFileAdded(s, "f5") };
    expect(s.recentFiles).toHaveLength(MAX_RECENT_FILES);
    expect(s.recentFiles[0]).toBe("f5");
    expect(new Set(s.recentFiles).size).toBe(MAX_RECENT_FILES);
  });
});
