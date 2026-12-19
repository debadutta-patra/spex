// Named fields for the 1D trial's stage arguments (P1-18).
//
// A trial step keeps its arguments as one string (`TrialStep.args`), exactly
// as typed or as read "From script". The panel shows them as fields named
// after the `ProcParams` model (`apod` off/end/pow/c, `zf`, `ft` flags, `p0`/
// `p1`, `lp`, `baseline` ord ...) plus an "other" field for every word no
// field claims. Editing a field changes only that flag's words; untouched
// arguments keep their text, so a stage loaded from a script round-trips.

import type { TrialFunction } from "../../state/nmrdraw";
import { cshQuote, splitArgs } from "./com-script";

export interface ArgField {
  /** Field name, as in `ProcParams` where it has one. */
  key: string;
  /** The nmrPipe flag (`-lb`). */
  flag: string;
  /** `value`: the flag takes the next word; `switch`: the flag alone. */
  kind: "value" | "switch";
  /** Tooltip: what the flag does and its `ProcParams` field. */
  title: string;
}

const value = (key: string, title: string): ArgField => ({ key, flag: `-${key}`, kind: "value", title });
const toggle = (key: string, title: string): ArgField => ({ key, flag: `-${key}`, kind: "switch", title });

const firstPoint = value("c", "First-point scale (ProcParams apod.c)");

/** The fields of each trial function; functions not listed take raw arguments only. */
export const TRIAL_FIELDS: Readonly<Partial<Record<TrialFunction, readonly ArgField[]>>> = {
  SP: [
    value("off", "Sine-bell start, fraction of π (ProcParams apod.q1)"),
    value("end", "Sine-bell end, fraction of π (ProcParams apod.q2)"),
    value("pow", "Sine-bell power (ProcParams apod.q3)"),
    value("elb", "Extra exponential broadening, Hz (ProcParams apod.elb)"),
    value("glb", "Extra Gaussian broadening, Hz (ProcParams apod.glb)"),
    firstPoint,
  ],
  EM: [value("lb", "Exponential line broadening, Hz (ProcParams apod.q1)"), firstPoint],
  GM: [
    value("g1", "Inverse exponential width, Hz (ProcParams apod.q1)"),
    value("g2", "Gaussian broadening width, Hz (ProcParams apod.q2)"),
    value("g3", "Gaussian centre, 0 to 1 (ProcParams apod.q3)"),
    firstPoint,
  ],
  ZF: [
    value("zf", "Zero-fill count: doublings (ProcParams zf, mode zf)"),
    value("size", "Final size in points (ProcParams zf, mode size)"),
    value("pad", "Points to add (ProcParams zf, mode pad)"),
    toggle("auto", "Round the size up to a power of two (ProcParams zf.auto)"),
  ],
  LP: [
    toggle("fb", "Forward-backward prediction (ProcParams lp.fb)"),
    value("pred", "Points to predict (ProcParams lp.pred)"),
    value("ord", "Prediction order (ProcParams lp.ord)"),
  ],
  FT: [
    toggle("neg", "Negate imaginaries (ProcParams ft.neg)"),
    toggle("alt", "Sign-alternate (ProcParams ft.alt)"),
    toggle("auto", "Choose the FT mode from the header (ProcParams ft.auto)"),
    toggle("inv", "Inverse FT"),
  ],
  PS: [
    value("p0", "Zero-order phase, degrees (ProcParams p0)"),
    value("p1", "First-order phase, degrees (ProcParams p1)"),
    toggle("di", "Delete imaginaries after phasing"),
  ],
  POLY: [
    toggle("auto", "Automatic baseline points (ProcParams baseline)"),
    value("ord", "Polynomial order (ProcParams baseline.ord)"),
  ],
  EXT: [
    toggle("left", "Keep the left half"),
    toggle("right", "Keep the right half"),
    value("x1", "First point to keep (pts, %, Hz or ppm)"),
    value("xn", "Last point to keep (pts, %, Hz or ppm)"),
    toggle("sw", "Adjust the spectral width and origin to the region"),
  ],
};

