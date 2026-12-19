// The processing panel's form model (P1-17, P1-23): pure functions between the
// panel's fields and `ProcParams` (spex-runner `proc_script.rs`). Every value
// stays the text written in the script, so a parsed script round-trips; the
// checks mirror `ProcParams::validate` so Update can say what is wrong before
// the backend refuses it.

import type {
  AxisMetadata,
  ProcAutoPhase,
  ProcAxis,
  ProcLpMode,
  ProcParams,
  ProcPlaneAxes,
  ProcSolvent,
  ProcWindow,
  ProcXyPlane,
  SpectrumMetadata,
} from "@spex/protocol";

import { dirname, fmtPhase, joinPath } from "./com-script";

export type AxisKey = "x" | "y" | "z" | "a";

export const AXIS_KEYS: readonly AxisKey[] = ["x", "y", "z", "a"];

type ProcApod = ProcAxis["apod"];

export const WINDOWS: readonly ProcWindow[] = ["SP", "EM", "GM", "GMB", "TM", "TRI", "JMOD"];

/** What `-q1/-q2/-q3` mean for each window (`SP`: `-off/-end/-pow`); null = unused. */
export const WINDOW_PARAMS: Record<ProcWindow, readonly [string, string | null, string | null]> = {
  SP: ["off", "end", "pow"],
  EM: ["lb", null, null],
  GM: ["g1", "g2", "g3"],
  GMB: ["lb", "gb", null],
  TM: ["t1", "t2", null],
  TRI: ["loc", "lHi", "rHi"],
  JMOD: ["off", "j", "lb"],
};

/** The window's own parameters when the window changes; `SP` keeps basicFT's power per axis. */
export function windowDefaults(window: ProcWindow, key: AxisKey): [string, string, string] {
  switch (window) {
    case "SP":
      return ["0.5", "0.95", key === "x" ? "2" : "1"];
    case "EM":
      return ["5.0", "0.0", "0.0"];
    case "GM":
      return ["-10.0", "15.0", "0.0"];
    case "GMB":
      return ["-10.0", "0.1", "0.0"];
    case "TM":
      return ["10.0", "10.0", "0.0"];
    case "TRI":
      return ["0.5", "1.0", "1.0"];
    case "JMOD":
      return ["0.0", "7.0", "5.0"];
  }
}

/** The axes the script processes: X, then Y (not in 1D), Z (3D, 4D), A (4D). */
export function axisKeys(p: ProcParams): AxisKey[] {
  return AXIS_KEYS.filter((k) => axisOf(p, k) !== null);
}

export function axisOf(p: ProcParams, key: AxisKey): ProcAxis | null {
  return key === "x" ? p.x : (p[key] ?? null);
}

/** The script's form: `basicFT1–4.com`, or `basicFT2.com -pseudo3D`. */
export type ScriptShape = "1D" | "2D" | "pseudo-3D" | "3D" | "4D";

export function shapeOf(p: ProcParams): ScriptShape {
  if (!p.y) return "1D";
  if (p.a) return "4D";
  if (p.z) return "3D";
  return p.pseudo3d ? "pseudo-3D" : "2D";
}

/** `p` with one axis replaced; an absent axis stays absent. */
export function updateAxis(p: ProcParams, key: AxisKey, f: (a: ProcAxis) => ProcAxis): ProcParams {
  const axis = axisOf(p, key);
  return axis ? { ...p, [key]: f(axis) } : p;
}

export function updateApod(p: ProcParams, key: AxisKey, patch: Partial<ProcApod>): ProcParams {
  return updateAxis(p, key, (a) => ({ ...a, apod: { ...a.apod, ...patch } }));
}

/** Switches the window, resetting q1..q3 to that window's defaults (the old values mean something else). */
export function setWindow(p: ProcParams, key: AxisKey, window: ProcWindow): ProcParams {
  const current = axisOf(p, key);
  if (!current || current.apod.window === window) {
    return p;
  }
  const [q1, q2, q3] = windowDefaults(window, key);
  return updateApod(p, key, { window, q1, q2, q3 });
}

