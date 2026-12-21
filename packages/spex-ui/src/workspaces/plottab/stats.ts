// Column typing, parsing, and summary statistics for GDB `.tab` tables (P3-01).

import type { GdbCell, GdbTable } from "@spex/protocol";

export type GdbColumnKind = "int" | "float" | "string";

export interface ColumnSummaryStats {
  column: string;
  /** Number of finite numeric cells included in the statistics. */
  count: number;
  /** Number of skipped cells (null, "None", NaN, or non-numeric strings). */
  missingCount: number;
  mean: number | null;
  /** Sample standard deviation (N - 1 denominator; 0 when count === 1; null when count === 0). */
  sd: number | null;
  min: number | null;
  max: number | null;
  median: number | null;
  /** Raw median absolute deviation: median(|x_i - median(x)|). */
  mad: number | null;
  /** Scaled MAD (1.4826 * mad), consistent with Gaussian standard deviation. */
  madSigma: number | null;
}

/** Infers the cell data kind from a printf `FORMAT` specifier (e.g. `%5d`, `%+12.4e`, `%-10s`). */
export function inferColumnKind(format: string | undefined): GdbColumnKind {
  if (!format) {
    return "string";
  }
  const m = format.trim().match(/([diuoxXfFeEgGs])$/);
  const conv = m?.[1];
  if (conv === "d" || conv === "i" || conv === "u" || conv === "o" || conv === "x" || conv === "X") {
    return "int";
  }
  if (conv === "f" || conv === "F" || conv === "e" || conv === "E" || conv === "g" || conv === "G") {
    return "float";
  }
  return "string";
}

/** Converts a GDB table cell to a finite number, or `NaN` for missing/non-numeric values. */
export function cellToNumber(cell: GdbCell | undefined): number {
  if (cell === null || cell === undefined) {
    return Number.NaN;
  }
  if (typeof cell === "number") {
    return Number.isFinite(cell) ? cell : Number.NaN;
  }
  const trimmed = cell.trim();
  if (trimmed === "" || trimmed.toLowerCase() === "none" || trimmed.toLowerCase() === "nan") {
    return Number.NaN;
  }
  const v = Number(trimmed);
  return Number.isFinite(v) ? v : Number.NaN;
}

/** Formats a GDB cell for display in `GdbGrid`. */
export function formatGdbCell(cell: GdbCell | undefined, kind: GdbColumnKind): string {
  if (cell === null || cell === undefined) {
    return "None";
  }
  if (typeof cell === "number") {
    if (!Number.isFinite(cell)) {
      return "NaN";
    }
    if (kind === "int") {
      return String(Math.round(cell));
    }
    const abs = Math.abs(cell);
    if (abs !== 0 && (abs >= 1e5 || abs < 1e-3)) {
      return cell.toExponential(4);
    }
    return Number(cell.toFixed(4)).toString();
  }
  return cell;
}

/** Parses user text input into a typed `GdbCell` according to the column's `FORMAT` kind. */
export function parseGdbCellInput(raw: string, kind: GdbColumnKind): { ok: true; value: GdbCell } | { ok: false; error: string } {
  const trimmed = raw.trim();
  if (trimmed === "" || trimmed === "None") {
    return { ok: true, value: null };
  }
  if (kind === "int") {
    if (!/^[+-]?\d+$/.test(trimmed)) {
      return { ok: false, error: "Expected integer or None" };
    }
    const n = Number.parseInt(trimmed, 10);
    if (!Number.isSafeInteger(n)) {
      return { ok: false, error: "Integer out of range" };
    }
    return { ok: true, value: n };
  }
  if (kind === "float") {
    const n = Number(trimmed);
    if (!Number.isFinite(n)) {
      return { ok: false, error: "Expected finite number or None" };
    }
    return { ok: true, value: n };
  }
  return { ok: true, value: trimmed };
}

function medianSorted(sorted: readonly number[]): number {
  const n = sorted.length;
  const mid = n >> 1;
  if (n % 2 === 1) {
    return sorted[mid]!;
  }
  return (sorted[mid - 1]! + sorted[mid]!) / 2;
}

/**
 * Computes summary statistics (count, mean, sample SD, min, max, median, MAD)
 * for one column of `table`. When `selectedRows` is provided and non-empty,
 * only those 0-based row indices are aggregated.
 */
export function computeColumnStats(
  table: GdbTable,
  colIndex: number,
  selectedRows?: ReadonlySet<number>,
): ColumnSummaryStats {
  const column = table.vars[colIndex] ?? `col_${colIndex}`;
  const useSelection = selectedRows !== undefined && selectedRows.size > 0;
  const values: number[] = [];
  let missingCount = 0;

  for (let r = 0; r < table.rows.length; r++) {
    if (useSelection && !selectedRows.has(r)) {
      continue;
    }
    const v = cellToNumber(table.rows[r]?.[colIndex]);
    if (Number.isFinite(v)) {
      values.push(v);
    } else {
      missingCount++;
    }
  }

  const count = values.length;
  if (count === 0) {
    return {
      column,
      count: 0,
      missingCount,
      mean: null,
      sd: null,
      min: null,
      max: null,
      median: null,
      mad: null,
      madSigma: null,
    };
  }

  const sorted = [...values].sort((a, b) => a - b);
  const min = sorted[0]!;
  const max = sorted[count - 1]!;
  const mean = values.reduce((acc, v) => acc + v, 0) / count;
  const sd =
    count === 1
      ? 0
      : Math.sqrt(values.reduce((acc, v) => acc + (v - mean) * (v - mean), 0) / (count - 1));
  const median = medianSorted(sorted);
  const absDevs = sorted.map((v) => Math.abs(v - median)).sort((a, b) => a - b);
  const mad = medianSorted(absDevs);
  const madSigma = 1.4826 * mad;

  return { column, count, missingCount, mean, sd, min, max, median, mad, madSigma };
}

/** Extracts a `Float32Array` column from `table`, using `NaN` for missing/non-numeric entries. */
export function extractFloat32Column(table: GdbTable, colIndex: number): Float32Array {
  const out = new Float32Array(table.rows.length);
  for (let r = 0; r < table.rows.length; r++) {
    out[r] = cellToNumber(table.rows[r]?.[colIndex]);
  }
  return out;
}

/** Finds a matching error column name for a Y column (e.g. `INTENSITY_G12` -> `DINT_G12`, `HEIGHT` -> `DHEIGHT`). */
export function guessErrorColumn(vars: readonly string[], yCol: string): string | null {
  const candidates = [`D${yCol}`, `ERR_${yCol}`, `${yCol}_ERR`];
  const m = yCol.match(/^INTENSITY_(.+)$/i);
  if (m?.[1]) {
    candidates.unshift(`DINT_${m[1]}`);
  }
  for (const cand of candidates) {
    const found = vars.find((v) => v.toLowerCase() === cand.toLowerCase());
    if (found) {
      return found;
    }
  }
  return null;
}
