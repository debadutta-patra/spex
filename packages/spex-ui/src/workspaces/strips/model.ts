// Pure strip-browser model: .tab sorting, filtering, axis permutations, and
// `-pair` backbone-walk interleaving (`scroll.tcl` / `stripPlot.tcl`, P2-03).

import { NMRDRAW_NEGATIVE_RAMP, NMRDRAW_POSITIVE_RAMP, type StripSlotMeta } from "@spex/canvas";
import type { GdbCell, GdbTable } from "@spex/protocol";

export type AxisPermutation = "XY" | "XZ" | "YZ" | "XA" | "YA" | "ZA";

const PERM_AXES: Record<AxisPermutation, [number, number]> = {
  XY: [0, 1],
  XZ: [0, 2],
  YZ: [1, 2],
  XA: [0, 3],
  YA: [1, 3],
  ZA: [2, 3],
};

export function permutationAxes(perm: AxisPermutation): [number, number] {
  return PERM_AXES[perm];
}

export function availablePermutations(dims: number): AxisPermutation[] {
  if (dims >= 4) {
    return ["XZ", "YZ", "XY", "XA", "YA", "ZA"];
  }
  if (dims === 3) {
    return ["XZ", "YZ", "XY"];
  }
  return ["XY"];
}

export interface StripTableRow {
  rowIndex: number;
  id: number;
  ass: string;
  xPpm: number | null;
  yPpm: number | null;
  zPpm: number | null;
  aPpm: number | null;
  zAxis: number | null;
  cells: Record<string, GdbCell>;
}

function asNum(v: GdbCell | undefined): number | null {
  return typeof v === "number" && Number.isFinite(v) ? v : null;
}

export function extractStripRows(table: GdbTable | null): StripTableRow[] {
  if (!table) {
    return [];
  }
  const upperVars = table.vars.map((v) => v.toUpperCase());
  const idxOf = (name: string) => upperVars.indexOf(name);
  const cIdx = idxOf("INDEX");
  const cAss = idxOf("ASS");
  const cXp = idxOf("X_PPM");
  const cYp = idxOf("Y_PPM");
  const cZp = idxOf("Z_PPM");
  const cAp = idxOf("A_PPM");
  const cZa = idxOf("Z_AXIS");

  return table.rows.map((r, i) => {
    const cells: Record<string, GdbCell> = {};
    table.vars.forEach((v, col) => {
      cells[v] = r[col] ?? null;
    });
    const rawAss = cAss >= 0 ? r[cAss] : null;
    const ass = rawAss === null || rawAss === undefined || rawAss === "None" ? "" : String(rawAss);
    return {
      rowIndex: i,
      id: Math.round((cIdx >= 0 ? asNum(r[cIdx]) : null) ?? i + 1),
      ass,
      xPpm: cXp >= 0 ? asNum(r[cXp]) : null,
      yPpm: cYp >= 0 ? asNum(r[cYp]) : null,
      zPpm: cZp >= 0 ? asNum(r[cZp]) : null,
      aPpm: cAp >= 0 ? asNum(r[cAp]) : null,
      zAxis: cZa >= 0 ? asNum(r[cZa]) : null,
      cells,
    };
  });
}

export interface StripFilterSort {
  sortColumn: string;
  sortAsc: boolean;
  assFilter: string;
  rangeColumn: string;
  rangeMin: number | null;
  rangeMax: number | null;
}

export function filterAndSortStrips(
  rows: readonly StripTableRow[],
  opts: StripFilterSort,
): StripTableRow[] {
  const q = opts.assFilter.trim().toLowerCase();
  const filtered = rows.filter((r) => {
    if (q && !r.ass.toLowerCase().includes(q) && !String(r.id).includes(q)) {
      return false;
    }
    if (opts.rangeColumn && (opts.rangeMin !== null || opts.rangeMax !== null)) {
      const val = asNum(r.cells[opts.rangeColumn]);
      if (val === null) {
        return false;
      }
      if (opts.rangeMin !== null && val < opts.rangeMin) {
        return false;
      }
      if (opts.rangeMax !== null && val > opts.rangeMax) {
        return false;
      }
    }
    return true;
  });

  const col = opts.sortColumn;
  if (!col) {
    return filtered;
  }
  const dir = opts.sortAsc ? 1 : -1;
  return [...filtered].sort((a, b) => {
    const av = a.cells[col];
    const bv = b.cells[col];
    if (typeof av === "number" && typeof bv === "number") {
      return (av - bv) * dir;
    }
    const as = av === null || av === undefined ? "" : String(av);
    const bs = bv === null || bv === undefined ? "" : String(bv);
    return as.localeCompare(bs) * dir;
  });
}

export interface StripSlotEntry {
  meta: StripSlotMeta;
  row: StripTableRow;
  source: "primary" | "pair";
}

const PAIR_POS_RAMP = { hueStart: 120, hueEnd: 145, saturation: 0.85, value: 0.95 };
const PAIR_NEG_RAMP = { hueStart: 30, hueEnd: 45, saturation: 0.9, value: 0.95 };

/** Builds strip slots, interleaving `[primary, pair]` per peak row in `-pair` mode. */
export function buildStripSlots(
  rows: readonly StripTableRow[],
  opts: {
    pairMode: boolean;
    primaryTag: string;
    pairTag: string;
    perm: AxisPermutation;
    widthPpm: number;
  },
): StripSlotEntry[] {
  const out: StripSlotEntry[] = [];
  for (const row of rows) {
    const label = row.ass || `#${row.id}`;
    const zText =
      row.zPpm !== null
        ? `${row.zPpm.toFixed(2)}`
        : row.yPpm !== null
          ? `${row.yPpm.toFixed(1)}`
          : `r${row.rowIndex + 1}`;
    out.push({
      row,
      source: "primary",
      meta: {
        key: `p:${opts.perm}:${opts.widthPpm.toFixed(3)}:${row.rowIndex}`,
        label,
        subLabel: opts.pairMode ? `${opts.primaryTag} ${zText}` : zText,
        pairSlot: 0,
        positiveRamp: NMRDRAW_POSITIVE_RAMP,
        negativeRamp: NMRDRAW_NEGATIVE_RAMP,
      },
    });
    if (opts.pairMode) {
      out.push({
        row,
        source: "pair",
        meta: {
          key: `q:${opts.perm}:${opts.widthPpm.toFixed(3)}:${row.rowIndex}`,
          label,
          subLabel: `${opts.pairTag} ${zText}`,
          pairSlot: 1,
          positiveRamp: PAIR_POS_RAMP,
          negativeRamp: PAIR_NEG_RAMP,
        },
      });
    }
  }
  return out;
}

/** Parses common `scroll.tcl` / `stripPlot.tcl` option strings from Settings ▸ Strip Options. */
export function parseStripArgs(text: string): { widthPpm?: number; pair?: boolean } {
  const out: { widthPpm?: number; pair?: boolean } = {};
  const tokens = text.trim().split(/\s+/).filter(Boolean);
  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i];
    if (t === "-pair") {
      out.pair = true;
    } else if ((t === "-dx" || t === "-wx") && i + 1 < tokens.length) {
      const n = Number.parseFloat(tokens[i + 1]!);
      if (Number.isFinite(n) && n > 0) {
        out.widthPpm = n;
      }
      i++;
    }
  }
  return out;
}