/** First-point scale field: empty is basicFT's Auto (`c: null`). */
export function setFirstPoint(p: ProcParams, key: AxisKey, text: string): ProcParams {
  const c = text.trim();
  return updateApod(p, key, { c: c === "" ? null : c });
}

/** `EXT` on X: on starts from the whole spectrum with `-sw`. */
export function setExtract(p: ProcParams, on: boolean): ProcParams {
  return updateAxis(p, "x", (a) => ({ ...a, ext: on ? (a.ext ?? { x1: "0%", xn: "100%", sw: true }) : null }));
}

export function setBaseline(p: ProcParams, key: AxisKey, on: boolean): ProcParams {
  return updateAxis(p, key, (a) => ({ ...a, baseline: on ? (a.baseline ?? { ord: null }) : null }));
}

/** basicFT's default output, and the one it uses when linear prediction is on (2D, 3D). */
const LP_OUTPUTS: Partial<Record<ScriptShape, [string, string]>> = {
  "2D": ["test.ft2", "lp.ft2"],
  "3D": ["ft/test%03d.ft3", "lp/test%03d.ft3"],
};

/**
 * `LP` on an indirect axis: on starts as nmrDraw's (forward-backward, order
 * 8). As basicFT does, the default output becomes `lp.ft2` (2D) or
 * `lp/test%03d.ft3` (3D) while any LP is on; a typed output stays.
 */
export function setLp(p: ProcParams, key: AxisKey, on: boolean): ProcParams {
  if (key === "x") {
    return p;
  }
  const next = updateAxis(p, key, (a) => ({ ...a, lp: on ? (a.lp ?? { mode: "fb", pred: null, ord: 8 }) : null }));
  const names = LP_OUTPUTS[shapeOf(next)];
  if (!names) {
    return next;
  }
  const anyLp = axisKeys(next).some((k) => !!axisOf(next, k)?.lp);
  const [plain, lp] = names;
  if (anyLp && next.output === plain) {
    return { ...next, output: lp };
  }
  if (!anyLp && next.output === lp) {
    return { ...next, output: plain };
  }
  return next;
}

/** Solvent Filter menu (X): basicFT's `-xSOL` values. */
export const SOLVENTS: readonly { value: ProcSolvent; label: string; title: string }[] = [
  { value: "none", label: "None", title: "No solvent filter (-xSOL NULL)" },
  { value: "sol", label: "SOL", title: "SOL: time-domain solvent filter" },
  { value: "polyTime", label: "POLY,time", title: "POLY -time: time-domain polynomial solvent filter" },
];

/** LP mode menu: nmrDraw's fb/f/b, its mirror image modes (chosen from P1 there), and no flag. */
export const LP_MODES: readonly { value: ProcLpMode | ""; label: string; title: string }[] = [
  { value: "fb", label: "fb", title: "-fb: forward-backward prediction" },
  { value: "f", label: "f", title: "-f: forward prediction" },
  { value: "b", label: "b", title: "-b: backward prediction" },
  { value: "ps90-180", label: "mir 90/180", title: "-ps90-180: mirror image, for data phased -90 180" },
  { value: "ps0-0", label: "mir 0/0", title: "-ps0-0: mirror image, for data phased 0 0" },
  { value: "", label: "(none)", title: "No mode flag: NMRPipe's own default" },
];

/** nmrDraw's mirror mode for an indirect axis' P1 (its `mir` entry): 180 → ps90-180, else ps0-0. */
export function mirrorMode(p1: string): ProcLpMode {
  return isNum(p1) && Math.abs(Number(p1) - 180) < 1 ? "ps90-180" : "ps0-0";
}

/** Baseline Correction menu: None, `POLY -auto -ord 0..4`, or `POLY -auto` (NMRPipe's order). */
export type BaselineChoice = "none" | "0" | "1" | "2" | "3" | "4" | "auto";

export const BASELINES: readonly { value: BaselineChoice; label: string }[] = [
  { value: "none", label: "None" },
  { value: "0", label: "ord=0" },
  { value: "1", label: "ord=1" },
  { value: "2", label: "ord=2" },
  { value: "3", label: "ord=3" },
  { value: "4", label: "ord=4" },
  { value: "auto", label: "POLY -auto" },
];

