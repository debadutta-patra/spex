// NUS in the processing panel (P1-29, docs/specs/P1_NUS.md §0.1 and §0.3):
// pure functions for nmrDraw's NUS mode (`nmr_nus.com`, its menu and Show
// buttons) and for the normal panel's Special ▸ NUS-Style Extrapolation.
// The scripts themselves come from the service (`nusScript`,
// `emitProcScript`); these only keep the form's names and defaults as
// nmrDraw does.

import type {
  NusPattern,
  NusScriptParams,
  ProcExtrapolation,
  ProcNusMethod,
  ProcParams,
  ProcResample,
  ResampledNus,
} from "@spex/protocol";

import { dirname, isAbsolutePath, joinPath } from "../../state/paths";
import { axisKeys, axisOf, type ProjectionButton, samePath, type ScriptShape, shapeOf, updateAxis } from "./proc-form";

/** nmrDraw's NUS Reconstruction menu, in its order (`NUS_RECON_VAL`). */
export const NUS_METHODS: readonly { value: ProcNusMethod; label: string; program: string }[] = [
  { value: "ist", label: "NMRPipe IST", program: "ist" },
  { value: "rist", label: "NMRPipe RIST", program: "ist -retain" },
  { value: "smile", label: "SMILE", program: "smile (nusPipe)" },
  { value: "hmsIst", label: "hmsIST", program: "hmsIST" },
  { value: "nesta", label: "NESTA", program: "nestanmr" },
  { value: "maxEnt", label: "RNMRTK MaxEnt", program: "RNMRTK msa2d" },
];

/** The normal panel's NUS-Style Extrapolation menu (`EXTRAP_VAL`: 0 None, then the methods). */
export const EXTRAP_LABELS: Record<ProcNusMethod, string> = {
  ist: "IST",
  rist: "RIST",
  smile: "SMILE",
  hmsIst: "HMSIST",
  nesta: "NESTA",
  maxEnt: "MAXENT",
};

/** The methods spex writes as NUS-style extrapolation (`basicFT -nusZF`). */
export const EXTRAP_WRITTEN: readonly ProcNusMethod[] = ["ist", "rist", "smile"];

/** nmrDraw's default NUS Script name, beside the FT script. */
export const NUS_SCRIPT = "nmr_nus.com";
/** Where nmrDraw's `nmr_nus.com` puts its projections (`proj3D.tcl -outDir nusproj`). */
export const NUS_PROJECTION_DIR = "nusproj";
/** nmrDraw's Settings ▸ Strip Options default. */
export const STRIP_ARGS = "-ns 128";

/** Output directory or file stem of a method: `ist`, `rist`, `smile`, `hms_ist`, `nesta`, `maxent`. */
export function methodStem(m: ProcNusMethod): string {
  return { ist: "ist", rist: "rist", smile: "smile", hmsIst: "hms_ist", nesta: "nesta", maxEnt: "maxent" }[m];
}

export function usesMask(m: ProcNusMethod): boolean {
  return m === "ist" || m === "rist" || m === "nesta" || m === "maxEnt";
}

export function usesSample(m: ProcNusMethod): boolean {
  return m !== "ist" && m !== "rist";
}

/**
 * NUS mode's default output (spex-runner `NusScript::default_output`):
 * `_nonuszf` when Extrapolate is off. NUS Resampling mode adds `_us`
 * (nmrDraw's `ist_us.ft2`).
 */
export function nusDefaultOutput(m: ProcNusMethod, ndim: number, extrapolate: boolean, resample = false): string {
  const stem = `${methodStem(m)}${extrapolate ? "" : "_nonuszf"}${resample ? "_us" : ""}`;
  return ndim === 3 ? `${stem}/test%03d.ft3` : `${stem}.ft2`;
}

