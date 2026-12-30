// The background the spectra are drawn on, and the contour colours that go
// with it. The canvas is as light or dark as the interface until the user sets
// it apart (Draw ▸ Light canvas). Every set has shades for each; colours of the user's own stay as they are.

import { CANVAS_THEMES, fadedRamp, type HsvRamp, nmrDrawRamp, rampColor, type ThemeName } from "@spex/canvas";

/** The theme the Spectrum, Overlay and Strips plots are drawn with. */
export function canvasThemeOf(s: { theme: ThemeName; canvas: ThemeName | null }): ThemeName {
  return s.canvas ?? s.theme;
}

export interface ContourRamps {
  positiveRamp: HsvRamp;
  negativeRamp: HsvRamp;
}

const both = (positiveRamp: HsvRamp, negativeRamp: HsvRamp): ContourRamps => ({ positiveRamp, negativeRamp });

/** How strong the lowest level of a scheme is: weaker ones disappear, sooner so on a dark canvas. */
const FADE_START: Readonly<Record<ThemeName, number>> = { dark: 0.75, light: 0.6 };

export interface ContourPreset {
  id: string;
  label: string;
  /** What it is for. */
  hint: string;
  ramps: Readonly<Record<ThemeName, Readonly<ContourRamps>>>;
}

/** The colours of positive and negative contours. */
type SignColours = readonly [positive: string, negative: string];

/** One colour for each sign, with levels told apart by opacity. `colourBlind`: whether the signs can be told apart. */
function scheme<Id extends string>(id: Id, label: string, light: SignColours, dark: SignColours, use: string, colourBlind?: boolean) {
  const faded = ([positive, negative]: SignColours, theme: ThemeName) =>
    both(fadedRamp(positive, FADE_START[theme]), fadedRamp(negative, FADE_START[theme]));
  const sight = { true: " Safe for colour-blind readers.", false: " Hard to tell apart with red-green colour blindness." };
  const hint = colourBlind === undefined ? use : use + sight[`${colourBlind}`];
  return { id, label, hint, ramps: { dark: faded(dark, "dark"), light: faded(light, "light") } };
}

/**
 * The schemes of "Dual-Theme NMR Contour Color Specification"; the first is
 * the default. A light canvas has the specified colours. They are dim on a
 * dark one, which has lighter shades of the same hues, about as bright as
 * nmrDraw's colours. Lighter still, the two signs come too close together.
 */
export const CONTOUR_SCHEMES = [
  scheme("okabe-ito", "Okabe-Ito", ["#0072B2", "#D55E00"], ["#54AEF2", "#FF8743"], "The common choice for publications: blue and vermilion.", true),
  scheme("teal-rose", "Teal and rose", ["#0D9488", "#D81B60"], ["#46B8AB", "#FF7E9A"], "For crowded 2D spectra (HSQC, NOESY).", false),
  scheme("sky-coral", "Sky and coral", ["#1D8FE1", "#E64553"], ["#49ADFF", "#FF8184"], "Bright, for grey and slate interfaces."),
  scheme("indigo-amber", "Indigo and amber", ["#6366F1", "#D97706"], ["#94A0FF", "#F38F32"], "Easy on the eyes in long peak-picking sessions.", true),
  scheme("violet-tangerine", "Violet and tangerine", ["#8B5CF6", "#EA580C"], ["#AF98FF", "#FF8556"], "Stands apart from the usual blue and red.", true),
  scheme("slate-ruby", "Slate and ruby", ["#64748B", "#E11D48"], ["#97A9C1", "#FF6171"], "Grey positive peaks, so that negative ones stand out: phase errors, aliased peaks, CH2 groups."),
  scheme("modern-nmr", "Modern NMR", ["#2573E8", "#E03E3E"], ["#71A8FF", "#FF8279"], "The usual blue and red, legible on a dark canvas."),
  scheme("cyan-orchid", "Cyan and orchid", ["#0891B2", "#C026D3"], ["#43B4D6", "#EF76FF"], "For strips with signs that alternate, such as HNCACB.", false),
  scheme("jade-plum", "Jade and plum", ["#109868", "#C93B8B"], ["#46BB89", "#FF79BE"], "Strong diagonal peaks against weaker negative cross peaks.", false),
  scheme("sapphire-rust", "Sapphire and rust", ["#209FB5", "#EA6227"], ["#4DC0D7", "#FD733B"], "Restrained colours without glare.", true),
] as const satisfies readonly ContourPreset[];

const own = (theme: ThemeName) => both(CANVAS_THEMES[theme].positiveRamp, CANVAS_THEMES[theme].negativeRamp);