/** The menu entry for an axis' baseline; an order the menu lacks shows as POLY -auto's entry. */
export function baselineChoice(a: ProcAxis): BaselineChoice {
  const ord = a.baseline?.ord;
  if (!a.baseline) return "none";
  if (ord === null || ord === undefined) return "auto";
  return ord >= 0 && ord <= 4 ? (String(ord) as BaselineChoice) : "auto";
}

export function setBaselineChoice(p: ProcParams, key: AxisKey, choice: BaselineChoice): ProcParams {
  return updateAxis(p, key, (a) => ({
    ...a,
    baseline: choice === "none" ? null : { ord: choice === "auto" ? null : Number(choice) },
  }));
}

/** P0/P1 ▷ presets, as nmrDraw lists them; `Auto` (auto-phase P0) on X only. */
export function phasePresets(key: AxisKey): readonly [string, string][] {
  const values: [string, string][] = [
    ["0.0", "0.0"],
    ["90.0", "0.0"],
    ["-90.0", "0.0"],
    ["-90.0", "180.0"],
    ["-45.0", "180.0"],
    ["-135.0", "180.0"],
    ["-180.0", "360.0"],
  ];
  return key === "x" ? [values[0]!, ["Auto", "0.0"], ...values.slice(1)] : values;
}

/** Region ▷ presets (X extract), as nmrDraw lists them. */
export const REGION_PRESETS: readonly [string, string][] = [
  ["0%", "100%"],
  ["0%", "50%"],
  ["3%", "47%"],
  ["50%", "100%"],
  ["53%", "97%"],
  ["0%", "5.0ppm"],
  ["11.5ppm", "5.5ppm"],
  ["10.5ppm", "5.5ppm"],
  ["3.5ppm", "0.0ppm"],
  ["3.5ppm", "-1.0ppm"],
  ["3.5ppm", "-1.5ppm"],
  ["3.5ppm", "100%"],
];

export function setRegion(p: ProcParams, x1: string, xn: string): ProcParams {
  return updateAxis(p, "x", (a) => ({ ...a, ext: { x1, xn, sw: a.ext?.sw ?? true } }));
}

/** An optional whole-number field (`-ord`, `-pred`): empty or not a number is null. */
export function optionalInt(text: string): number | null {
  const t = text.trim();
  if (!/^\d+$/.test(t)) {
    return null;
  }
  return Number(t);
}

export function intText(v: number | null | undefined): string {
  return v === null || v === undefined ? "" : String(v);
}

/** The axis a dimension (0 = direct) is processed as. */
export function dimAxisKey(p: ProcParams, dim: number): AxisKey | null {
  const key = AXIS_KEYS[dim];
  return key && axisOf(p, key) ? key : null;
}

/** The `PS` phase of a dimension, as numbers; null when the axis is missing or not a number. */
export function phaseOf(p: ProcParams, dim: number): { p0: number; p1: number } | null {
  const key = dimAxisKey(p, dim);
  const axis = key ? axisOf(p, key) : null;
  if (!axis || !isNum(axis.p0) || !isNum(axis.p1)) {
    return null;
  }
  return { p0: Number(axis.p0), p1: Number(axis.p1) };
}

/** `p` with dimension `dim`'s `PS` set (spex-runner's `fmt_phase` text); unchanged when equal. */
export function withPhase(p: ProcParams, dim: number, p0: number, p1: number): ProcParams {
  const key = dimAxisKey(p, dim);
  const now = phaseOf(p, dim);
  if (!key || (now && samePhase(now.p0, p0) && samePhase(now.p1, p1))) {
    return p;
  }
  return updateAxis(p, key, (a) => ({ ...a, p0: fmtPhase(p0), p1: fmtPhase(p1) }));
}

export function samePhase(a: number, b: number): boolean {
  return Math.abs(a - b) < 5e-5;
}

/** spex-runner `is_num`: a finite decimal number. */
export function isNum(s: string): boolean {
  return s !== "" && /^[0-9+\-.eE]+$/.test(s) && Number.isFinite(Number(s));
}