/** The arguments a step gets when its function is chosen (basicFT's choices). */
export const DEFAULT_TRIAL_ARGS: Readonly<Record<TrialFunction, string>> = {
  SOL: "",
  SP: "-off 0.5 -end 0.98 -pow 2 -c 0.5",
  EM: "-lb 5",
  GM: "-g1 5 -g2 10 -g3 0",
  ZF: "-auto",
  LP: "-fb",
  FT: "-auto",
  PS: "-p0 0.0 -p1 0.0 -di",
  POLY: "-auto",
  CBF: "",
  EXT: "-left -sw",
  HT: "",
};

export function trialFields(fn: TrialFunction): readonly ArgField[] {
  return TRIAL_FIELDS[fn] ?? [];
}

type Item = { field: ArgField; words: string[] } | { raw: string };

/** Splits arguments into field items (first use of each flag) and raw words, in order. */
function items(fn: TrialFunction, args: string): Item[] {
  const fields = trialFields(fn);
  const words = splitArgs(args);
  const seen = new Set<string>();
  const out: Item[] = [];
  for (let i = 0; i < words.length; i++) {
    const w = words[i]!;
    const field = fields.find((f) => f.flag === w);
    if (field && !seen.has(field.key) && (field.kind === "switch" || i + 1 < words.length)) {
      seen.add(field.key);
      out.push({ field, words: field.kind === "switch" ? [w] : [w, words[++i]!] });
    } else {
      out.push({ raw: w });
    }
  }
  return out;
}

function join(list: Item[]): string {
  return list
    .flatMap((it) => ("raw" in it ? [it.raw] : it.words))
    .map(cshQuote)
    .join(" ");
}

export interface StepArgs {
  /** Value fields by key ("" when the flag is absent). */
  values: Record<string, string>;
  /** Switch fields by key. */
  switches: Record<string, boolean>;
  /** Words no field claims (repeated flags, unknown flags), re-quoted. */
  raw: string;
}

/** The fields of `args` for function `fn`. */
export function readStepArgs(fn: TrialFunction, args: string): StepArgs {
  const values: Record<string, string> = {};
  const switches: Record<string, boolean> = {};
  for (const f of trialFields(fn)) {
    if (f.kind === "value") {
      values[f.key] = "";
    } else {
      switches[f.key] = false;
    }
  }
  const raw: Item[] = [];
  for (const it of items(fn, args)) {
    if ("raw" in it) {
      raw.push(it);
    } else if (it.field.kind === "value") {
      values[it.field.key] = it.words[1]!;
    } else {
      switches[it.field.key] = true;
    }
  }
  return { values, switches, raw: join(raw) };
}

/**
 * `args` with field `key` set: a value replaces the flag's word in place (or
 * appends `-flag value`); "" or `false` removes the flag. Other words keep
 * their place.
 */
export function setStepField(fn: TrialFunction, args: string, key: string, v: string | boolean): string {
  const field = trialFields(fn).find((f) => f.key === key);
  if (!field) {
    throw new Error(`${fn} has no field ${key}`);
  }
  const list = items(fn, args);
  const at = list.findIndex((it) => !("raw" in it) && it.field.key === key);
  const remove = v === false || v === "" || (field.kind === "value" && typeof v !== "string");
  if (remove) {
    if (at < 0) {
      return args;
    }
    list.splice(at, 1);
  } else {
    const words = field.kind === "switch" ? [field.flag] : [field.flag, String(v).trim()];
    if (at >= 0) {
      list[at] = { field, words };
    } else {
      list.push({ field, words });
    }
  }
  return join(list);
}

/** `args` with the raw words replaced by `raw` (fields keep their place; the raw words follow them). */
export function setStepRaw(fn: TrialFunction, args: string, raw: string): string {
  const kept = items(fn, args).filter((it) => !("raw" in it));
  return join([...kept, ...splitArgs(raw).map((w) => ({ raw: w }))]);
}