/** NUS mode's form: what Update passes to `nusScript`. */
export interface NusForm {
  method: ProcNusMethod;
  extrapolate: boolean;
  output: string;
  /** Settings ▸ NUS Mask (kept when the method takes none). */
  mask: string;
  /** Settings ▸ NUS Schedule (kept when the method takes none). */
  sample: string;
  /** 2 or 3. */
  ndim: number;
  /** NUS Resampling mode: the outputs are named `…_us`. */
  resample?: boolean;
}

/** nmrDraw's mask name beside the FID: `mask/test%03d.fid` (3D) or `mask.fid` (2D). */
export function defaultMask(ndim: number): string {
  return ndim === 3 ? "mask/test%03d.fid" : "mask.fid";
}

/** The form for a NUS script read back (or the service's defaults). */
export function nusFormOf(n: NusScriptParams, resample = false): NusForm {
  return {
    ...(resample ? { resample: true } : {}),
    method: n.method,
    extrapolate: n.extrapolate,
    output: n.output,
    mask: n.mask ?? defaultMask(n.ndim),
    sample: n.sample ?? "nuslist",
    ndim: n.ndim,
  };
}

/**
 * A menu choice: the method, or Extrapolate, changes. As nmrDraw does, the
 * output follows while it is the default one (`ist/…` → `smile/…`, or
 * `ist_nonuszf/…`); a typed output stays.
 */
export function withNusChoice(f: NusForm, patch: Partial<Pick<NusForm, "method" | "extrapolate">>): NusForm {
  const next = { ...f, ...patch };
  const r = !!f.resample;
  const wasDefault = f.output === nusDefaultOutput(f.method, f.ndim, f.extrapolate, r);
  return wasDefault ? { ...next, output: nusDefaultOutput(next.method, next.ndim, next.extrapolate, r) } : next;
}

/**
 * Whether the form differs from the script on disk (as parsed); in NUS
 * Resampling mode also its `resampleNMR.com` line (`call`).
 */
export function nusFormChanged(f: NusForm, saved: NusScriptParams | null, call: ProcResample | null = null): boolean {
  if (!saved) {
    return true;
  }
  return (
    !sameResample(saved.resample ?? null, call) ||
    f.method !== saved.method ||
    f.extrapolate !== saved.extrapolate ||
    f.output !== saved.output ||
    (usesMask(f.method) && f.mask !== (saved.mask ?? "")) ||
    (usesSample(f.method) && f.sample !== (saved.sample ?? ""))
  );
}

/** Problems Update would hit, one line each. */
export function nusProblems(f: NusForm): string[] {
  const out: string[] = [];
  const bad = (v: string) =>
    v.trim() === "" || v.startsWith("-") || [...v].some((ch) => ch.charCodeAt(0) < 0x20 || ch.charCodeAt(0) === 0x7f);
  if (bad(f.output)) out.push("NUS output: not a usable path");
  if (f.ndim === 3 && !f.output.includes("%")) out.push("NUS output: a 3D reconstruction needs a file template such as ist/test%03d.ft3");
  if (usesMask(f.method) && bad(f.mask)) out.push("NUS Mask: give the sampling mask, such as mask/test%03d.fid");
  if (usesSample(f.method) && bad(f.sample)) out.push("NUS Schedule: give the schedule, such as nuslist");
  if (f.method === "maxEnt" && f.ndim !== 3) out.push("RNMRTK MaxEnt reconstructs 3D data only");
  return out;
}

/** The NUS script's files as paths the provider opens (relative to the script's directory). */
export function nusFiles(script: string, f: NusForm): { mask: string; sample: string; output: string } {
  const dir = dirname(script);
  return { mask: joinPath(dir, f.mask), sample: joinPath(dir, f.sample), output: joinPath(dir, f.output) };
}

/** Show NUS XY/XZ/YZ: `nusproj/proj*.dat` of a 3D reconstruction; null in 2D. */
export function nusProjectionFiles(script: string, f: NusForm): ProjectionButton[] | null {
  if (f.ndim !== 3) {
    return null;
  }
  const dir = nusProjectionDir(script);
  return ["XY", "XZ", "YZ"].map((pair) => ({ pair, path: joinPath(dir, `proj${pair}.dat`) }));
}