/** spex-runner `is_coord`: a number with an optional `%`, `ppm`, `Hz` or `pts` unit. */
export function isCoord(s: string): boolean {
  const unit = ["%", "ppm", "Hz", "pts"].find((u) => s.endsWith(u));
  return isNum(unit ? s.slice(0, -unit.length) : s);
}

/** Problems `ProcParams::validate` would report, one line each, field by field. */
export function validate(p: ProcParams): string[] {
  const out: string[] = [];
  const path = (name: string, v: string) => {
    if (v.trim() === "" || [...v].some((ch) => ch.charCodeAt(0) < 0x20 || ch.charCodeAt(0) === 0x7f)) {
      out.push(`${name}: not a usable path`);
    }
  };
  path("Input", p.input);
  path("Output", p.output);
  for (const key of axisKeys(p)) {
    const a = axisOf(p, key)!;
    const name = key.toUpperCase();
    const nums: [string, string][] = [
      ["window q1", a.apod.q1],
      ["window q2", a.apod.q2],
      ["window q3", a.apod.q3],
      ["elb", a.apod.elb],
      ["glb", a.apod.glb],
      ["goff", a.apod.goff],
      ["P1", a.p1],
    ];
    if (!(key === "x" && a.p0 === "Auto")) {
      nums.push(["P0", a.p0]);
    } else if (p.autophase) {
      out.push(...validateAutoPhase(p.autophase, shapeOf(p)));
    }
    if (a.apod.c != null) {
      nums.push(["first point", a.apod.c]);
    }
    for (const [field, v] of nums) {
      if (!isNum(v)) {
        out.push(`${name} ${field}: "${v}" is not a number`);
      }
    }
    if (a.ext) {
      for (const [field, v] of [
        ["x1", a.ext.x1],
        ["xn", a.ext.xn],
      ] as const) {
        if (!isCoord(v)) {
          out.push(`${name} extract ${field}: "${v}" is not a number with an optional %, ppm, Hz or pts`);
        }
      }
    }
    if (!Number.isInteger(a.zf.count) || a.zf.count < 0) {
      out.push(`${name} zero fill: the count must be a whole number`);
    }
  }
  const shape = shapeOf(p);
  if (shape === "3D" || shape === "4D") {
    const t = p.intermediate ?? "";
    path("Intermediate", t);
    if (!t.includes("%")) {
      out.push(`Intermediate: a ${shape} script needs a file template such as ${shape === "3D" ? "ft2/test%05d.ft2" : "ft3/test%05d.ft3"}`);
    }
    if (!p.output.includes("%")) {
      out.push(`Output: a ${shape} script needs a file template such as ${shape === "3D" ? "ft/test%03d.ft3" : "ft/test%04d.ft4"}`);
    }
    if (t === p.output || t === p.input) {
      out.push("Intermediate: must differ from the input and the output");
    }
  }
  if (shape === "pseudo-3D") {
    for (const [name, v] of [
      ["Input", p.input],
      ["Output", p.output],
    ] as const) {
      if (!v.includes("%")) {
        out.push(`${name}: a pseudo-3D script needs a file template such as ft/test%03d.ft2`);
      }
    }
  }
  if (p.exchangeYz && p.exchangeYa) {
    out.push("Exchange Y with Z or with A, not both");
  }
  if (p.xyPlane) {
    out.push(...xyPlaneProblems(p, p.xyPlane));
  }
  return out;
}

// ---- One plane of 3D/4D data (`basicFT2.com -xy/-xz/-xa`, spec §5.7, P1-31) ----

/** spex's scratch FID for the plane (`basicFT2.com -tmpPrefix tmp_xy`); the runner keeps it in the job's directory. */
export const XY_TEMP = "tmp_xy.fid";
/** `basicFT2.com`'s default output. */
export const XY_OUTPUT = "test.ft2";

