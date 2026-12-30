// Pure helpers for editing a `ConversionSpec` (conv.tcl's parameter table)
// and listing what was edited. What is wrong with one is check.ts's part.

import type { ConversionSpec } from "@spex/protocol";

import { withInterleave } from "./interleave";

export type ConversionDim = ConversionSpec["dims"][number];
export type ConversionAxisMode = ConversionDim["mode"];
export type ConversionAq2D = ConversionSpec["aq2d"];
export type ConversionOptions = ConversionSpec["options"];
export type BrukerOptions = Extract<ConversionOptions, { vendor: "bruker" }>;
export type DigitalFilter = NonNullable<BrukerOptions["digitalFilter"]>;

/** `-xMODE` keywords of the direct axis, as in conv.tcl's menu. */
const DIRECT_MODES: readonly ConversionAxisMode[] = ["DQD", "Complex", "Real", "Sequential"];
/** Those of the indirect axes. */
const INDIRECT_MODES: readonly ConversionAxisMode[] = [
  "Complex",
  "Real",
  "Rance-Kay",
  "Echo-AntiEcho",
  "TPPI",
  "States",
  "States-TPPI",
];

/** What the mode menu of axis `index` offers; `current` too when the data came with another. */
export function axisModes(index: number, current: ConversionAxisMode): readonly ConversionAxisMode[] {
  const modes = index === 0 ? DIRECT_MODES : INDIRECT_MODES;
  return modes.includes(current) ? modes : [current, ...modes];
}

export const AQ2D_MODES: readonly ConversionAq2D[] = ["Complex", "States", "Real", "TPPI", "Magnitude"];

/** Physical axis names, X first (fid.com's `-x…`, `-y…`, `-z…`, `-a…`). */
export const AXIS_NAMES = ["X", "Y", "Z", "A"] as const;

/** The converter each vendor's script calls. */
export const CONVERTER: Record<ConversionSpec["vendor"], string> = {
  bruker: "bruk2pipe",
  varian: "var2pipe",
  delta: "delta2pipe",
};

/** Bruker's usual digital-filter defaults, used when the filter is switched on by hand. */
export const DEFAULT_DIGITAL_FILTER: DigitalFilter = { decim: "1", dspfvs: "20", grpdly: "0" };

/**
 * `spec` with axis `index` patched. Out-of-range indices return `spec`. The
 * valid points follow the size and the mode while they are all there are. A
 * series whose axis is no longer `Real` is none.
 */
export function withDim(spec: ConversionSpec, index: number, patch: Partial<ConversionDim>): ConversionSpec {
  if (index < 0 || index >= spec.dims.length) {
    return spec;
  }
  const old = spec.dims[index]!;
  const dim = { ...old, ...patch };
  if (patch.t === undefined && old.t === convertedSize(old)) {
    dim.t = convertedSize(dim);
  }
  const next = { ...spec, dims: spec.dims.map((d, i) => (i === index ? dim : d)) };
  return next.tauList && seriesAxis(next) === 0 ? { ...next, tauList: null } : next;
}

/** `spec` with two axes exchanged (`bruker`'s Swap YZ and Swap YA). */
export function swapDims(spec: ConversionSpec, a: number, b: number): ConversionSpec {
  if (!spec.dims[a] || !spec.dims[b]) {
    return spec;
  }
  const dims = [...spec.dims];
  [dims[a], dims[b]] = [dims[b]!, dims[a]!];
  const next = { ...spec, dims };
  return next.tauList && seriesAxis(next) === 0 ? { ...next, tauList: null } : next;
}

/** Axis `index` as one of numbered experiments, as conv.tcl does when its label becomes TAU or ID. */
export function asCount(spec: ConversionSpec, index: number, label: string): ConversionSpec {
  const n = spec.dims[index]?.n ?? 0;
  return withDim(spec, index, { label, mode: "Real", t: n, swHz: n, obsMhz: 1, carPpm: 0 });
}

/** The output conv.tcl proposes for `ndim` dimensions. */
function defaultOutput(ndim: number): string {
  return ndim < 3 ? "./test.fid" : ndim === 3 ? "./fid/test%03d.fid" : "./fid/test%02d%03d.fid";
}

/** An axis the data does not describe: one point, so that the sizes still fit the file. */
export function emptyDim(index: number): ConversionDim {
  return { n: 1, t: 1, mode: "Real", swHz: 1, obsMhz: 1, carPpm: 0, label: AXIS_NAMES[index]! };
}

/**
 * `spec` with `count` (1 to 4) dimensions: the last ones go, or `added` come,
 * or axes of one point. An output name that was the proposed one stays that.
 */
export function withDimCount(from: ConversionSpec, count: number, added: readonly ConversionDim[] = []): ConversionSpec {
  const old = from.dims.length;
  // Only a 2D can hold interleaved experiments.
  const spec = from.interleave && count !== old ? withInterleave(from, null) : from;
  const dims = Array.from({ length: count }, (_, i) => spec.dims[i] ?? added[i - old] ?? emptyDim(i));
  return {
    ...spec,
    dims,
    output: spec.output === defaultOutput(old) ? defaultOutput(count) : spec.output,
    tauList: count === old ? (spec.tauList ?? null) : null,
  };
}