export function nusProjectionDir(script: string): string {
  return joinPath(dirname(script), NUS_PROJECTION_DIR);
}

/** True when `path` is the NUS script's mask, output or one of its projections. */
export function nusOwnsPath(script: string, f: NusForm, path: string): boolean {
  const files = nusFiles(script, f);
  return (
    samePath(path, files.mask) || samePath(path, files.output) || (nusProjectionFiles(script, f) ?? []).some((p) => samePath(path, p.path))
  );
}

// ---- NUS Resampling mode (P1-30, §0.2) ----

/** The schedule nmrDraw's `-resample` writes (every increment) and reads. */
export const RESAMPLE_SCHEDULE = "nuslist_us";

/** `resampleNMR.com`'s resampled FID: `nus.fid` (2D) or `nus/test%03d.fid`. */
export function defaultResampled(ndim: number): string {
  return ndim === 3 ? "nus/test%03d.fid" : "nus.fid";
}

/** How the schedule is made: spex's editor (nmrDraw has the file edited by hand). */
export type PatternChoice = "all" | "every" | "random" | "text";

/** The NUS Resampling section: its four files and the schedule editor. */
export interface ResampleForm {
  /** NUS Schedule (`nuslist_us`). */
  schedule: string;
  /** FID Name: the uniform data (`test.fid`). */
  fid: string;
  /** Resampled FID (`nus.fid`): the NUS script's input. */
  resampled: string;
  /** NUS Mask (`mask.fid`). */
  mask: string;
  choice: PatternChoice;
  /** Every n-th increment, from `offset` (row numbers start at 0). */
  step: number;
  offset: number;
  /** Random: how many increments, and the seed that makes them reproducible. */
  count: number;
  seed: number;
  /** The schedule as last written or read, then as edited. */
  text: string;
  /** From the last resample: increments kept, of all. */
  sampled: number;
  increments: number;
}

/** The section for uniform `fid`, before the first resample. */
export function resampleFormOf(fid: string, ndim: number): ResampleForm {
  return {
    schedule: RESAMPLE_SCHEDULE,
    fid,
    resampled: defaultResampled(ndim),
    mask: defaultMask(ndim),
    choice: "all",
    step: 2,
    offset: 0,
    count: 0,
    seed: 1,
    text: "",
    sampled: 0,
    increments: 0,
  };
}

/** The form after a resample wrote (or kept) the schedule. */
export function withResampled(f: ResampleForm, r: ResampledNus): ResampleForm {
  return {
    ...f,
    text: r.scheduleText,
    sampled: r.sampled,
    increments: r.increments,
    count: f.count > 0 ? f.count : Math.max(1, Math.round(r.increments / 2)),
  };
}

/** The pattern a resample writes the schedule from; null keeps the file as it is. */
export function patternOf(f: ResampleForm): NusPattern | null {
  switch (f.choice) {
    case "all":
      return { kind: "all" };
    case "every":
      return { kind: "every", step: f.step, offset: f.offset };
    case "random":
      return { kind: "random", count: f.count, seed: f.seed };
    case "text":
      return { kind: "text", text: f.text };
  }
}