/** The planes `basicFT2.com` extracts, with the panel's labels: `-xy`, `-xz`, `-xa` (4D only). */
export const PLANE_CHOICES: readonly { value: ProcPlaneAxes; label: string; title: string; fourD?: true }[] = [
  { value: "xy", label: "XY", title: "The XY plane at a Z (and A) coordinate: basicFT2.com -xy, ext_xy.com" },
  { value: "xz", label: "XZ", title: "The XZ plane at a Y (and A) coordinate: basicFT2.com -xz, ext_xz.com" },
  { value: "xa", label: "XA", title: "The XA plane at a Y and Z coordinate (4D): basicFT2.com -xa, ext_xa.com", fourD: true },
];

/** A plane's axes (`xy` when unset). */
export function planeAxes(xy: ProcXyPlane): ProcPlaneAxes {
  return xy.axes ?? "xy";
}

/** The coordinates a plane of `axes` is placed by: `-yPlane`, `-zPlane`, `-aPlane` (A in 4D only). */
export function planeCoords(axes: ProcPlaneAxes, fourD: boolean): ("y" | "z" | "a")[] {
  const all: ("y" | "z" | "a")[] = axes === "xy" ? ["z", "a"] : axes === "xz" ? ["y", "a"] : ["y", "z"];
  return all.filter((k) => fourD || k !== "a");
}

/** `%` formats in a file template: 1 for a 3D plane series, 2 for a 4D one. */
export function formatCount(t: string): number {
  return t.split("%").length - 1;
}

/** Whether the one-plane option applies: 3D/4D parameters (or already a plane) on a plane-series FID. */
export function canTakeXyPlane(p: ProcParams): boolean {
  const shape = shapeOf(p);
  return !!p.xyPlane || ((shape === "3D" || shape === "4D") && formatCount(p.input) === (shape === "3D" ? 1 : 2));
}

/**
 * 3D/4D parameters as one plane (`basicFT2.com -xy/-xz/-xa`): X stays; the 2D second axis takes the
 * plane's other axis's settings (Y for XY, Z for XZ, A for XA); the 3D/4D layout goes, and the
 * output becomes a 2D file (`output`, default `test.ft2`).
 */
export function toXyPlane(p: ProcParams, plane?: ProcXyPlane | null, output?: string): ProcParams {
  const { autophase, ...rest } = p;
  const xy: ProcXyPlane = plane ?? { axes: "xy", temp: XY_TEMP, y: 1, z: 1, a: 1, clean: true };
  const axes = planeAxes(xy);
  const second = (axes === "xz" ? p.z : axes === "xa" ? p.a : null) ?? p.y ?? null;
  return {
    ...rest,
    output: output ?? XY_OUTPUT,
    y: second,
    z: null,
    a: null,
    intermediate: null,
    exchangeYz: false,
    exchangeYa: false,
    pseudo3d: false,
    ...(autophase ? { autophase: { ...autophase, xz: false, plane: null, aPlane: null } } : {}),
    xyPlane: xy,
  };
}

/** Mirrors `ProcParams::validate` for `xyPlane`. */
export function xyPlaneProblems(p: ProcParams, xy: ProcXyPlane): string[] {
  const out: string[] = [];
  const axes = planeAxes(xy);
  const name = `${axes.toUpperCase()} plane`;
  if (shapeOf(p) !== "2D") {
    out.push(`${name}: applies to 2D processing only`);
  }
  const n = formatCount(p.input);
  if (n !== 1 && n !== 2) {
    out.push(`${name}: the FID must be a plane series such as fid/test%03d.fid (or fid/test%03d%03d.fid in 4D)`);
  } else if (n === 1 && axes === "xa") {
    out.push(`${name}: needs a 4D plane series such as fid/test%03d%03d.fid`);
  } else if (n === 1 && xy.a !== 1) {
    out.push(`${name}: an A plane needs a 4D plane series such as fid/test%03d%03d.fid`);
  }
  for (const [label, v] of [
    ["Y plane", xy.y ?? 1],
    ["Z plane", xy.z],
    ["A plane", xy.a],
  ] as const) {
    if (!Number.isInteger(v) || v < 1) {
      out.push(`${name}: the ${label} counts from 1`);
    }
  }
  const unused = axes === "xy" ? (xy.y ?? 1) : axes === "xz" ? xy.z : xy.a;
  if (unused !== 1) {
    out.push(`${name}: the ${axes === "xy" ? "Y" : axes === "xz" ? "Z" : "A"} plane is not a coordinate of this plane`);
  }
  if (xy.temp.includes("%") || xy.temp === p.input || xy.temp === p.output) {
    out.push(`${name}: the scratch FID must be one file, apart from input and output`);
  }
  return out;
}

