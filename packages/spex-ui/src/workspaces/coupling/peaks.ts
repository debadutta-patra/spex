// Peak tables as the coupling workflows use them.

import type { IpapPair, PeakCoord } from "@spex/dsp-wasm";
import type { AxisMetadata, GdbTable } from "@spex/protocol";

import { cellNumber } from "../quant/quant-job";

export const messageOf = (err: unknown) => (err instanceof Error ? err.message : String(err));

/** "None" is NMRPipe's word for no assignment. */
export const isAssigned = (assignment: string) => assignment !== "" && assignment !== "None";

export function gdbToPeaks(table: GdbTable, yAxis?: AxisMetadata): PeakCoord[] {
  for (const name of ["X_PPM", "Y_PPM"]) {
    if (!table.vars.includes(name)) {
      throw new Error(`The peak table has no ${name} column`);
    }
  }
  const assCol = table.vars.indexOf("ASS");
  const ppmPerPoint = yAxis && yAxis.obsMhz > 0 ? yAxis.swHz / yAxis.size / yAxis.obsMhz : 0;
  return table.rows.map((row, i) => ({
    index: cellNumber(table, i, "INDEX", i + 1),
    assignment: String(row[assCol] ?? "None"),
    xPpm: cellNumber(table, i, "X_PPM"),
    yPpm: cellNumber(table, i, "Y_PPM"),
    // 0: not known.
    height: cellNumber(table, i, "HEIGHT", 0),
    yErrPpm: cellNumber(table, i, "DY") * ppmPerPoint,
  }));
}

/** Height of the tenth strongest peak (of the middle one in a short list): strong, and not one odd peak's. */
export function strongHeight(peaks: PeakCoord[]): number {
  const heights = peaks.map((p) => Math.abs(p.height)).sort((a, b) => b - a);
  return heights[Math.min(9, heights.length >> 1)] ?? 0;
}

/** Leaves out the peaks under `percent` of the tenth strongest: the picker goes down to the noise. */
export function withoutWeak(peaks: PeakCoord[], percent: number): PeakCoord[] {
  const least = (strongHeight(peaks) * percent) / 100;
  return peaks.filter((p) => Math.abs(p.height) >= least);
}

export function parsePercent(text: string): number {
  const percent = Number(text);
  if (!(percent >= 0 && percent <= 100)) {
    throw new Error("Give the weakest peak as a percentage from 0 to 100");
  }
  return percent;
}

export function parseJRange(jMin: string, jMax: string, maxRdc: string): { jMinHz: number; jMaxHz: number; maxRdcHz: number } {
  const range = { jMinHz: Number(jMin), jMaxHz: Number(jMax), maxRdcHz: Number(maxRdc) };
  if (!(range.jMinHz >= 0 && range.jMaxHz > range.jMinHz)) {
    throw new Error("Give the J range as two numbers, low then high");
  }
  if (!(range.maxRdcHz >= 0)) {
    throw new Error("Give the largest RDC as a number of Hz");
  }
  return range;
}

/** The assignments that name exactly one pair, with that pair. */
export function byAssignment(pairs: IpapPair[], peaks: PeakCoord[]): Map<string, IpapPair> {
  const real = new Set(peaks.map((p) => p.assignment).filter(isAssigned));
  const out = new Map<string, IpapPair>();
  const seen = new Set<string>();
  for (const p of pairs) {
    if (seen.has(p.assignment) || !real.has(p.assignment)) {
      out.delete(p.assignment);
    } else {
      out.set(p.assignment, p);
    }
    seen.add(p.assignment);
  }
  return out;
}

/** "a, b, c and 4 more" */
export function shortList(names: string[], most = 6): string {
  return names.length > most ? `${names.slice(0, most).join(", ")} and ${names.length - most} more` : names.join(", ");
}