/** Problems a resample would hit, one line each. */
export function resampleProblems(f: ResampleForm): string[] {
  const out: string[] = [];
  const bad = (v: string) => v.trim() === "" || isAbsolutePath(v.trim()) || v.split(/[\\/]/).includes("..");
  if (bad(f.schedule)) out.push("NUS Schedule: give a file beside the data, such as nuslist_us");
  if (bad(f.fid)) out.push("FID Name: give the uniform FID, such as test.fid");
  if (bad(f.resampled)) out.push("Resampled FID: give a file beside the data, such as nus.fid");
  if (bad(f.mask)) out.push("NUS Mask: give a file beside the data, such as mask.fid");
  const whole = (n: number, lo: number) => Number.isInteger(n) && n >= lo;
  if (f.choice === "every" && (!whole(f.step, 1) || !whole(f.offset, 0) || (f.increments > 0 && f.offset >= f.increments))) {
    out.push("Every n-th: n is a whole number from 1, the first increment from 0 to the last");
  }
  if (f.choice === "random" && (!whole(f.count, 1) || !whole(f.seed, 0) || (f.increments > 0 && f.count > f.increments))) {
    out.push(`Random: choose 1 to ${f.increments || "all"} increments, with a whole-number seed`);
  }
  if (f.choice === "text" && f.text.trim() === "") out.push("Schedule: give at least one increment");
  const names = [f.fid, f.schedule, f.resampled, f.mask];
  if (new Set(names).size !== names.length) out.push("NUS Resampling: the four files need four different names");
  return out;
}

/**
 * The scripts' first line in NUS Resampling mode, as nmrDraw writes it:
 * `resampleNMR.com -in test.fid -sample nuslist_us -out nus.fid -mask mask.fid`.
 */
export function resampleCall(f: ResampleForm): ProcResample {
  return { input: f.fid, sample: f.schedule, output: f.resampled, mask: f.mask };
}

export function sameResample(a: ProcResample | null, b: ProcResample | null): boolean {
  return (
    a === b ||
    (!!a && !!b && a.input === b.input && a.sample === b.sample && a.output === b.output && a.mask === b.mask)
  );
}

/**
 * The FT script's parameters: in NUS Resampling mode it resamples first and
 * processes the resampled FID (nmrDraw's `nmr_ft.com`); the form itself
 * keeps the uniform FID as its input.
 */
export function withResampleCall(p: ProcParams, f: ResampleForm | null): ProcParams {
  if (f) {
    return { ...p, resample: resampleCall(f) };
  }
  if (!p.resample) {
    return p;
  }
  const rest = { ...p };
  delete rest.resample;
  return rest;
}

/** `test.ft2` → `full_test.ft2`, `ft/test%03d.ft3` → `full_ft/test%03d.ft3`. */
export function fullDataName(name: string): string {
  const i = name.indexOf("/");
  return i < 0 ? `full_${name}` : `full_${name.slice(0, i)}${name.slice(i)}`;
}

/**
 * spex's own full-data FT beside NUS Resampling mode's FT script (a spex
 * addition, for Compare): the same processing of the uniform FID, written
 * to `full_…` so the FT script's own output stays.
 */
export function fullDataParams(p: ProcParams): ProcParams {
  const plain = withResampleCall(p, null);
  return {
    ...plain,
    output: fullDataName(p.output),
    ...(p.intermediate ? { intermediate: fullDataName(p.intermediate) } : {}),
  };
}

/** The NUS form for resampling: its mask and schedule follow the section. */
export function withResampleFiles(n: NusForm, r: ResampleForm): NusForm {
  return { ...n, mask: r.mask, sample: r.schedule, resample: true };
}

// ---- normal mode: Special ▸ NUS-Style Extrapolation ----

/** basicFT's default outputs that the menu may rename (plain, and with LP). */
const PLAIN_OUTPUTS: Partial<Record<ScriptShape, string[]>> = {
  "2D": ["test.ft2", "lp.ft2"],
  "3D": ["ft/test%03d.ft3", "lp/test%03d.ft3"],
};

/** The output nmrDraw names for an extrapolation (`ist.ft2`, `smile/test%03d.ft3`, …). */
export function extrapOutput(shape: ScriptShape, m: ProcNusMethod): string {
  return shape === "3D" ? `${methodStem(m)}/test%03d.ft3` : `${methodStem(m)}.ft2`;
}