// ---- Auto-phase (X P0 Auto, P1-20/P1-21) ----

/** The auto-phase options' text fields, with what each one is (`ProcAutoPhase`). */
export const AUTOPHASE_TEXT_FIELDS = [
  "x1",
  "xn",
  "y1",
  "yn",
  "p0First",
  "p0Last",
  "p0Step",
  "window",
  "bx1",
  "bxn",
  "sx1",
  "sxn",
  "bdx",
  "xElb",
  "xGlb",
  "yElb",
  "yGlb",
] as const;
export type AutoPhaseTextField = (typeof AUTOPHASE_TEXT_FIELDS)[number];

/** Fields that take a number; the others take a coordinate (`%`, `ppm`, `Hz`, `pts`). */
const AUTOPHASE_NUMBERS: ReadonlySet<AutoPhaseTextField> = new Set(["p0First", "p0Last", "p0Step", "xElb", "xGlb", "yElb", "yGlb"]);

/** `p`'s auto-phase options with `patch` applied; an empty text field goes back to the default (null). */
export function setAutoPhase(p: ProcParams, patch: Partial<ProcAutoPhase>): ProcParams {
  const next: ProcAutoPhase = { ord: 0, xz: false, ...p.autophase, ...patch };
  for (const k of AUTOPHASE_TEXT_FIELDS) {
    const v = next[k];
    if (typeof v === "string" && v.trim() === "") {
      next[k] = null;
    }
  }
  return { ...p, autophase: next };
}

/** Problems `AutoPhaseArgs::validate` would report. */
export function validateAutoPhase(ap: ProcAutoPhase, shape: ScriptShape): string[] {
  const out: string[] = [];
  if (!Number.isInteger(ap.ord) || ap.ord < -1) {
    out.push(`Auto-phase baseline order: ${ap.ord} (use -1 for no baseline, or an order of 0 or more)`);
  }
  for (const k of AUTOPHASE_TEXT_FIELDS) {
    const v = ap[k];
    if (v == null) continue;
    if (AUTOPHASE_NUMBERS.has(k) ? !isNum(v) : !isCoord(v)) {
      out.push(
        `Auto-phase ${k}: "${v}" is not ${AUTOPHASE_NUMBERS.has(k) ? "a number" : "a number with an optional %, ppm, Hz or pts"}`,
      );
    }
  }
  if ((ap.bx1 == null) !== (ap.bxn == null)) out.push("Auto-phase: give both baseline bx1 and bxn, or neither");
  if ((ap.sx1 == null) !== (ap.sxn == null)) out.push("Auto-phase: give both solvent sx1 and sxn, or neither");
  const nd = shape === "3D" || shape === "4D";
  if (!nd && ap.plane != null) out.push("Auto-phase plane applies to 3D and 4D scripts only");
  if (ap.xz && shape !== "3D") out.push("Auto-phase XZ applies to 3D scripts only");
  if (ap.aPlane != null && shape !== "4D") out.push("Auto-phase A plane applies to 4D scripts only");
  if (ap.plane === 0 || ap.aPlane === 0) out.push("Auto-phase planes count from 1");
  if (shape === "1D" && [ap.y1, ap.yn, ap.yElb, ap.yGlb].some((v) => v != null)) {
    out.push("Auto-phase: the Y options apply to 2D and up, not 1D");
  }
  return out;
}

/** `p` with X P0 replaced (`Auto` by the value a run found, or back). */
export function withXP0(p: ProcParams, p0: string): ProcParams {
  return p.x.p0 === p0 ? p : { ...p, x: { ...p.x, p0 } };
}

/**
 * Whether the form differs from the script on disk. After a run of an
 * `-xP0 Auto` script, X P0 shows the value found (`autoFound`) while the
 * script keeps `Auto`, as in nmrDraw; that alone is not a change.
 */
