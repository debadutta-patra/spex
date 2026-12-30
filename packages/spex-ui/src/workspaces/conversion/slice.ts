// The `conversion` slice of the cold-state store: which spectrometer
// directory is open, the spec as read and as edited, the entries that are
// not values yet, and the script name. The run and its log are kept by
// ConversionRun; transient things (preview text) stay in the workspace
// component.
//
// Reducers are pure (ConversionState, ...args) -> Partial<ConversionState>;
// `bindConversionActions` turns them into store actions without this file
// knowing the store's full shape.

import type { ConversionSpec, InspectOptions } from "@spex/protocol";

import type { Drafts } from "./check";
import {
  forgetChoice,
  type InterleaveChoice,
  proposedInterleave,
  rememberChoice,
  rememberedChoice,
  withChoice,
  withInterleave,
} from "./interleave";
import { emptyDim, withDimCount } from "./spec-edit";

export type Calibration = NonNullable<InspectOptions["calibration"]>;

export interface ConversionState {
  /** Spectrometer directory (or JEOL `.jdf` file) as the backend sees it. */
  dir: string;
  /** The spec `inspectConversionDir` returned; null before the parameters are read. */
  inspected: ConversionSpec | null;
  /** The edited spec the preview and the script use. */
  spec: ConversionSpec | null;
  /** Entries whose text is not a value: `spec` keeps the last good one, and nothing runs. */
  drafts: Drafts;
  /** Which axis of `inspected` each axis of `spec` is; -1 for one that was added. */
  order: readonly number[];
  /** Where the carriers of Bruker data come from. */
  calibration: Calibration;
  /** Show the converted data in the Spectrum view, ready to be processed, when the script has run. */
  openAfter: boolean;
  /** Script written next to the data, relative to `dir`. */
  scriptName: string;
  /** Most recent first, at most {@link MAX_RECENT_CONVERSION_DIRS}. */
  recentDirs: string[];
  /** Whether somebody has settled what the pulse program leaves open: if the data are interleaved. */
  interleaveAnswered: boolean;
  /** How to split data with the same loops, kept between sessions; the latest first. */
  interleaveChoices: readonly InterleaveChoice[];
}

export const DEFAULT_SCRIPT_NAME = "fid.com";
export const MAX_RECENT_CONVERSION_DIRS = 10;

export function initialConversionState(overrides: Partial<ConversionState> = {}): ConversionState {
  return {
    dir: "",
    inspected: null,
    spec: null,
    drafts: {},
    order: [],
    calibration: "h2o",
    openAfter: false,
    scriptName: DEFAULT_SCRIPT_NAME,
    recentDirs: [],
    interleaveAnswered: false,
    interleaveChoices: [],
    ...overrides,
  };
}

const asRead = (spec: ConversionSpec | null): Partial<ConversionState> => ({
  spec,
  drafts: {},
  order: spec ? spec.dims.map((_, i) => i) : [],
});

export function conversionDirSet(_s: ConversionState, dir: string): Partial<ConversionState> {
  return { dir };
}

/** `read` as the form starts with it: with the choice remembered for data like these, if there is one. */
export function startingSpec(read: ConversionSpec, choices: readonly InterleaveChoice[]): ConversionSpec {
  const choice = rememberedChoice(read, choices);
  return choice ? withChoice(read, choice) : read;
}

const started = (read: ConversionSpec, choices: readonly InterleaveChoice[]): Partial<ConversionState> => ({
  ...asRead(startingSpec(read, choices)),
  interleaveAnswered: rememberedChoice(read, choices) !== undefined,
});

/** The parameters were read: both the original and the editable spec are replaced. */
export function conversionInspected(s: ConversionState, dir: string, read: ConversionSpec): Partial<ConversionState> {
  const trimmed = dir.trim();
  return {
    dir: trimmed,
    inspected: read,
    ...started(read, s.interleaveChoices),
    recentDirs: [trimmed, ...s.recentDirs.filter((d) => d !== trimmed)].slice(0, MAX_RECENT_CONVERSION_DIRS),
  };
}

function without(drafts: Drafts, path: string): Drafts {
  return Object.fromEntries(Object.entries(drafts).filter(([p]) => p !== path));
}

