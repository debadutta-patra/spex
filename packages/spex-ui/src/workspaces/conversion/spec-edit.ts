// Pure helpers for editing a `ConversionSpec` (conv.tcl's parameter table),
// listing what was edited, and the messages shown above the table.

import type { ConversionSpec } from "@spex/protocol";

export type ConversionDim = ConversionSpec["dims"][number];
export type ConversionAxisMode = ConversionDim["mode"];
export type ConversionAq2D = ConversionSpec["aq2d"];
export type ConversionOptions = ConversionSpec["options"];
export type BrukerOptions = Extract<ConversionOptions, { vendor: "bruker" }>;
export type DigitalFilter = NonNullable<BrukerOptions["digitalFilter"]>;

/** `-xMODE` keywords, in conv.tcl's menu order. */
export const AXIS_MODES: readonly ConversionAxisMode[] = [
  "DQD",
  "Complex",
  "Real",
  "TPPI",
  "States",
  "States-TPPI",
  "Echo-AntiEcho",
  "Rance-Kay",
  "Sequential",
];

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

/** `spec` with axis `index` patched. Out-of-range indices return `spec`. */
export function withDim(spec: ConversionSpec, index: number, patch: Partial<ConversionDim>): ConversionSpec {
  if (index < 0 || index >= spec.dims.length) {
    return spec;
  }
  return { ...spec, dims: spec.dims.map((d, i) => (i === index ? { ...d, ...patch } : d)) };
}

/** `spec` with its vendor options patched (the vendor tag cannot change). */
export function withOptions<O extends ConversionOptions>(
  spec: ConversionSpec,
  patch: Partial<Omit<O, "vendor">>,
): ConversionSpec {
  return { ...spec, options: { ...spec.options, ...patch, vendor: spec.options.vendor } as ConversionOptions };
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

export type ConversionMessageLevel = "error" | "warning" | "info";

/** True when the script reads `ser_full`, which spex writes from `ser` + `nuslist`. */
export function needsNusExpansion(spec: ConversionSpec): boolean {
  return spec.nus != null && spec.input.replace(/^\.\//, "") === "ser_full";
}

export interface ConversionMessage {
  level: ConversionMessageLevel;
  text: string;
}

/**
 * What the user should know before running: cases the converter cannot
 * handle, parser notes, and fields that would make the script fail.
 * Errors block "Write and run".
 */
export function conversionMessages(spec: ConversionSpec): ConversionMessage[] {
  const out: ConversionMessage[] = [];
  if (spec.nus) {
    const rows = spec.nus.rows.length;
    out.push(
      needsNusExpansion(spec)
        ? {
            level: "info",
            text:
              `NUS data (${rows} sampled increments): Write and run first expands ser into ser_full, ` +
              "with zeros where nothing was sampled, as conv.tcl does with nusExpand.tcl. " +
              "Reconstruct the spectrum afterwards with NUS processing (SMILE or IST).",
          }
        : {
            level: "warning",
            text:
              `NUS data (${rows} sampled increments): spex converts it unexpanded, ` +
              "because the schedule does not match the indirect dimensions.",
          },
    );
  }
  if (spec.vendor === "delta") {
    out.push({
      level: "warning",
      text: "JEOL Delta conversion is unverified: the emitted script has not been checked against delta2pipe output yet.",
    });
  }
  for (const note of spec.notes) {
    out.push({ level: "info", text: note });
  }
  spec.dims.forEach((d, i) => {
    const axis = AXIS_NAMES[i] ?? String(i + 1);
    if (!Number.isInteger(d.n) || d.n < 1) {
      out.push({ level: "error", text: `${axis} N must be a positive integer.` });
    }
    if (!Number.isInteger(d.t) || d.t < 1) {
      out.push({ level: "error", text: `${axis} T must be a positive integer.` });
    } else if (d.t > d.n) {
      out.push({ level: "warning", text: `${axis} T (${d.t}) exceeds N (${d.n}).` });
    }
    if (!(d.swHz > 0)) {
      out.push({ level: "error", text: `${axis} SW must be positive.` });
    }
    if (!(d.obsMhz > 0)) {
      out.push({ level: "error", text: `${axis} OBS must be positive.` });
    }
    if (!Number.isFinite(d.carPpm)) {
      out.push({ level: "error", text: `${axis} CAR must be a number.` });
    }
    if (!d.label.trim() || /\s/.test(d.label.trim())) {
      out.push({ level: "error", text: `${axis} LAB must be one word.` });
    }
  });
  if (!spec.output.trim() || /\s/.test(spec.output.trim())) {
    out.push({ level: "error", text: "Output must be one path without spaces." });
  } else if (spec.dims.length >= 3 && !spec.output.includes("%")) {
    out.push({
      level: "warning",
      text: "3D/4D output is usually a plane series template such as ./fid/test%03d.fid.",
    });
  }
  if (!spec.input.trim()) {
    out.push({ level: "error", text: "Input must not be empty." });
  }
  return out;
}

/** True when nothing in `messages` blocks running the script. */
export function canRun(messages: readonly ConversionMessage[]): boolean {
  return messages.every((m) => m.level !== "error");
}