/** Whether the menu applies: 2D (not one XY plane) and 3D. */
export function canExtrapolate(p: ProcParams): boolean {
  const shape = shapeOf(p);
  return (shape === "2D" && !p.xyPlane) || shape === "3D";
}

/**
 * The menu's choice (`null` is None). nmrDraw renames a default output to
 * the method's (`ist.ft2`, `rist/test%03d.ft3` …) and back; LP and Exchange
 * Y/Z are not written with `-nusZF`, so they go off. `args` and `td` are the
 * service's (`nusScript`'s `extrapArgs`/`extrapTd`), refreshed before Update.
 */
export function setExtrap(p: ProcParams, m: ProcNusMethod | null): ProcParams {
  const shape = shapeOf(p);
  const plain = PLAIN_OUTPUTS[shape] ?? [];
  const named = (["ist", "rist", "smile", "hmsIst", "nesta", "maxEnt"] as const).map((x) => extrapOutput(shape, x));
  const isDefault = plain.includes(p.output) || named.includes(p.output);
  const rest = withoutExtrap(p);
  if (m === null) {
    return isDefault && plain[0] ? { ...rest, output: plain[0] } : rest;
  }
  let next: ProcParams = {
    ...rest,
    exchangeYz: false,
    extrap: { method: m, yZf: p.extrap?.yZf ?? null, zZf: shape === "3D" ? (p.extrap?.zZf ?? null) : null, args: p.extrap?.args ?? [], td: p.extrap?.td ?? [] },
  };
  for (const key of axisKeys(next)) {
    if (axisOf(next, key)?.lp) next = updateAxis(next, key, (a) => ({ ...a, lp: null }));
  }
  return isDefault ? { ...next, output: extrapOutput(shape, m) } : next;
}

/** `p` without NUS-style extrapolation (the plain FT the service compares against). */
export function withoutExtrap(p: ProcParams): ProcParams {
  const next = { ...p };
  delete next.extrap;
  return next;
}

/** `-yNUSZF/-zNUSZF zf=N` fields: empty is basicFT's default (zf=1). */
export function setNusZf(p: ProcParams, key: "yZf" | "zZf", text: string): ProcParams {
  if (!p.extrap) {
    return p;
  }
  const t = text.trim();
  const n = /^\d+$/.test(t) ? Number(t) : null;
  return { ...p, extrap: { ...p.extrap, [key]: n } };
}

/** The extrapolation with the service's flags and header sizes for these parameters. */
export function withExtrapPlan(e: ProcExtrapolation, plan: { extrapArgs: string[]; extrapTd: number[] }): ProcExtrapolation {
  return { ...e, args: e.method === "smile" ? [] : plan.extrapArgs, td: e.method === "smile" ? plan.extrapTd : [] };
}

/** Mirrors `ProcParams::validate_extrap` (the header sizes are checked by the service). */
export function extrapProblems(p: ProcParams): string[] {
  const e = p.extrap;
  if (!e) {
    return [];
  }
  const what = `NUS-Style Extrapolation ${EXTRAP_LABELS[e.method]}`;
  const out: string[] = [];
  if (!EXTRAP_WRITTEN.includes(e.method)) out.push(`${what}: spex writes IST, RIST and SMILE extrapolation only`);
  if (!canExtrapolate(p)) out.push(`${what} applies to 2D and 3D processing`);
  if (p.exchangeYz) out.push(`${what}: Exchange Y and Z is not written with it`);
  if (p.x.p0 === "Auto") out.push(`${what}: X P0 Auto is not written with it`);
  if (axisKeys(p).some((k) => !!axisOf(p, k)?.lp)) out.push(`${what}: LP is not used with -nusZF`);
  for (const [k, v] of [
    ["-yNUSZF", e.yZf],
    ["-zNUSZF", e.zZf],
  ] as const) {
    if (v != null && (!Number.isInteger(v) || v < 0 || v > 16)) out.push(`${what}: ${k} zf=N takes a whole number up to 16`);
  }
  return out;
}
