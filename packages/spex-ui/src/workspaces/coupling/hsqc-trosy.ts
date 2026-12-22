// The table of the HSQC/TROSY view: which peaks each residue uses, changed by
// hand where the automatic match is wrong, and the couplings that follow.

import type { HsqcTrosyResult, HsqcTrosyRow, HsqcTrosySplitting, PeakCoord } from "@spex/dsp-wasm";
import type { GdbTable } from "@spex/protocol";

export type SampleName = "isotropic" | "aligned";
export type SpectrumName = "hsqc" | "trosy";
export type Peaks = Record<SampleName, Record<SpectrumName, PeakCoord[]>>;

/** The peaks one residue uses in one sample. */
export interface Partners {
  hsqc: PeakCoord | null;
  trosy: PeakCoord | null;
  jHz: number | null;
  djHz: number | null;
  uncertain: boolean;
  manual: boolean;
}

export interface CouplingRow {
  id: number;
  assignment: string;
  isotropic: Partners;
  aligned: Partners;
  rdcHz: number | null;
  drdcHz: number | null;
}

const NONE: Partners = { hsqc: null, trosy: null, jHz: null, djHz: null, uncertain: false, manual: false };

function withRdc(row: Omit<CouplingRow, "rdcHz" | "drdcHz">): CouplingRow {
  const { isotropic: i, aligned: a } = row;
  const rdcHz = i.jHz !== null && a.jHz !== null ? a.jHz - i.jHz : null;
  // Tables without DY have no errors to give.
  const drdcHz = rdcHz !== null && i.djHz && a.djHz ? Math.hypot(i.djHz, a.djHz) : null;
  return { ...row, rdcHz, drdcHz };
}

function partners(s: HsqcTrosySplitting | null | undefined, peaks: Record<SpectrumName, PeakCoord[]>): Partners {
  if (!s) {
    return NONE;
  }
  return {
    // Indices can repeat in a hand-made table; the position tells them apart.
    hsqc: peaks.hsqc.find((p) => p.index === s.hsqcIndex && p.yPpm === s.hsqcYPpm) ?? null,
    trosy: peaks.trosy.find((p) => p.index === s.trosyIndex && p.yPpm === s.trosyYPpm) ?? null,
    jHz: s.jHz,
    djHz: s.djHz > 0 ? s.djHz : null,
    uncertain: s.uncertain,
    manual: false,
  };
}

export function toRows(rows: HsqcTrosyRow[], peaks: Peaks): CouplingRow[] {
  return rows.map((r) =>
    withRdc({
      id: r.id,
      assignment: r.assignment,
      isotropic: partners(r.isotropic, peaks.isotropic),
      aligned: partners(r.aligned, peaks.aligned),
    }),
  );
}

/** `row` with one peak chosen by hand (null for none). */
export function choosePeak(
  row: CouplingRow,
  sample: SampleName,
  spectrum: SpectrumName,
  peak: PeakCoord | null,
  yObsMhz: number,
  yWay: number,
): CouplingRow {
  const next: Partners = { ...row[sample], [spectrum]: peak, manual: true, uncertain: false, jHz: null, djHz: null };
  if (next.hsqc && next.trosy) {
    next.jHz = 2 * yWay * (next.trosy.yPpm - next.hsqc.yPpm) * yObsMhz;
    next.djHz = 2 * Math.hypot(next.hsqc.yErrPpm ?? 0, next.trosy.yErrPpm ?? 0) * yObsMhz || null;
  }
  return withRdc({ ...row, [sample]: next });
}

/** Peaks worth offering around `at`, nearest first, always with the chosen one. */
export function nearby(peaks: PeakCoord[], at: [number, number], chosen: PeakCoord | null): PeakCoord[] {
  const far = (p: PeakCoord) => Math.hypot((p.xPpm - at[0]) / 0.12, (p.yPpm - at[1]) / 0.8);
  return peaks
    .filter((p) => p === chosen || far(p) <= 1)
    .sort((a, b) => far(a) - far(b))
    .slice(0, 15);
}

/** Where the peak of `row` should be, for choosing it by hand. */
export function expectedAt(
  row: CouplingRow,
  sample: SampleName,
  spectrum: SpectrumName,
  reference: PeakCoord | undefined,
  result: Pick<HsqcTrosyResult, "isotropicShift" | "alignedShift" | "xWay" | "yWay">,
  obsMhz: [number, number],
  jHz: number,
): [number, number] {
  const shift = (sample === "aligned" ? result.alignedShift : result.isotropicShift) ?? [0, 0];
  const hsqc = row[sample].hsqc;
  const at: [number, number] = hsqc
    ? [hsqc.xPpm, hsqc.yPpm]
    : [(reference?.xPpm ?? 0) + shift[0], (reference?.yPpm ?? 0) + shift[1]];
  if (spectrum === "trosy") {
    at[0] += (result.xWay * 0.5 * jHz) / obsMhz[0];
    at[1] += (result.yWay * 0.5 * jHz) / obsMhz[1];
  }
  return at;
}

export function toGdb(rows: CouplingRow[]): GdbTable {
  return {
    vars: ["INDEX", "ASS", "X_PPM", "Y_PPM", "J", "DJ", "J_ALN", "DJ_ALN", "RDC", "DRDC", "UNCERTAIN"],
    formats: ["%5d", "%-10s", "%8.3f", "%8.3f", "%8.3f", "%7.3f", "%8.3f", "%7.3f", "%8.3f", "%7.3f", "%1d"],
    remarks: [
      "REMARK Exported by spex CouplingWorkspace: J from HSQC and TROSY",
      "REMARK RDC = J_ALN - J, both as sizes of the splitting",
    ],
    data: [],
    rows: rows.map((r) => {
      const at = r.isotropic.hsqc ?? r.aligned.hsqc;
      return [
        r.id,
        r.assignment,
        at?.xPpm ?? null,
        at?.yPpm ?? null,
        r.isotropic.jHz,
        r.isotropic.djHz,
        r.aligned.jHz,
        r.aligned.djHz,
        r.rdcHz,
        r.drdcHz,
        r.isotropic.uncertain || r.aligned.uncertain ? 1 : 0,
      ];
    }),
  };
}
