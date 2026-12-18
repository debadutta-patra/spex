// Auto-phase (P1-21): what the phasing row's Auto button and the panel's
// Auto-phase section share. Pure functions: the region defaults that
// `basicAutoPhase.com` takes from the X label, NMRPipe coordinates resolved
// to points as `phaseNMR` resolves them (spex-core `axis::AxisCoord`), the
// panel's `ProcAutoPhase` turned into `@spex/dsp-wasm` `autophase` options,
// and the auto-phase block cut out of an emitted script for "Auto (NMRPipe)".

import type { AutoPhaseOptions } from "@spex/dsp-wasm";
import type { AxisMetadata, ProcAutoPhase, ProcAutoPhaseMode } from "@spex/protocol";

type Cal = Pick<AxisMetadata, "size" | "swHz" | "origHz" | "obsMhz">;

/** `basicAutoPhase.com`'s analysis region: X 15%–45% for `HN*` labels, else 55%–95%; Y 33%–66%. */
export function autoPhaseRegion(xLabel: string | undefined): { x1: string; xn: string; y1: string; yn: string } {
  const hn = (xLabel ?? "").toUpperCase().startsWith("HN");
  return { x1: hn ? "15%" : "55%", xn: hn ? "45%" : "95%", y1: "33%", yn: "66%" };
}

/** `basicAutoPhase.com`'s other defaults, as the panel shows them (placeholders). */
export const AUTOPHASE_DEFAULTS = {
  ord: 0,
  window: "8",
  p0First: "-200",
  p0Last: "200",
  p0Step: "1",
  bdx: "0.1ppm",
} as const;

export const AUTOPHASE_MODES: readonly { value: ProcAutoPhaseMode; label: string; title: string }[] = [
  { value: "sumNeg", label: "sumNeg", title: "Minimise the sum of negative values (default)" },
  { value: "sum", label: "sum", title: "Maximise the sum" },
  { value: "min", label: "min", title: "Maximise the minimum" },
  { value: "max", label: "max", title: "Maximise the maximum" },
  { value: "rms", label: "rms", title: "Minimise the RMS (adds 180° when the sum is negative)" },
  { value: "balance", label: "balance", title: "Minimise the left/right edge difference over -apBDX (adds 180° when the sum is negative)" },
];

type Unit = "pts" | "%" | "ppm" | "Hz";

/** An NMRPipe coordinate (`15%`, `8.5ppm`, `120Hz`, `42pts`, `42`), or null. */
export function parseCoord(text: string): { value: number; unit: Unit } | null {
  const t = text.trim();
  const lower = t.toLowerCase();
  const found = (
    [
      ["%", "%"],
      ["ppm", "ppm"],
      ["hz", "Hz"],
      ["pts", "pts"],
    ] as const
  ).find(([suffix]) => lower.endsWith(suffix));
  const num = (found ? t.slice(0, t.length - found[0].length) : t).trimEnd();
  if (num === "" || !/^[0-9+\-.eE]+$/.test(num)) {
    return null;
  }
  const value = Number(num);
  return Number.isFinite(value) ? { value, unit: found ? found[1] : "pts" } : null;
}

const f = Math.fround;

/**
 * The 1-based fractional point a coordinate names, as NMRPipe's `spec2rPnt`
 * (single precision), folded into `[1, N]` by whole sweep widths.
 */
export function coordPoint(c: { value: number; unit: Unit }, cal: Cal): number {
  const n = f(Math.max(1, cal.size));
  const v = f(c.value);
  const sw = f(cal.swHz);
  const obs = cal.obsMhz === 0 ? 1 : f(cal.obsMhz);
  const delta = f((sw === 0 ? -1 : -sw) / n);
  const firstHz = f(f(cal.origHz) - f(f(n - 1) * delta));
  let r: number;
  switch (c.unit) {
    case "pts":
      r = v;
      break;
    case "%":
      r = f((f(f(n - 1) * v) / 100) + 1);
      break;
    case "Hz":
      r = f(f(f(v - firstHz) / delta) + 1);
      break;
    case "ppm":
      r = f(f(f(f(obs * v) - firstHz) / delta) + 1);
      break;
  }
  if (Number.isFinite(r)) {
    while (r > n) r = f(r - n);
    while (r < 1) r = f(r + n);
  }
  return r;
}

/** The 1-based point index NMRPipe tools use: {@link coordPoint} rounded half up. */
export function coordIndex(text: string, cal: Cal): number | null {
  const c = parseCoord(text);
  if (!c) {
    return null;
  }
  const i = Math.trunc(coordPoint(c, cal) + 0.5);
  return Number.isFinite(i) && i >= 1 ? i : 1;
}

/** A coordinate read as a width in points (`specWidth2rPnt`). */
export function widthPoints(text: string, cal: Cal): number | null {
  const c = parseCoord(text);
  if (!c) {
    return null;
  }
  const n = f(cal.size);
  const v = f(c.value);
  switch (c.unit) {
    case "pts":
      return v;
    case "%":
      return f(f(n * v) / 100);
    case "Hz":
      return f(f(n * v) / f(cal.swHz));
    case "ppm":
      return f(f(f(n * v) * f(cal.obsMhz)) / f(cal.swHz));
  }
}

export interface NativeAutoPhase {
  opts: AutoPhaseOptions;
  /** 1-based inclusive X points to zero first (`-apsx1/-apsxn`), or null. */
  solvent: [number, number] | null;
  /** Options the native search cannot apply to processed data (interim broadening). */
  ignored: string[];
}