/** The sets whose levels differ in colour, with shades for each canvas. */
export const SHADED_PRESETS = [
  { id: "nmrdraw", label: "nmrDraw", hint: "nmrDraw's own: cyan to blue, and red to yellow.", ramps: { dark: own("dark"), light: own("light") } },
  {
    id: "cyan-magenta",
    label: "Cyan and magenta",
    hint: "The highest contrast at every level.",
    ramps: {
      dark: both(nmrDrawRamp([50, 100, 75], [50, 45, 100]), nmrDrawRamp([84, 100, 90], [84, 40, 100])),
      light: both(nmrDrawRamp([52, 100, 58], [53, 100, 35]), nmrDrawRamp([85, 100, 75], [86, 100, 45])),
    },
  },
  {
    id: "blue-red",
    label: "Blue and red",
    hint: "Blue and red from strong to pale, or to dark on a light canvas.",
    ramps: {
      dark: both(nmrDrawRamp([60, 70, 100], [57, 35, 100]), nmrDrawRamp([0, 75, 100], [4, 40, 100])),
      light: both(nmrDrawRamp([61, 100, 85], [65, 100, 45]), nmrDrawRamp([96, 90, 80], [97, 100, 45])),
    },
  },
] as const satisfies readonly ContourPreset[];

/** The sets of contour colours 2D Colors offers. */
export const CONTOUR_PRESETS = [...CONTOUR_SCHEMES, ...SHADED_PRESETS] as const;

export const DEFAULT_PRESET = CONTOUR_SCHEMES[0].id;

export type ContourPresetId = (typeof CONTOUR_PRESETS)[number]["id"];

/** A copy of a set's colours on `theme`. */
export function presetRamps(id: ContourPresetId, theme: ThemeName): ContourRamps {
  const { positiveRamp, negativeRamp } = CONTOUR_PRESETS.find((p) => p.id === id)!.ramps[theme];
  return both({ ...positiveRamp }, { ...negativeRamp });
}

function sameRamp(a: HsvRamp, b: HsvRamp): boolean {
  const values = (r: HsvRamp) => [
    r.hueStart,
    r.hueEnd,
    r.saturation,
    r.value,
    r.saturationEnd ?? r.saturation,
    r.valueEnd ?? r.value,
    r.opacityStart ?? 1,
  ];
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

/** Contour colours as they are saved: a set by its name, the user's own as they are. */
export type SavedContourColours = ContourPresetId | ContourRamps;

export function savedColours(ramps: ContourRamps, theme: ThemeName): SavedContourColours {
  return presetOf(ramps, theme) ?? both(ramps.positiveRamp, ramps.negativeRamp);
}

/** Reads saved contour colours for `theme`; null when they are malformed. */
export function readColours(saved: unknown, theme: ThemeName): ContourRamps | null {
  if (typeof saved === "string") {
    const set = CONTOUR_PRESETS.find((p) => p.id === saved);
    return set ? presetRamps(set.id, theme) : null;
  }
  const { positiveRamp, negativeRamp } = (saved ?? {}) as Partial<Record<keyof ContourRamps, unknown>>;
  const [positive, negative] = [readRamp(positiveRamp), readRamp(negativeRamp)];
  return positive && negative ? both(positive, negative) : null;
}

function readRamp(raw: unknown): HsvRamp | null {
  if (!raw || typeof raw !== "object") {
    return null;
  }
  const from = raw as Record<string, unknown>;
  const share = (key: keyof HsvRamp) => typeof from[key] === "number" && from[key] >= 0 && from[key] <= 1;
  const optional = (["saturationEnd", "valueEnd", "opacityStart"] as const).filter((key) => from[key] !== undefined);
  const keys = ["hueStart", "hueEnd", "saturation", "value", ...optional] as const;
  return keys.every(share) ? (Object.fromEntries(keys.map((key) => [key, from[key]])) as unknown as HsvRamp) : null;
}

/** The schemes for spectra compared with one in the user's colours, in turn. */
const COMPARED = ["jade-plum", "violet-tangerine", "slate-ruby", "cyan-orchid", "sapphire-rust"] as const satisfies readonly ContourPresetId[];

/** Colours for the `index`th spectrum compared with one drawn in `ramps`: never the same as those. */
export function comparedRamps(index: number, ramps: ContourRamps, theme: ThemeName): ContourRamps {
  const free = COMPARED.filter((id) => id !== presetOf(ramps, theme));
  return presetRamps(free[index % free.length]!, theme);
}

/** The colour of a spectrum's name: that of its highest positive level. */
export function nameColour({ positiveRamp }: ContourRamps): string {
  return `rgb(${rampColor(positiveRamp, 1).map((v) => Math.round(v * 255)).join(" ")})`;
}