export function formChanged(params: ProcParams, saved: ProcParams | null, autoFound: string | null): boolean {
  if (autoFound !== null && params.x.p0 === autoFound && saved?.x.p0 === "Auto") {
    return !sameParams(withXP0(params, "Auto"), saved);
  }
  return !sameParams(params, saved);
}

/** Equal parameters, ignoring key order and absent-vs-null optional fields. */
export function sameParams(a: ProcParams | null, b: ProcParams | null): boolean {
  return canonical(a) === canonical(b);
}

function canonical(v: unknown): string {
  if (v === undefined || v === null) {
    return "null";
  }
  if (Array.isArray(v)) {
    return `[${v.map(canonical).join(",")}]`;
  }
  if (typeof v === "object") {
    const o = v as Record<string, unknown>;
    return `{${Object.keys(o)
      .filter((k) => o[k] !== undefined && o[k] !== null)
      .sort()
      .map((k) => `${JSON.stringify(k)}:${canonical(o[k])}`)
      .join(",")}}`;
  }
  return JSON.stringify(v);
}

/**
 * The script's input and output as paths the provider opens (they are
 * relative to the script's directory). For a script edited by hand the form
 * shows only processing defaults, so pass its `text`: its first `-in` and
 * last `-out` (`scriptIo`) win over the form's names.
 */
export function scriptFiles(script: string, p: ProcParams, text?: string | null): { fid: string; ft: string } {
  const dir = dirname(script);
  const io = text ? scriptIo(text) : {};
  return { fid: joinPath(dir, io.input ?? p.input), ft: joinPath(dir, io.output ?? p.output) };
}

/**
 * A script's input (its first `-in`) and output (its last `-out`), as
 * written; a value with a shell variable (`$name`) is left out.
 */
export function scriptIo(text: string): { input?: string | undefined; output?: string | undefined } {
  const plain = (v: string | undefined) => (v && !v.includes("$") ? v : undefined);
  const code = text
    .split("\n")
    .filter((l) => !l.trimStart().startsWith("#"))
    .join("\n");
  const input = /(?:^|\s)-in\s+(\S+)/.exec(code)?.[1];
  const outs = [...code.matchAll(/(?:^|\s)-out\s+(\S+)/g)];
  return { input: plain(input), output: plain(outs.at(-1)?.[1]) };
}

/**
 * Where nmrDraw's 3D/4D scripts put their projections (`proj3D.tcl -axis
 * -outDir ftproj`, P1-24): spex writes the same files after Execute.
 */
export const PROJECTION_DIR = "ftproj";

export interface ProjectionButton {
  /** `XY`, `XZ`, ... as on nmrDraw's Show buttons. */
  pair: string;
  path: string;
}

/** The Show buttons of a 3D/4D script and the files they open; null for other shapes. */
export function projectionFiles(script: string, p: ProcParams): ProjectionButton[] | null {
  const shape = shapeOf(p);
  const pairs = shape === "3D" ? ["XY", "XZ", "YZ"] : shape === "4D" ? ["XY", "XZ", "XA", "YZ", "YA", "ZA"] : null;
  if (!pairs) {
    return null;
  }
  const dir = projectionDir(script);
  return pairs.map((pair) => ({ pair, path: joinPath(dir, `proj${pair}.dat`) }));
}

/** The projection directory beside `script`. */
export function projectionDir(script: string): string {
  return joinPath(dirname(script), PROJECTION_DIR);
}

/** True when `path` is the script's input, output or one of its projections. */
export function ownsPath(script: string, p: ProcParams, path: string, text?: string | null): boolean {
  const files = scriptFiles(script, p, text);
  return (
    samePath(path, files.fid) ||
    samePath(path, files.ft) ||
    (projectionFiles(script, p) ?? []).some((f) => samePath(path, f.path))
  );
}

