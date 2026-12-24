import { CANVAS_THEMES, levelOpacity, rampColor, type ThemeName } from "@spex/canvas";
import { describe, expect, it } from "vitest";

import {
  canvasThemeOf,
  CONTOUR_PRESETS,
  CONTOUR_SCHEMES,
  type ContourPreset,
  presetOf,
  presetRamps,
  rampsOn,
  readColours,
  savedColours,
  SHADED_PRESETS,
} from "./canvas-theme";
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
    expect(ramps()).toBe("okabe-ito");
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

describe.each(SHADED_PRESETS.slice(1))("the contour colours $label", ({ ramps }) => {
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

/** Linear RGB of a colour as seen with a form of colour blindness (Machado et al. 2009, severity 1). */
const SIGHT = {
  deuteranopia: [[0.367322, 0.860646, -0.227968], [0.280085, 0.672501, 0.047413], [-0.01182, 0.04294, 0.968881]],
  protanopia: [[0.152286, 1.052583, -0.204868], [0.114503, 0.786281, 0.099216], [-0.003882, -0.048116, 1.051998]],
  tritanopia: [[1.255528, -0.076749, -0.178779], [-0.078411, 0.930809, 0.147602], [0.004733, 0.691367, 0.3039]],
};
const times = (m: readonly (readonly number[])[], v: readonly number[]) => m.map((row) => row.reduce((sum, x, i) => sum + x * v[i]!, 0));
/** Distance of two colours in OKLab, times 100, as seen with `sight`. */
const distance = (a: readonly number[], b: readonly number[], sight: readonly (readonly number[])[]) => {
  const oklab = (rgb: readonly number[]) => {
    const linear = rgb.map((v) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
    const seen = times(sight, linear).map((v) => Math.min(1, Math.max(0, v)));
    const lms = times([[0.4122214708, 0.5363325363, 0.0514459929], [0.2119034982, 0.6806995451, 0.1073969566], [0.0883024619, 0.2817188376, 0.6299787005]], seen);
    return times([[0.2104542553, 0.793617785, -0.0040720468], [1.9779984951, -2.428592205, 0.4505937099], [0.0259040371, 0.7827717662, -0.808675766]], lms.map(Math.cbrt));
  };
  const [x, y] = [oklab(a), oklab(b)];
  return 100 * Math.hypot(...x.map((v, i) => v - y[i]!));
};

const SPECIFIED = {
  "okabe-ito": ["#0072B2", "#D55E00"],
  "teal-rose": ["#0D9488", "#D81B60"],
  "sky-coral": ["#1D8FE1", "#E64553"],
  "indigo-amber": ["#6366F1", "#D97706"],
  "violet-tangerine": ["#8B5CF6", "#EA580C"],
  "slate-ruby": ["#64748B", "#E11D48"],
  "modern-nmr": ["#2573E8", "#E03E3E"],
  "cyan-orchid": ["#0891B2", "#C026D3"],
  "jade-plum": ["#109868", "#C93B8B"],
  "sapphire-rust": ["#209FB5", "#EA6227"],
} as const;

describe.each<ContourPreset>(CONTOUR_SCHEMES)("the scheme $label", ({ id, hint, ramps }) => {
  const hex = (rgb: readonly number[]) => `#${rgb.map((v) => Math.round(v * 255).toString(16).padStart(2, "0")).join("")}`.toUpperCase();
  const signs = (theme: ThemeName) => [ramps[theme].positiveRamp, ramps[theme].negativeRamp] as const;

  it("has the specified colours at every level on a light canvas", () => {
    for (const t of [0, 0.3, 1]) {
      expect(signs("light").map((r) => hex(rampColor(r, t)))).toEqual(SPECIFIED[id as keyof typeof SPECIFIED]);
    }
  });

  it("has lighter shades of the same hues on a dark canvas", () => {
    signs("dark").forEach((ramp, i) => {
      const [dark, light] = [rampColor(ramp, 0), rampColor(signs("light")[i]!, 0)];
      expect(luminance(dark)).toBeGreaterThan(1.1 * luminance(light));
      const turn = Math.abs(ramp.hueStart - signs("light")[i]!.hueStart);
      expect(Math.min(turn, 1 - turn)).toBeLessThan(0.05);
      expect(ramp.hueEnd).toBe(ramp.hueStart);
    });
  });

  it("can be seen on both canvases, at its lowest level too", () => {
    for (const theme of ["dark", "light"] as const) {
      const back = CANVAS_THEMES[theme].background;
      for (const ramp of signs(theme)) {
        const seen = (k: number) => rampColor(ramp, 0).map((v, i) => v * levelOpacity(ramp, k, 10) + back[i]! * (1 - levelOpacity(ramp, k, 10)));
        expect(contrast(seen(9), back)).toBeGreaterThan(3);
        expect(contrast(seen(0), back)).toBeGreaterThan(theme === "dark" ? 4 : 1.9);
      }
    }
  });

  it("says truly whether colour-blind readers can tell the signs apart", () => {
    for (const theme of ["dark", "light"] as const) {
      const [positive, negative] = signs(theme);
      const least = Math.min(...Object.values(SIGHT).map((m) => distance(rampColor(positive, 0), rampColor(negative, 0), m)));
      if (hint.includes("Safe")) {
        expect(least).toBeGreaterThan(18);
      } else if (hint.includes("Hard")) {
        expect(least).toBeLessThan(10);
      } else {
        expect(least).toBeGreaterThan(10);
      }
    }
  });
});

describe("saved contour colours", () => {
  it("are a set's name, or the user's own colours", () => {
    for (const { id } of CONTOUR_PRESETS) {
      expect(savedColours(presetRamps(id, "light"), "light")).toBe(id);
      expect(readColours(id, "dark")).toEqual(presetRamps(id, "dark"));
    }
    const mine = { ...presetRamps("teal-rose", "dark"), negativeRamp: { hueStart: 0.1, hueEnd: 0.2, saturation: 0.5, value: 0.5 } };
    expect(readColours(JSON.parse(JSON.stringify(savedColours(mine, "dark"))), "light")).toEqual(mine);
  });

  it.each([null, "pink", 3, {}, { positiveRamp: { hueStart: 0 } }, { positiveRamp: { hueStart: 0, hueEnd: 2, saturation: 1, value: 1 }, negativeRamp: null }])(
    "are not read from %j",
    (saved) => expect(readColours(saved, "dark")).toBeNull(),
  );
});
