// The processing panel's form model (P1-17): pure functions between the
// panel's fields and `ProcParams` (spex-runner `proc_script.rs`). Every value
// stays the text written in the script, so a parsed script round-trips; the
// checks mirror `ProcParams::validate` so Update can say what is wrong before
// the backend refuses it.

import type { AxisMetadata, ProcAxis, ProcParams, ProcWindow, SpectrumMetadata } from "@spex/protocol";

import { dirname, fmtPhase, joinPath } from "./com-script";

export type AxisKey = "x" | "y" | "z";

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

export function axisKeys(p: ProcParams): AxisKey[] {
  return p.z ? ["x", "y", "z"] : ["x", "y"];
}

export function axisOf(p: ProcParams, key: AxisKey): ProcAxis | null {
  return key === "z" ? (p.z ?? null) : p[key];
}

/** `p` with one axis replaced; an absent Z axis stays absent. */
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

/** `LP` on Y/Z: on starts as forward-backward with NMRPipe's own prediction size and order. */
export function setLp(p: ProcParams, key: AxisKey, on: boolean): ProcParams {
  if (key === "x") {
    return p;
  }
  return updateAxis(p, key, (a) => ({ ...a, lp: on ? (a.lp ?? { fb: true, pred: null, ord: null }) : null }));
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
  const key = (["x", "y", "z"] as const)[dim];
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
      ["P0", a.p0],
      ["P1", a.p1],
    ];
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
  if (p.z) {
    const t = p.intermediate ?? "";
    path("Intermediate", t);
    if (!t.includes("%")) {
      out.push("Intermediate: a 3D script needs a file template such as ft2/test%05d.ft2");
    }
    if (!p.output.includes("%")) {
      out.push("Output: a 3D script needs a file template such as ft/test%03d.ft3");
    }
    if (t === p.output || t === p.input) {
      out.push("Intermediate: must differ from the input and the output");
    }
  }
  return out;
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

/** The script's input and output as paths the provider opens (they are relative to the script's directory). */
export function scriptFiles(script: string, p: ProcParams): { fid: string; ft: string } {
  const dir = dirname(script);
  return { fid: joinPath(dir, p.input), ft: joinPath(dir, p.output) };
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
