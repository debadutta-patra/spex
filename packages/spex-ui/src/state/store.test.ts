import type { SpectrumMetadata } from "@spex/protocol";
import { describe, expect, it } from "vitest";

import { presetOf, presetRamps } from "./canvas-theme";
import { createSpexStore, DEFAULT_PLANE, initialPlane, initialSpexData, MAX_RECENT_FILES, planeSelected, recentFileAdded } from "./store";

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

  it("starts another file unphased and keeps the phase when the same file is read again, as nmrDraw does", () => {
    const store = createSpexStore();
    const { actions } = store.getState();
    const phase = () => store.getState().nmrdraw.phase;
    const unphased = { p0: 0, p1: 0, pivotPpm: null, axis: 0 };
    actions.openSpectrum(meta("a"));
    const set = { p0: 60, p1: 30, pivotPpm: 8.9, axis: 1, zfht: true } as const;
    actions.setPhase(set);
    // A script wrote the file again: same file, new metadata, or a new id after a server restart.
    actions.openSpectrum(meta("a", [128, 32]));
    actions.openSpectrum({ ...meta("a2"), path: "a.ft2" });
    expect(phase()).toEqual(set);
    // Another file: opened, chosen, or shown because the active one was closed. -zfht is a preference.
    actions.openSpectrum(meta("b"));
    expect(phase()).toEqual({ ...unphased, zfht: true });
    actions.setPhase({ p0: 10 });
    actions.setActiveSpectrum("a");
    expect(phase()).toMatchObject(unphased);
    actions.setPhase({ p0: 10 });
    actions.closeSpectrum("a");
    expect(phase()).toMatchObject(unphased);
    // Closing a spectrum that is not shown changes nothing.
    actions.setActiveSpectrum("b");
    actions.setPhase({ p0: 10 });
    actions.closeSpectrum("a2");
    expect(phase().p0).toBe(10);
  });

  it("clamps plane selection and rejects equal display axes", () => {
    let s = initialSpexData();
    const opened = { ...s, spectra: { c: meta("c", [64, 32, 8]) }, activeId: "c" };
    expect(planeSelected(opened, { z: 20 }).plane).toEqual({ ...DEFAULT_PLANE, z: 7 });
    expect(planeSelected(opened, { xAxis: 1, yAxis: 2, x: 99, y: -3 }).plane).toEqual({ xAxis: 1, yAxis: 2, x: 63, y: 0, z: 0, a: 0 });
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

describe("P1-26 store defaults", () => {
  it("opens a 3D/4D series at its middle plane, as nmrDraw does (Z 4 of 8)", () => {
    const axes = (...sizes: number[]) => ({ axes: sizes.map((size) => ({ size })) }) as never;
    expect(initialPlane(axes(64, 32, 8))).toMatchObject({ x: 31, y: 15, z: 3, a: 0 });
    expect(initialPlane(axes(64, 32, 5, 4))).toMatchObject({ z: 2, a: 1 });
    expect(initialPlane(axes(64, 32))).toMatchObject({ z: 0, a: 0 });
  });

  it("opens a 3D FID and a pseudo-3D series at the first plane, as nmrDraw does", () => {
    const axes = (...domains: ("time" | "freq")[]) => ({ axes: domains.map((domain) => ({ size: 11, domain })) }) as never;
    expect(initialPlane(axes("time", "time", "time"))).toMatchObject({ z: 0, a: 0 });
    // Processed planes of a series: the delays are still in the time domain.
    expect(initialPlane(axes("freq", "freq", "time"))).toMatchObject({ z: 0 });
    expect(initialPlane(axes("freq", "freq", "freq", "time"))).toMatchObject({ z: 5, a: 0 });
  });

  it("starts with the Okabe-Ito contour colours and nmrDraw's display settings", () => {
    const s = initialSpexData();
    expect(presetOf(s.contour, "dark")).toBe("okabe-ito");
    expect(presetRamps("nmrdraw", "dark").positiveRamp).toMatchObject({ hueStart: 0.5, hueEnd: 0.69, saturation: 1, value: 0.8, valueEnd: 1 });
    expect(presetRamps("nmrdraw", "dark").negativeRamp).toMatchObject({ hueStart: 0, hueEnd: 0.2, value: 0.8, valueEnd: 1 });
    expect(s.display.settings2D).toMatchObject({ autoRead: true, gridLines: false, freezeZoom: "sometimes" });
    expect(s.display.settings1D).toMatchObject({ vertical1D: true, cursorBars: true, zeroLine: true, phasePivotBar: false });
    expect(s.display.settings1D.colors).toMatchObject({ cursorBar: "magenta", active1D: "yellow", zeroLine: "orange" });
  });

  it("updates 1D settings without dropping colours", () => {
    const store = createSpexStore();
    store.getState().actions.setSettings1D({ colors: { active1D: "cyan" }, zeroLine: false });
    expect(store.getState().display.settings1D.colors).toMatchObject({ active1D: "cyan", cursorBar: "magenta" });
    expect(store.getState().display.settings1D.zeroLine).toBe(false);
  });
});
