import { CANVAS_THEMES, rampColor, type ThemeName } from "@spex/canvas";
import { describe, expect, it } from "vitest";

import { canvasThemeOf, CONTOUR_PRESETS, presetOf, presetRamps, rampsOn } from "./canvas-theme";
import { createSpexStore } from "./store";

const luminance = (rgb: readonly number[]) => {
  const [r, g, b] = rgb.map((v) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4)) as [number, number, number];
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};
const contrast = (a: readonly number[], b: readonly number[]) => {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x) as [number, number];
  return (hi + 0.05) / (lo + 0.05);
};

describe("the canvas background", () => {
  it("follows the interface until it is set apart, and again once it is back", () => {
    const store = createSpexStore();
    const { actions } = store.getState();
    const shown = () => [store.getState().theme, canvasThemeOf(store.getState())];
    actions.setTheme("light");
    expect(shown()).toEqual(["light", "light"]);
    actions.setTheme("dark");
    actions.toggleCanvas();
    expect(shown()).toEqual(["dark", "light"]);
    // Set apart, it stays while the theme goes there and back.
    actions.setTheme("light");
    actions.setTheme("dark");
    expect(shown()).toEqual(["dark", "light"]);
    actions.toggleCanvas();
    expect(store.getState().canvas).toBeNull();
    actions.setTheme("light");
    expect(shown()).toEqual(["light", "light"]);
  });

  it("takes the contour colours to their shades for it, not to the theme's", () => {
    const store = createSpexStore();
    const { actions } = store.getState();
    const ramps = () => presetOf(store.getState().contour, canvasThemeOf(store.getState()));
    expect(ramps()).toBe("nmrdraw");
    for (const { id } of CONTOUR_PRESETS) {
      actions.setContourRamps(presetRamps(id, "dark"));
      actions.toggleCanvas();
      expect(store.getState().contour).toMatchObject(presetRamps(id, "light"));
      expect(ramps()).toBe(id);
      // The canvas stays light: nothing to change.
      actions.setTheme("light");
      expect(store.getState().contour).toMatchObject(presetRamps(id, "light"));
      actions.setTheme("dark");
      actions.toggleCanvas();
      expect(store.getState().contour).toMatchObject(presetRamps(id, "dark"));
    }
  });

  it("leaves the user's own colours, sign by sign", () => {
    const mine = { hueStart: 0.1, hueEnd: 0.2, saturation: 0.5, value: 0.5 };
    const ramps = { ...presetRamps("blue-red", "dark"), negativeRamp: mine };
    expect(presetOf(ramps, "dark")).toBeNull();
    expect(rampsOn(ramps, "dark", "light")).toEqual({ ...presetRamps("blue-red", "light"), negativeRamp: mine });
  });
});

describe.each(CONTOUR_PRESETS.slice(1))("the contour colours $label", ({ ramps }) => {
  it.each<ThemeName>(["dark", "light"])("stand out from a %s canvas at every level", (theme) => {
    for (const ramp of [ramps[theme].positiveRamp, ramps[theme].negativeRamp]) {
      for (let t = 0; t <= 1; t += 0.1) {
        expect(contrast(rampColor(ramp, t), CANVAS_THEMES[theme].background)).toBeGreaterThan(4.5);
      }
      // 2D Colors has whole numbers for its sliders: it must not change a set by showing it.
      const values = [ramp.hueStart, ramp.hueEnd, ramp.saturation, ramp.value, ramp.saturationEnd!, ramp.valueEnd!];
      expect(values.map((v) => Math.round(v * 100) / 100)).toEqual(values);
    }
  });
});
