// The `conversion` slice of the cold-state store: which spectrometer
// directory is open, the spec as scanned and as edited, and the script
// name. The run and its log are kept by ConversionRun; transient things
// (preview text) stay in the workspace component.
//
// Reducers are pure (ConversionState, ...args) -> Partial<ConversionState>;
// `bindConversionActions` turns them into store actions without this file
// knowing the store's full shape.

import type { ConversionSpec } from "@spex/protocol";

export interface ConversionState {
  /** Spectrometer directory (or JEOL `.jdf` file) as the backend sees it. */
  dir: string;
  /** The spec `inspectConversionDir` returned; null before a scan. */
  inspected: ConversionSpec | null;
  /** The edited spec the preview and "Write and run" use. */
  spec: ConversionSpec | null;
  /** Script written next to the data, relative to `dir`. */
  scriptName: string;
  /** Most recent first, at most {@link MAX_RECENT_CONVERSION_DIRS}. */
  recentDirs: string[];
}

export const DEFAULT_SCRIPT_NAME = "fid.com";
export const MAX_RECENT_CONVERSION_DIRS = 10;

export function initialConversionState(overrides: Partial<ConversionState> = {}): ConversionState {
  return { dir: "", inspected: null, spec: null, scriptName: DEFAULT_SCRIPT_NAME, recentDirs: [], ...overrides };
}

export function conversionDirSet(_s: ConversionState, dir: string): Partial<ConversionState> {
  return { dir };
}

/** A scan finished: both the original and the editable spec are replaced. */
export function conversionInspected(s: ConversionState, dir: string, spec: ConversionSpec): Partial<ConversionState> {
  const trimmed = dir.trim();
  return {
    dir: trimmed,
    inspected: spec,
    spec,
    recentDirs: [trimmed, ...s.recentDirs.filter((d) => d !== trimmed)].slice(0, MAX_RECENT_CONVERSION_DIRS),
  };
}

/** Applies `edit` to the editable spec; a no-op before a scan. */
export function conversionSpecEdited(
  s: ConversionState,
  edit: (spec: ConversionSpec) => ConversionSpec,
): Partial<ConversionState> {
  return s.spec ? { spec: edit(s.spec) } : {};
}

/** Back to the scanned values. */
export function conversionSpecReset(s: ConversionState): Partial<ConversionState> {
  return { spec: s.inspected };
}

export function conversionScriptNameSet(_s: ConversionState, scriptName: string): Partial<ConversionState> {
  return { scriptName };
}

export interface ConversionActions {
  setDir(dir: string): void;
  inspected(dir: string, spec: ConversionSpec): void;
  editSpec(edit: (spec: ConversionSpec) => ConversionSpec): void;
  resetSpec(): void;
  setScriptName(name: string): void;
}

/** Store actions for the slice; `update` merges a reducer's result into `conversion`. */
export function bindConversionActions(
  update: (reducer: (s: ConversionState) => Partial<ConversionState>) => void,
): ConversionActions {
  return {
    setDir: (dir) => update((s) => conversionDirSet(s, dir)),
    inspected: (dir, spec) => update((s) => conversionInspected(s, dir, spec)),
    editSpec: (edit) => update((s) => conversionSpecEdited(s, edit)),
    resetSpec: () => update(conversionSpecReset),
    setScriptName: (name) => update((s) => conversionScriptNameSet(s, name)),
  };
}