/** The axis of a pseudo-3D series: 1 (Y, the inner loop), 2 (Z, the outer loop), or 0 for other data. */
export type SeriesAxis = 0 | 1 | 2;

/** Mirrors spex-conv's `ConversionSpec::series_axis`. */
export function seriesAxis(spec: ConversionSpec): SeriesAxis {
  if (!spec.tauList || spec.dims.length !== 3) {
    return 0;
  }
  return spec.dims[1]!.mode === "Real" ? 1 : spec.dims[2]!.mode === "Real" ? 2 : 0;
}

/** Tau values for planes without a list, as conv.tcl numbers them: 1, 2, 3 ... */
export function numberedPlanes(count: number): number[] {
  return Array.from({ length: Math.max(0, Math.floor(count)) }, (_, i) => i + 1);
}

/**
 * `spec` as a pseudo-3D series on `axis`, or as other data (0). When the
 * other axis holds the series, the loops ran the other way round: Y and Z
 * change places (conv.tcl's Swap YZ button).
 */
export function withSeries(spec: ConversionSpec, axis: SeriesAxis): ConversionSpec {
  if (axis === 0 || spec.dims.length !== 3) {
    return { ...spec, tauList: null };
  }
  const [x, y, z] = spec.dims as [ConversionDim, ConversionDim, ConversionDim];
  const other = axis === 1 ? z : y;
  let dims = [x, y, z];
  if (dims[axis]!.mode !== "Real") {
    dims = other.mode === "Real" ? [x, z, y] : dims.map((d, i) => (i === axis ? { ...d, mode: "Real", t: d.n } : d));
  }
  const planes = dims[axis]!.n;
  const tauList = spec.tauList?.length === planes ? spec.tauList : numberedPlanes(planes);
  return { ...spec, dims, tauList };
}

/**
 * Tau values typed or pasted as text, separated by spaces, commas or lines;
 * times with TopSpin's units (`20m`, `1.2s`, `300u`) in ms, as in a vdlist.
 * Null when something is not a number.
 */
export function parseTauList(text: string): number[] | null {
  const out: number[] = [];
  for (const word of text.split(/[\s,]+/).filter(Boolean)) {
    const m = /^([-+]?(?:\d+\.?\d*|\.\d+)(?:e[-+]?\d+)?)([smu]?)$/i.exec(word);
    if (!m) {
      return null;
    }
    const value = Number(m[1]) * { "": 1, s: 1000, m: 1, u: 0.001 }[m[2]!.toLowerCase() as "" | "s" | "m" | "u"];
    if (!Number.isFinite(value)) {
      return null;
    }
    out.push(value);
  }
  return out;
}

/** `spec` with its vendor options patched (the vendor tag cannot change). */
export function withOptions<O extends ConversionOptions>(
  spec: ConversionSpec,
  patch: Partial<Omit<O, "vendor">>,
): ConversionSpec {
  return { ...spec, options: { ...spec.options, ...patch, vendor: spec.options.vendor } as ConversionOptions };
}

/** An intensity scale as the script has it, to six digits: 0.9765625 is 0.976562. */
export function shortScale(v: number): string {
  return String(Number(v.toPrecision(6)));
}

/** Points per axis in the converted file: complex modes store N/2 complex points. */
export function convertedSize(dim: ConversionDim): number {
  return isComplexMode(dim.mode) ? Math.floor(dim.n / 2) : dim.n;
}

/** Mirrors spex-conv's `AxisMode::is_complex`. */
export function isComplexMode(mode: ConversionAxisMode): boolean {
  return mode !== "Real" && mode !== "TPPI" && mode !== "Sequential";
}

/**
 * Header origin (Hz of the last point) that the converter writes for `dim`:
 * the carrier sits at point N/2 of the converted axis.
 */
export function expectedOrigHz(dim: ConversionDim): number {
  const size = Math.max(1, convertedSize(dim));
  return dim.carPpm * dim.obsMhz - dim.swHz / 2 + dim.swHz / size;
}

/** Dotted paths of the fields `edited` changed relative to `original` (`dims.1.carPpm`, `options.bigEndian`...). */
export function changedFields(original: ConversionSpec | null, edited: ConversionSpec | null): string[] {
  if (!original || !edited) {
    return [];
  }
  const out: string[] = [];
  const walk = (a: unknown, b: unknown, path: string) => {
    if (a === b) {
      return;
    }
    const objA = typeof a === "object" && a !== null;
    const objB = typeof b === "object" && b !== null;
    if (!objA || !objB || Array.isArray(a) !== Array.isArray(b)) {
      out.push(path);
      return;
    }
    const keys = new Set([...Object.keys(a), ...Object.keys(b)]);
    for (const k of keys) {
      walk((a as Record<string, unknown>)[k], (b as Record<string, unknown>)[k], path ? `${path}.${k}` : k);
    }
  };
  walk(original, edited, "");
  return out;
}

/** True when the script reads `ser_full`, which spex writes from `ser` + `nuslist`. */
export function needsNusExpansion(spec: ConversionSpec): boolean {
  return spec.nus != null && spec.input.replace(/^\.\//, "") === "ser_full";
}
