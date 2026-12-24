import { describe, expect, it, vi } from "vitest";

import { BOTH_SIGNS, ContourSlot, drawnLevels, formatLevel } from "./contour";
import { createSpexStore } from "./store";

const LEVELS = { fhi: 5, mult: 1.3, plev: 10, nlev: 7 };

describe("contours", () => {
  it("draws no level of a sign that is off, and keeps Plus and Minus", () => {
    expect(drawnLevels(LEVELS, BOTH_SIGNS)).toEqual(LEVELS);
    expect(drawnLevels(LEVELS, { positive: true, negative: false })).toEqual({ ...LEVELS, nlev: 0 });
    expect(drawnLevels(LEVELS, { positive: false, negative: true })).toEqual({ ...LEVELS, plev: 0 });

    const store = createSpexStore();
    const { actions } = store.getState();
    actions.setContourLevels(LEVELS);
    actions.setContourSigns({ positive: true, negative: false });
    actions.setContourLevels({ ...LEVELS, fhi: 6 });
    expect(store.getState().contour).toMatchObject({ levels: { ...LEVELS, fhi: 6 }, signs: { positive: true, negative: false } });
  });

  it("writes heights in a short form", () => {
    expect([1392100, 12.3456789, 0, 0.0001, Number.NaN].map(formatLevel)).toEqual(["1.3921e+6", "12.3457", "0", "1.0000e-4", ""]);
  });

  it("a slot tells its toolbar of a change and passes the toolbar's on", () => {
    const slot = new ContourSlot();
    // Before the workspace has shown anything, there is nothing to change.
    slot.setLevels(LEVELS);
    const [listener, setLevels] = [vi.fn(), vi.fn()];
    const stop = slot.subscribe(listener);
    slot.show({ levels: LEVELS, signs: BOTH_SIGNS }, { preview: vi.fn(), setLevels, setSigns: vi.fn() });
    expect(listener).toHaveBeenCalledTimes(1);
    slot.setLevels({ ...LEVELS, fhi: 9 });
    expect(setLevels).toHaveBeenCalledWith({ ...LEVELS, fhi: 9 });
    stop();
    slot.show({ levels: null, signs: BOTH_SIGNS }, { preview: vi.fn(), setLevels, setSigns: vi.fn() });
    expect(listener).toHaveBeenCalledTimes(1);
  });
});
