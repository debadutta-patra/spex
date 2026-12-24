// The background the spectra are drawn on, and the contour colours that go
// with it. The canvas is as light or dark as the interface until the user sets
// it apart (Draw ▸ Light canvas). Every set of contour colours has shades for
// both backgrounds; colours of the user's own stay as they are on either.

import { CANVAS_THEMES, type HsvRamp, nmrDrawRamp, type ThemeName } from "@spex/canvas";

/** The theme the Spectrum, Overlay and Strips plots are drawn with. */
export function canvasThemeOf(s: { theme: ThemeName; canvas: ThemeName | null }): ThemeName {
  return s.canvas ?? s.theme;
}

export interface ContourRamps {
  positiveRamp: HsvRamp;
  negativeRamp: HsvRamp;
}

const both = (positiveRamp: HsvRamp, negativeRamp: HsvRamp): ContourRamps => ({ positiveRamp, negativeRamp });

/** The sets of contour colours 2D Colors offers; the first is the default. */
export const CONTOUR_PRESETS = [
  { id: "nmrdraw", label: "nmrDraw", ramps: CANVAS_THEMES },
  {
    id: "cyan-magenta",
    label: "Cyan and magenta",
    ramps: {
      dark: both(nmrDrawRamp([50, 100, 75], [50, 45, 100]), nmrDrawRamp([84, 100, 90], [84, 40, 100])),
      light: both(nmrDrawRamp([52, 100, 58], [53, 100, 35]), nmrDrawRamp([85, 100, 75], [86, 100, 45])),
    },
  },
  {
    id: "blue-red",
    label: "Blue and red",
    ramps: {
      dark: both(nmrDrawRamp([60, 70, 100], [57, 35, 100]), nmrDrawRamp([0, 75, 100], [4, 40, 100])),
      light: both(nmrDrawRamp([61, 100, 85], [65, 100, 45]), nmrDrawRamp([96, 90, 80], [97, 100, 45])),
    },
  },
] as const satisfies readonly { id: string; label: string; ramps: Readonly<Record<ThemeName, Readonly<ContourRamps>>> }[];

export type ContourPresetId = (typeof CONTOUR_PRESETS)[number]["id"];

/** A copy of a set's colours on `theme`. */
export function presetRamps(id: ContourPresetId, theme: ThemeName): ContourRamps {
  const { positiveRamp, negativeRamp } = CONTOUR_PRESETS.find((p) => p.id === id)!.ramps[theme];
  return both({ ...positiveRamp }, { ...negativeRamp });
}

function sameRamp(a: HsvRamp, b: HsvRamp): boolean {
  const values = (r: HsvRamp) => [r.hueStart, r.hueEnd, r.saturation, r.value, r.saturationEnd ?? r.saturation, r.valueEnd ?? r.value];
  const other = values(b);
  return values(a).every((v, i) => v === other[i]);
}

/** The set `ramps` are on `theme`; null when at least one sign has colours of the user's own. */
export function presetOf(ramps: ContourRamps, theme: ThemeName): ContourPresetId | null {
  const found = CONTOUR_PRESETS.find(
    (p) => sameRamp(ramps.positiveRamp, p.ramps[theme].positiveRamp) && sameRamp(ramps.negativeRamp, p.ramps[theme].negativeRamp),
  );
  return found?.id ?? null;
}

/** `ramps` for another background: each sign's colours of a set in that set's shades for `to`, the user's own unchanged. */
export function rampsOn(ramps: ContourRamps, from: ThemeName, to: ThemeName): ContourRamps {
  const shade = (key: keyof ContourRamps) => {
    const set = CONTOUR_PRESETS.find((p) => sameRamp(ramps[key], p.ramps[from][key]));
    return set ? { ...set.ramps[to][key] } : ramps[key];
  };
  return both(shade("positiveRamp"), shade("negativeRamp"));
}