/** `drafts` without those of entries that the interleaved section does not show, or shows in their place. */
function shownDrafts(drafts: Drafts, { interleave: i }: ConversionSpec): Drafts {
  const hidden = (path: string) =>
    i
      ? /^dims\.1\.[nt]$/.test(path) ||
        (path === "interleave.coefficients" && i.output !== "custom") ||
        (path === "interleave.tau" && i.output !== "separate")
      : path.startsWith("interleave.");
  return Object.keys(drafts).some(hidden) ? Object.fromEntries(Object.entries(drafts).filter(([p]) => !hidden(p))) : drafts;
}

/** `drafts` with axis `from[i]` renamed to `i`; those of axes that are gone go too. */
function movedDrafts(drafts: Drafts, from: readonly number[]): Drafts {
  const out: Record<string, string> = {};
  for (const [path, text] of Object.entries(drafts)) {
    const m = /^dims\.(\d)\.(.+)$/.exec(path);
    const to = m ? from.indexOf(Number(m[1])) : 0;
    if (to >= 0) {
      out[m ? `dims.${to}.${m[2]}` : path] = text;
    }
  }
  return out;
}

/** Applies `edit` to the editable spec; a no-op before the parameters are read. Axes that change places take their drafts along. */
export function conversionSpecEdited(
  s: ConversionState,
  edit: (spec: ConversionSpec) => ConversionSpec,
): Partial<ConversionState> {
  if (!s.spec) {
    return {};
  }
  const old = s.spec.dims;
  const spec = edit(s.spec);
  // Where each axis was: by identity, and a changed one takes the place that is left.
  const found = spec.dims.map((d) => old.indexOf(d));
  const left = old.map((_, i) => i).filter((i) => !found.includes(i));
  const from = found.map((k) => (k >= 0 ? k : (left.shift() ?? -1)));
  const moved = from.length === old.length && from.some((k, i) => k !== i);
  const drafts = moved ? movedDrafts(s.drafts, from) : s.drafts;
  return {
    spec,
    // Without a series there is no list to be wrong.
    drafts: shownDrafts(spec.tauList ? drafts : without(drafts, "tauList"), spec),
    // A choice that is remembered follows what is changed.
    ...(spec.interleave !== s.spec.interleave && rememberedChoice(spec, s.interleaveChoices)
      ? { interleaveChoices: rememberChoice(spec, s.interleaveChoices) }
      : {}),
    ...(moved ? { order: from.map((k) => s.order[k]!) } : {}),
  };
}

/** Notes that the entry at `path` holds `text`, which is not a value; null: it holds one again. */
export function conversionDraftSet(s: ConversionState, path: string, text: string | null): Partial<ConversionState> {
  if (text === null) {
    if (!(path in s.drafts)) {
      return {};
    }
    return { drafts: without(s.drafts, path) };
  }
  return { drafts: { ...s.drafts, [path]: text } };
}

/** `bruker`'s Dimension Count: axes that were taken away come back as they were read. */
export function conversionDimCountSet(s: ConversionState, count: number): Partial<ConversionState> {
  if (!s.spec || count < 1 || count > 4) {
    return {};
  }
  const kept = s.order.slice(0, count);
  const back = (s.inspected?.dims ?? []).map((_, i) => i).filter((i) => !kept.includes(i));
  const order = Array.from({ length: count }, (_, i) => kept[i] ?? back[i - kept.length] ?? -1);
  const added = order.slice(kept.length).flatMap((k) => (k >= 0 ? [s.inspected!.dims[k]!] : []));
  const spec = withDimCount(s.spec, count, added);
  return {
    spec,
    order,
    drafts: shownDrafts(movedDrafts(s.drafts, kept.map((_, i) => i)), spec),
  };
}

/** Whether the page has to ask: the pulse program may record several experiments, and nobody has said yet. */
export function interleaveIsOpen(s: Pick<ConversionState, "spec" | "interleaveAnswered">): boolean {
  return s.spec?.dims.length === 2 && s.spec.interleaveFound?.certain === false && !s.interleaveAnswered;
}

