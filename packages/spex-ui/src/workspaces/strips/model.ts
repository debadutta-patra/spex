// Pure strip-browser model: .tab sorting, filtering, axis permutations, the
// two views of each peak side by side, and interleaving with a second spectrum
// (`scroll.tcl` / `stripPlot.tcl`, P2-03).

import { pointToPpm, ppmToPoint, type StripCenter, type StripSlotMeta } from "@spex/canvas";
import type { AxisMetadata, GdbCell, GdbTable, SpectrumMetadata } from "@spex/protocol";

/** Horizontal axis, then the one that runs up the strip. */
export type AxisPermutation = "XY" | "XZ" | "YZ" | "ZY" | "XA" | "YA" | "ZA";
/** One view of each peak, or both of a 3D's side by side: its root axes against the third. */
export type StripAxes = AxisPermutation | "XZ+YZ" | "XY+ZY";

const PERM_AXES: Record<AxisPermutation, [number, number]> = {
  XY: [0, 1],
  XZ: [0, 2],
  YZ: [1, 2],
  ZY: [2, 1],
  XA: [0, 3],
  YA: [1, 3],
  ZA: [2, 3],
};

export function permutationAxes(perm: AxisPermutation): [number, number] {
  return PERM_AXES[perm];
}

export function stripPermutations(axes: StripAxes): AxisPermutation[] {
  return axes.split("+") as AxisPermutation[];
}

/** The axis that runs up the strips. */
export function verticalAxis(axes: StripAxes): number {
  return permutationAxes(stripPermutations(axes)[0]!)[1];
}

export function availableStripAxes(dims: number): StripAxes[] {
  if (dims >= 4) {
    return ["XZ", "YZ", "XY", "XA", "YA", "ZA"];
  }
  if (dims === 3) {
    return ["XZ+YZ", "XY+ZY", "XZ", "YZ", "XY", "ZY"];
  }
  return ["XY"];
}

type Axis = Pick<AxisMetadata, "label" | "size" | "swHz" | "origHz" | "obsMhz">;
type Nucleus = "1H" | "13C" | "15N" | "other";

/** By frequency, not by name, which can be anything. The highest one is a proton's. */
function nucleus(axis: Axis | undefined, axes: readonly Axis[]): Nucleus {
  const ratio = Math.abs(axis?.obsMhz ?? 0) / Math.max(1e-9, ...axes.map((a) => Math.abs(a.obsMhz)));
  return ratio > 0.9 ? "1H" : ratio > 0.24 && ratio < 0.26 ? "13C" : ratio > 0.1 && ratio < 0.103 ? "15N" : "other";
}

/**
 * The axes a spectrum's strips open with. A strip's root is the directly
 * detected proton and the nucleus it is bound to (15N, else 13C); the third
 * axis, such as a NOESY's second proton, runs up the strip.
 */
export function defaultStripAxes(meta: Pick<SpectrumMetadata, "dims" | "axes">): StripAxes {
  if (meta.dims !== 3) {
    return availableStripAxes(meta.dims)[0]!;
  }
  const [y, z] = [nucleus(meta.axes[1], meta.axes), nucleus(meta.axes[2], meta.axes)];
  const zIsRoot = (y === "1H" && z !== "1H") || (z === "15N" && y !== "15N");
  return zIsRoot ? "XY+ZY" : "XZ+YZ";
}

/** The projection of a 3D with the root peaks of strips along `axes`, and its axes' names for the user. */
export function rootPair(meta: Pick<SpectrumMetadata, "axes">, axes: StripAxes): { pair: "XY" | "XZ"; names: string } {
  const other = verticalAxis(axes) === 1 ? 2 : 1;
  return { pair: other === 1 ? "XY" : "XZ", names: `${axisName(meta.axes, 0)}/${axisName(meta.axes, other)}` };
}

export function axisName(axes: readonly Axis[], axis: number): string {
  return axes[axis]?.label || "XYZA"[axis]!;
}

/**
 * Strip width in ppm: scroll.tcl's (0.12 to each side for protons, 0.8 for
 * others), but no fewer than nine points, or nothing of a peak's shape is seen
 * along a coarse 15N axis.
 */
export function defaultStripWidth(axis: Axis | undefined, axes: readonly Axis[]): number {
  if (!axis || !axis.obsMhz || !axis.swHz) {
    return 9;
  }
  const point = Math.abs(axis.swHz / axis.size / axis.obsMhz);
  const width = Math.max(nucleus(axis, axes) === "1H" ? 0.24 : 1.6, Math.min(9, axis.size) * point);
  return Number(width.toFixed(2));
}

/** The table's columns for the spectrum's axes, where they are not the ones of the same name. */
export interface RootColumns {
  zColumn?: string;
}

/**
 * A 2D table's Y is the strips' second root axis: the spectrum's Z when its Y
 * runs up the strips (nmrDraw's `hn.proj.tab` from an XZ projection).
 */
export function rootColumns(table: GdbTable | null, dims: number, axes: StripAxes): RootColumns {
  const has = (name: string) => !!table?.vars.includes(name);
  if (dims !== 3 || verticalAxis(axes) !== 1 || has("Z_PPM") || has("Z_AXIS")) {
    return {};
  }
  return has("Y_PPM") ? { zColumn: "Y_PPM" } : has("Y_AXIS") ? { zColumn: "Y_AXIS" } : {};
}