/**
 * `@spex/dsp-wasm` `autophase` options for the panel's auto-phase settings
 * (null: `basicAutoPhase.com`'s defaults) on data with these X and Y axes
 * (`yCal` null: one row). `p1` is the fixed first-order phase (`PS -p1`).
 */
export function nativeAutoPhase(ap: ProcAutoPhase | null | undefined, xCal: AxisMetadata, yCal: Cal | null, p1: number): NativeAutoPhase {
  const region = autoPhaseRegion(xCal.label);
  const text = (v: string | null | undefined, fallback: string) => (v?.trim() ? v.trim() : fallback);
  const index = (v: string, cal: Cal, what: string) => {
    const i = coordIndex(v, cal);
    if (i === null) {
      throw new Error(`Auto-phase ${what}: "${v}" is not a number with an optional %, ppm, Hz or pts`);
    }
    return i;
  };
  const num = (v: string, what: string) => {
    const x = Number(v);
    if (v.trim() === "" || !Number.isFinite(x)) {
      throw new Error(`Auto-phase ${what}: "${v}" is not a number`);
    }
    return x;
  };
  const sorted = (a: number, b: number): [number, number] => (a <= b ? [a, b] : [b, a]);
  const [x1, xn] = sorted(index(text(ap?.x1, region.x1), xCal, "X start"), index(text(ap?.xn, region.xn), xCal, "X end"));
  const opts: AutoPhaseOptions = {
    x1,
    xn,
    p0First: num(text(ap?.p0First, AUTOPHASE_DEFAULTS.p0First), "P0 first"),
    p0Last: num(text(ap?.p0Last, AUTOPHASE_DEFAULTS.p0Last), "P0 last"),
    p0Step: num(text(ap?.p0Step, AUTOPHASE_DEFAULTS.p0Step), "P0 step"),
    p1,
    metric: ap?.mode ?? "sumNeg",
    bdx: Math.max(1, Math.round(widthPoints(text(ap?.bdx, AUTOPHASE_DEFAULTS.bdx), xCal) ?? 1)),
  };
  if (yCal) {
    const [y1, yn] = sorted(index(text(ap?.y1, region.y1), yCal, "Y start"), index(text(ap?.yn, region.yn), yCal, "Y end"));
    opts.y1 = y1;
    opts.yn = yn;
  }
  const ord = ap?.ord ?? AUTOPHASE_DEFAULTS.ord;
  const bx1 = ap?.bx1?.trim();
  const bxn = ap?.bxn?.trim();
  if (ord < 0) {
    opts.baseline = { kind: "none" };
  } else if (bx1 && bxn) {
    const [a, b] = sorted(index(bx1, xCal, "baseline start"), index(bxn, xCal, "baseline end"));
    opts.baseline = { kind: "region", bx1: a, bxn: b };
  } else {
    const window = widthPoints(text(ap?.window, AUTOPHASE_DEFAULTS.window), xCal);
    if (window === null) {
      throw new Error(`Auto-phase window: "${ap?.window}" is not a number with an optional %, ppm, Hz or pts`);
    }
    opts.baseline = { kind: "auto", ord, window };
  }
  const sx1 = ap?.sx1?.trim();
  const sxn = ap?.sxn?.trim();
  const solvent = sx1 && sxn ? sorted(index(sx1, xCal, "solvent start"), index(sxn, xCal, "solvent end")) : null;
  const ignored = (["xElb", "xGlb", "yElb", "yGlb"] as const)
    .filter((k) => {
      const v = ap?.[k]?.trim();
      return !!v && Number(v) !== 0;
    })
    .map((k) => `-ap${k[0]}${k.slice(1).toUpperCase()}`);
  return { opts, solvent, ignored };
}

/** `rows` (`nRows` rows of `width` points) with X points `[a, b]` (1-based) set to 0, as `SET -c 0 -x1 a -xn b`. */
export function zeroBand(rows: Float32Array, width: number, band: [number, number]): Float32Array {
  const out = rows.slice();
  const lo = Math.max(1, band[0]) - 1;
  const hi = Math.min(width, band[1]);
  for (let r = 0; r * width < out.length; r++) {
    out.fill(0, r * width + lo, r * width + hi);
  }
  return out;
}

/** The line `basicFT` prints with the result (`nmrPrintf "Auto-Phase xP0: %.1f…" $xP0`). */
const RESULT_LINE = /^\s*nmrPrintf\s+"Auto-Phase xP0:/;

/**
 * The auto-phase block of an emitted `-xP0 Auto` script: everything up to
 * the line that prints the result. Run on its own it writes no file and
 * prints the P0 the whole script would use ("Auto (NMRPipe)").
 */
export function autoPhaseBlock(script: string): string {
  const lines = script.split("\n");
  const end = lines.findIndex((l) => RESULT_LINE.test(l));
  if (end < 0 || !lines.slice(0, end).some((l) => l.includes("basicAutoPhase.com"))) {
    throw new Error("The script has no auto-phase block (X P0 is not Auto)");
  }
  return `${lines.slice(0, end + 1).join("\n")}\n`;
}

/** The panel's text for a P0 found by auto-phase (nmrDraw shows one decimal: `-98.0`). */
export function autoP0Text(p0: number): string {
  return (Math.round(p0 * 10) / 10).toFixed(1);
}