/** Splits the data into experiments, or takes them for one 2D. */
export function conversionInterleaved(s: ConversionState, on: boolean): Partial<ConversionState> {
  const next = conversionSpecEdited(s, (spec) =>
    on === Boolean(spec.interleave) ? spec : withInterleave(spec, on ? proposedInterleave(spec) : null),
  );
  return { ...next, interleaveAnswered: true };
}

/** Keeps the present setting for data with the same loops, or forgets it. */
export function conversionInterleaveRemembered(s: ConversionState, on: boolean): Partial<ConversionState> {
  if (!s.spec) {
    return {};
  }
  return { interleaveChoices: (on ? rememberChoice : forgetChoice)(s.spec, s.interleaveChoices) };
}

/**
 * The same data was read with another calibration or temperature: the
 * carriers are the new ones on every axis and in the menus, all other
 * entries stay.
 */
export function conversionCalibrated(
  s: ConversionState,
  calibration: Calibration,
  read: ConversionSpec,
): Partial<ConversionState> {
  if (!s.spec || !s.inspected) {
    return {};
  }
  const temperature = read.temperature ?? null;
  const drafts = Object.fromEntries(
    Object.entries(s.drafts).filter(([path]) => (path !== "temperature" || temperature !== null) && !/^dims\.\d\.carPpm$/.test(path)),
  );
  return {
    calibration,
    drafts,
    inspected: {
      ...s.inspected,
      temperature,
      notes: read.notes,
      ...(read.choices && { choices: read.choices }),
      dims: s.inspected.dims.map((d, i) => ({ ...d, carPpm: read.dims[i]?.carPpm ?? d.carPpm })),
    },
    spec: {
      ...s.spec,
      temperature,
      notes: read.notes,
      ...(read.choices && { choices: read.choices }),
      dims: s.spec.dims.map((d, i) => ({ ...d, carPpm: read.dims[s.order[i] ?? -1]?.carPpm ?? d.carPpm })),
    },
  };
}

/** Back to the values as read. */
export function conversionSpecReset(s: ConversionState): Partial<ConversionState> {
  const { inspected } = s;
  return inspected ? started(inspected, s.interleaveChoices) : asRead(null);
}

/** `inspected` with its axes in the order the form has them now: what an entry is compared with. */
export function inspectedInOrder(s: Pick<ConversionState, "inspected" | "order">): ConversionSpec | null {
  const { inspected, order } = s;
  return inspected && { ...inspected, dims: order.map((k, i) => inspected.dims[k] ?? emptyDim(i)) };
}

export function conversionScriptNameSet(_s: ConversionState, scriptName: string): Partial<ConversionState> {
  return { scriptName };
}

export interface ConversionActions {
  setDir(dir: string): void;
  inspected(dir: string, spec: ConversionSpec): void;
  editSpec(edit: (spec: ConversionSpec) => ConversionSpec): void;
  setDraft(path: string, text: string | null): void;
  setDimCount(count: number): void;
  calibrated(calibration: Calibration, read: ConversionSpec): void;
  resetSpec(): void;
  setInterleaved(on: boolean): void;
  rememberInterleave(on: boolean): void;
  setScriptName(name: string): void;
  setOpenAfter(on: boolean): void;
}

/** Store actions for the slice; `update` merges a reducer's result into `conversion`. */
export function bindConversionActions(
  update: (reducer: (s: ConversionState) => Partial<ConversionState>) => void,
): ConversionActions {
  return {
    setDir: (dir) => update((s) => conversionDirSet(s, dir)),
    inspected: (dir, spec) => update((s) => conversionInspected(s, dir, spec)),
    editSpec: (edit) => update((s) => conversionSpecEdited(s, edit)),
    setDraft: (path, text) => update((s) => conversionDraftSet(s, path, text)),
    setDimCount: (count) => update((s) => conversionDimCountSet(s, count)),
    calibrated: (calibration, read) => update((s) => conversionCalibrated(s, calibration, read)),
    resetSpec: () => update(conversionSpecReset),
    setInterleaved: (on) => update((s) => conversionInterleaved(s, on)),
    rememberInterleave: (on) => update((s) => conversionInterleaveRemembered(s, on)),
    setScriptName: (name) => update((s) => conversionScriptNameSet(s, name)),
    setOpenAfter: (openAfter) => update(() => ({ openAfter })),
  };
}