/** A row's 0-based point on `axis`, as the backend finds it (`row_point_for_axis` in `strips.rs`); null when the table has none. */
export function rowPoint(row: Pick<StripTableRow, "cells">, axis: number, axes: readonly Axis[], columns: RootColumns = {}): number | null {
  const cal = axes[axis];
  if (!cal) {
    return null;
  }
  const letter = "XYZA"[axis]!;
  const named = axis === 2 ? columns.zColumn : undefined;
  if (named) {
    const v = asNum(row.cells[named]);
    if (v !== null) {
      return named.endsWith("AXIS") ? v - 1 : ppmToPoint(v, cal);
    }
  }
  const ppm = asNum(row.cells[`${letter}_PPM`]);
  if (ppm !== null && cal.obsMhz && cal.swHz) {
    return ppmToPoint(ppm, cal);
  }
  const point = asNum(row.cells[`${letter}_AXIS`]);
  return point === null ? null : point - 1;
}

function positionText(point: number, axis: Axis, axes: readonly Axis[]): string {
  if (!axis.obsMhz || !axis.swHz) {
    return String(Math.round(point) + 1);
  }
  return pointToPpm(point, axis).toFixed(nucleus(axis, axes) === "1H" ? 3 : 1);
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

/** One view of each peak: a pair of axes and the strip's width. */
export interface StripView {
  xAxis: number;
  yAxis: number;
  widthPpm: number;
}

export interface StripSlotEntry {
  meta: StripSlotMeta;
  row: StripTableRow;
  source: "primary" | "pair";
  view: StripView;
}

/** The strips in order: for each peak its views, each with the second spectrum's strip beside it. */
export function buildStripSlots(
  rows: readonly StripTableRow[],
  opts: {
    views: readonly StripView[];
    axes: readonly Axis[];
    columns?: RootColumns;
    /** The second spectrum's axes and the names over the strips; null without one. */
    pair: { axes: readonly Axis[]; primaryTag: string; pairTag: string } | null;
    /** Tells the strips of one loaded table from those of the next. */
    generation?: number;
  },
): StripSlotEntry[] {
  const out: StripSlotEntry[] = [];
  const both = opts.views.length > 1;
  for (const row of rows) {
    const label = row.ass || `#${row.id}`;
    for (const view of opts.views) {
      const slot = (source: "primary" | "pair", axes: readonly Axis[], tag: string) => {
        const axis = axes[view.xAxis];
        const point = rowPoint(row, view.xAxis, axes, opts.columns);
        // Where the strip lies on the axes that are not drawn. With both views each one prints the other's.
        const hidden = axes.flatMap((a, k) => {
          const at = k === view.xAxis || k === view.yAxis || both ? null : rowPoint(row, k, axes, opts.columns);
          return at === null ? [] : [`${axisName(axes, k)} ${positionText(at, a, axes)}`];
        });
        const center: StripCenter | null =
          axis && point !== null ? { text: positionText(point, axis, axes), axis: axisName(axes, view.xAxis), point, size: axis.size } : null;
        out.push({
          row,
          source,
          view,
          meta: {
            key: `${source}:${opts.generation ?? 0}:${view.xAxis}${view.yAxis}:${view.widthPpm.toFixed(3)}:${row.rowIndex}`,
            label,
            subLabel: [tag, ...hidden].filter(Boolean).join(" "),
            pairSlot: source === "pair" ? 1 : 0,
            ...(both ? { group: String(row.rowIndex) } : {}),
            ...(center ? { center } : {}),
          },
        });
      };
      slot("primary", opts.axes, opts.pair?.primaryTag ?? "");
      if (opts.pair) {
        slot("pair", opts.pair.axes, opts.pair.pairTag);
      }
    }
  }
  return out;
}

export interface StripArgs {
  /** Full widths in ppm along the first and the second root axis. */
  widthPpm?: number;
  secondWidthPpm?: number;
  /** Which views: both of a 3D's (scroll.tcl's `-pair`), or one. */
  views?: "both" | "first" | "second";
}

/**
 * The options of `scroll.tcl` that spex knows, from Settings ▸ Strip Options:
 * `-pair`, `-view1`, `-view2`, and `-xw` and `-yw`, which are to each side.
 * `-dx` and `-wx` are spex's own: the full width of the first view.
 */
export function parseStripArgs(text: string): StripArgs {
  const out: StripArgs = {};
  const seen = { first: false, second: false };
  const tokens = text.trim().split(/\s+/).filter(Boolean);
  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i];
    if (t === "-pair" || t === "-view1" || t === "-view2") {
      seen.first ||= t !== "-view2";
      seen.second ||= t !== "-view1";
    } else if ((t === "-xw" || t === "-yw") && i + 1 < tokens.length) {
      const value = /^(\d*\.?\d+)(?:ppm)?$/i.exec(tokens[++i]!);
      const width = value ? 2 * Number(value[1]) : 0;
      if (width > 0) {
        out[t === "-xw" ? "widthPpm" : "secondWidthPpm"] = width;
      }
    } else if ((t === "-dx" || t === "-wx") && i + 1 < tokens.length) {
      const width = Number.parseFloat(tokens[++i]!);
      if (Number.isFinite(width) && width > 0) {
        out.widthPpm = width;
      }
    }
  }
  if (seen.first || seen.second) {
    out.views = seen.first && seen.second ? "both" : seen.first ? "first" : "second";
  }
  return out;
}