/** Compares provider paths, ignoring `./` segments and doubled slashes. */
export function samePath(a: string, b: string): boolean {
  const norm = (s: string) => s.replace(/\/+/g, "/").replace(/(^|\/)(\.\/)+/g, "$1").replace(/^\.\//, "");
  return norm(a) === norm(b);
}

/** A FID: every axis still in the time domain (processing defaults need one). */
export function isFid(meta: Pick<SpectrumMetadata, "axes">): boolean {
  return meta.axes.length > 0 && meta.axes.every((a: AxisMetadata) => a.domain === "time");
}

export type PlaneChoice = "xy" | "xz" | "yz";

export const PLANE_AXES: Record<PlaneChoice, { xAxis: number; yAxis: number }> = {
  xy: { xAxis: 0, yAxis: 1 },
  xz: { xAxis: 0, yAxis: 2 },
  yz: { xAxis: 1, yAxis: 2 },
};

/** Planes the open data has: XY for 2D and up, XZ/YZ only with a real third axis. */
export function planeChoices(meta: Pick<SpectrumMetadata, "axes"> | null): Record<PlaneChoice, boolean> {
  const n = meta ? meta.axes.filter((a) => a.size > 1).length : 0;
  const third = !!meta && (meta.axes[2]?.size ?? 0) > 1;
  return { xy: n >= 2, xz: third, yz: third };
}

/** Which plane choice a selection shows, if any. */
export function planeChoiceOf(sel: { xAxis: number; yAxis: number }): PlaneChoice | null {
  for (const [k, v] of Object.entries(PLANE_AXES) as [PlaneChoice, { xAxis: number; yAxis: number }][]) {
    if (v.xAxis === sel.xAxis && v.yAxis === sel.yAxis) {
      return k;
    }
  }
  return null;
}

/** A missing file, from either transport (HTTP 404, or the desktop's io error text). */
export function isNotFound(e: unknown): boolean {
  if (typeof e === "object" && e !== null && (e as { status?: unknown }).status === 404) {
    return true;
  }
  const text = e instanceof Error ? e.message : String(e);
  return /not found|no such file|os error 2\b/i.test(text);
}

// ---- Settings: script name and parameter file ----

/** nmrDraw's parameter file name; spex puts it beside the script. */
export const PARM_NAME = "procParm.txt";
/** nmrDraw's own FT Script name; spex keeps `nmrproc.com` (spec §5.6). */
export const NMRDRAW_FT_SCRIPT = "nmr_ft.com";

export function baseName(path: string): string {
  return path.slice(path.lastIndexOf("/") + 1);
}

/** The script path with Settings ▸ FT Script's name (same directory). */
export function withScriptName(script: string, name: string): string {
  return joinPath(dirname(script), name.trim());
}

/** Settings ▸ FT Script: a file name, no directory. */
export function scriptNameProblem(name: string): string | null {
  const n = name.trim();
  if (n === "" || n.includes("/") || [...n].some((ch) => ch.charCodeAt(0) < 0x20 || ch.charCodeAt(0) === 0x7f)) {
    return "FT Script: give a file name, such as nmrproc.com";
  }
  return null;
}

export function defaultParmPath(script: string): string {
  return joinPath(dirname(script), PARM_NAME);
}

/**
 * The script name a parameter file asks for, or null to keep the current
 * one: nmrDraw's default `nmr_ft.com` is not taken over (spex keeps
 * `nmrproc.com`), any other name is a per-dataset choice and is.
 */
export function parmScriptName(ftScript: string | null | undefined, current: string): string | null {
  const name = ftScript?.trim() ?? "";
  if (!name || name === NMRDRAW_FT_SCRIPT || name === baseName(current) || scriptNameProblem(name)) {
    return null;
  }
  return name;
}

/**
 * Parameters read from a parameter file, keeping the form's auto-phase
 * options (the file has none) when X P0 stays Auto.
 */
export function mergeLoaded(loaded: ProcParams, current: ProcParams | null): ProcParams {
  // The parameter file has no XY plane: an XY panel stays one, with the file's X and Y.
  const next = current?.xyPlane && loaded.z ? toXyPlane(loaded, current.xyPlane, current.output) : loaded;
  if (next.x.p0 === "Auto" && current?.x.p0 === "Auto" && current.autophase) {
    return { ...next, autophase: current.autophase };
  }
  return next;
}
