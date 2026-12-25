// Pure peak-table model, undo/redo history, and PeakLayer buffer projection (P2-01).
// Preserves REMARK, DATA, FORMAT, and unknown columns of existing `.tab` files.

import { PEAK_FLAG_NEGATIVE, PEAK_FLAG_SELECTED, pointToPpm } from "@spex/canvas";
import type { AxisMetadata, CenteredPeak, GdbCell, GdbTable, SpectrumMetadata } from "@spex/protocol";

import { hiddenAxes, planeIndices } from "../../../state/plane-axes";
import type { PlaneSelection } from "../../../state/store";

export interface PeakRow {
  rowIndex: number;
  id: number;
  xAxis: number;
  yAxis: number;
  zAxis: number | null;
  aAxis: number | null;
  xPpm: number;
  yPpm: number;
  zPpm: number | null;
  aPpm: number | null;
  height: number;
  ass: string;
}

export interface PeakSession {
  path: string | null;
  table: GdbTable | null;
  dirty: boolean;
  selectedRow: number;
  past: GdbTable[];
  future: GdbTable[];
  showPeaks: boolean;
  showLabels: boolean;
  externalConflict: boolean;
}

export function initialPeakSession(): PeakSession {
  return {
    path: null,
    table: null,
    dirty: false,
    selectedRow: -1,
    past: [],
    future: [],
    showPeaks: true,
    showLabels: true,
    externalConflict: false,
  };
}

function numCell(cell: GdbCell | undefined): number | null {
  return typeof cell === "number" && Number.isFinite(cell) ? cell : null;
}

function strCell(cell: GdbCell | undefined): string {
  if (cell === null || cell === undefined) {
    return "None";
  }
  return String(cell);
}

export function colIndex(table: GdbTable, name: string): number {
  return table.vars.findIndex((v) => v.toUpperCase() === name.toUpperCase());
}

/** Extracts displayable peak rows from any GDB `.tab` table. */
export function parsePeakRows(table: GdbTable | null, meta?: SpectrumMetadata | null): PeakRow[] {
  if (!table) {
    return [];
  }
  const cIdx = colIndex(table, "INDEX");
  const cXa = colIndex(table, "X_AXIS");
  const cYa = colIndex(table, "Y_AXIS");
  const cZa = colIndex(table, "Z_AXIS");
  const cAa = colIndex(table, "A_AXIS");
  const cXp = colIndex(table, "X_PPM");
  const cYp = colIndex(table, "Y_PPM");
  const cZp = colIndex(table, "Z_PPM");
  const cAp = colIndex(table, "A_PPM");
  const cH = colIndex(table, "HEIGHT");
  const cAss = colIndex(table, "ASS");

  const calX = meta?.axes[0];
  const calY = meta?.axes[1];

  const rows: PeakRow[] = [];
  for (let i = 0; i < table.rows.length; i++) {
    const r = table.rows[i]!;
    const xAxis = (cXa >= 0 ? numCell(r[cXa]) : null) ?? 1;
    const yAxis = (cYa >= 0 ? numCell(r[cYa]) : null) ?? 1;
    const zAxis = cZa >= 0 ? numCell(r[cZa]) : null;
    const aAxis = cAa >= 0 ? numCell(r[cAa]) : null;
    const xPpm =
      (cXp >= 0 ? numCell(r[cXp]) : null) ??
      (calX ? pointToPpm(xAxis - 1, calX) : 0);
    const yPpm =
      (cYp >= 0 ? numCell(r[cYp]) : null) ??
      (calY ? pointToPpm(yAxis - 1, calY) : 0);
    const ppmOf = (col: number, point: number | null, cal: AxisMetadata | undefined) =>
      (col >= 0 ? numCell(r[col]) : null) ?? (point !== null && cal ? pointToPpm(point - 1, cal) : null);
    const zPpm = ppmOf(cZp, zAxis, meta?.axes[2]);
    const aPpm = ppmOf(cAp, aAxis, meta?.axes[3]);
    const height = (cH >= 0 ? numCell(r[cH]) : null) ?? 1;
    const ass = cAss >= 0 ? strCell(r[cAss]) : "None";
    const id = Math.round((cIdx >= 0 ? numCell(r[cIdx]) : null) ?? i + 1);
    rows.push({
      rowIndex: i,
      id,
      xAxis,
      yAxis,
      zAxis,
      aAxis,
      xPpm,
      yPpm,
      zPpm,
      aPpm,
      height,
      ass,
    });
  }
  return rows;
}

/**
 * Projects peak rows onto the active plane's `PeakLayer` typed arrays: the
 * peaks within one point of the plane along every axis not shown, at their
 * positions on the two axes shown.
 */
export function peaksForPlane(
  rows: readonly PeakRow[],
  selectedRow: number,
  plane?: PlaneSelection & { dims: number },
): { xyPpm: Float32Array; flags: Uint8Array; labels: string[]; rowIndices: number[] } {
  const h = plane?.xAxis ?? 0;
  const v = plane?.yAxis ?? 1;
  const hidden = plane && plane.dims >= 3 ? hiddenAxes(plane, plane.dims) : [];
  const at = plane ? planeIndices(plane) : [];
  const ppmOn = (row: PeakRow, axis: number) => [row.xPpm, row.yPpm, row.zPpm, row.aPpm][axis] ?? null;
  const filtered: PeakRow[] = [];
  for (const row of rows) {
    const points = [row.xAxis, row.yAxis, row.zAxis, row.aAxis];
    if (hidden.some((axis) => points[axis] !== null && Math.abs(points[axis]! - 1 - at[axis]!) > 1.0)) {
      continue;
    }
    // Without a position on a plotted axis (a 2D table on an XZ plane) there is no place for it.
    if (ppmOn(row, h) === null || ppmOn(row, v) === null) {
      continue;
    }
    filtered.push(row);
  }
  const n = filtered.length;
  const xyPpm = new Float32Array(n * 2);
  const flags = new Uint8Array(n);
  const labels: string[] = new Array(n);
  const rowIndices: number[] = new Array(n);
  for (let i = 0; i < n; i++) {
    const r = filtered[i]!;
    xyPpm[i * 2] = ppmOn(r, h)!;
    xyPpm[i * 2 + 1] = ppmOn(r, v)!;
    let f = 0;
    if (r.height < 0) {
      f |= PEAK_FLAG_NEGATIVE;
    }
    if (r.rowIndex === selectedRow) {
      f |= PEAK_FLAG_SELECTED;
    }
    flags[i] = f;
    labels[i] = r.ass === "None" ? "" : r.ass;
    rowIndices[i] = r.rowIndex;
  }
  return { xyPpm, flags, labels, rowIndices };
}

/** Creates an empty canonical GDB peak table for `meta` when adding a peak with no loaded table. */
export function createEmptyPeakTable(meta: SpectrumMetadata): GdbTable {
  const dims = Math.max(1, Math.min(4, meta.dims));
  const axisNames = ["X_AXIS", "Y_AXIS", "Z_AXIS", "A_AXIS"];
  const data = meta.axes.slice(0, dims).map((ax, k) => {
    const hi = ax.obsMhz ? pointToPpm(0, ax) : 0;
    const lo = ax.obsMhz && ax.size > 0 ? pointToPpm(ax.size - 1, ax) : 0;
    return `DATA ${axisNames[k]} ${ax.label || axisNames[k]} 1 ${ax.size} ${hi.toFixed(3)}ppm ${lo.toFixed(3)}ppm`;
  });

  const vars: string[] = ["INDEX"];
  const formats: string[] = ["%5d"];
  const axCols = ["X_AXIS", "Y_AXIS", "Z_AXIS", "A_AXIS"].slice(0, dims);
  const dCols = ["DX", "DY", "DZ", "DA"].slice(0, dims);
  const ppmCols = ["X_PPM", "Y_PPM", "Z_PPM", "A_PPM"].slice(0, dims);
  const wCols = ["XW", "YW", "ZW", "AW"].slice(0, dims);
  const wHzCols = ["XW_HZ", "YW_HZ", "ZW_HZ", "AW_HZ"].slice(0, dims);
  for (const c of axCols) {
    vars.push(c);
    formats.push("%8.3f");
  }
  for (const c of dCols) {
    vars.push(c);
    formats.push("%6.3f");
  }
  for (const c of ppmCols) {
    vars.push(c);
    formats.push("%8.3f");
  }
  for (const c of wCols) {
    vars.push(c);
    formats.push("%7.3f");
  }
  for (const c of wHzCols) {
    vars.push(c);
    formats.push("%8.3f");
  }
  vars.push("HEIGHT", "DHEIGHT", "VOL", "TYPE", "ASS");
  formats.push("%+e", "%+e", "%+e", "%2d", "%s");

  return {
    remarks: ["REMARK Peak list generated by spex"],
    data,
    vars,
    formats,
    rows: [],
  };
}

function buildRowForTable(table: GdbTable, index: number, peak: CenteredPeak, ass: string): GdbCell[] {
  const map: Record<string, GdbCell> = {
    INDEX: index,
    X_AXIS: peak.axis[0] ?? 1,
    Y_AXIS: peak.axis[1] ?? 1,
    Z_AXIS: peak.axis[2] ?? 1,
    A_AXIS: peak.axis[3] ?? 1,
    DX: peak.delta[0] ?? 0,
    DY: peak.delta[1] ?? 0,
    DZ: peak.delta[2] ?? 0,
    DA: peak.delta[3] ?? 0,
    X_PPM: peak.ppm[0] ?? 0,
    Y_PPM: peak.ppm[1] ?? 0,
    Z_PPM: peak.ppm[2] ?? 0,
    A_PPM: peak.ppm[3] ?? 0,
    XW: peak.widthPts[0] ?? 0,
    YW: peak.widthPts[1] ?? 0,
    ZW: peak.widthPts[2] ?? 0,
    AW: peak.widthPts[3] ?? 0,
    XW_HZ: peak.widthHz[0] ?? 0,
    YW_HZ: peak.widthHz[1] ?? 0,
    ZW_HZ: peak.widthHz[2] ?? 0,
    AW_HZ: peak.widthHz[3] ?? 0,
    HEIGHT: peak.height,
    DHEIGHT: peak.dheight,
    VOL: peak.volume,
    TYPE: 1,
    ASS: ass.trim() ? ass.trim() : null,
  };
  return table.vars.map((v, col) => {
    const key = v.toUpperCase();
    if (key in map) {
      return map[key]!;
    }
    const fmt = table.formats[col] ?? "%s";
    if (fmt.endsWith("s")) {
      return null;
    }
    return 0;
  });
}

function cloneTable(t: GdbTable): GdbTable {
  return {
    remarks: [...(t.remarks ?? [])],
    data: [...(t.data ?? [])],
    vars: [...t.vars],
    formats: [...t.formats],
    rows: t.rows.map((r) => [...r]),
  };
}

function nextIndex(table: GdbTable): number {
  const cIdx = colIndex(table, "INDEX");
  if (cIdx < 0) {
    return table.rows.length + 1;
  }
  let max = 0;
  for (const r of table.rows) {
    const v = numCell(r[cIdx]);
    if (v !== null && v > max) {
      max = v;
    }
  }
  return Math.floor(max) + 1;
}

export function addPeakToTable(table: GdbTable, peak: CenteredPeak, ass = ""): GdbTable {
  const next = cloneTable(table);
  next.rows.push(buildRowForTable(next, nextIndex(next), peak, ass));
  return next;
}

export function movePeakInTable(table: GdbTable, rowIndex: number, peak: CenteredPeak): GdbTable {
  if (rowIndex < 0 || rowIndex >= table.rows.length) {
    return table;
  }
  const next = cloneTable(table);
  const existing = next.rows[rowIndex]!;
  const updates: Record<string, GdbCell> = {
    X_AXIS: peak.axis[0] ?? 1,
    Y_AXIS: peak.axis[1] ?? 1,
    Z_AXIS: peak.axis[2] ?? 1,
    A_AXIS: peak.axis[3] ?? 1,
    DX: peak.delta[0] ?? 0,
    DY: peak.delta[1] ?? 0,
    DZ: peak.delta[2] ?? 0,
    DA: peak.delta[3] ?? 0,
    X_PPM: peak.ppm[0] ?? 0,
    Y_PPM: peak.ppm[1] ?? 0,
    Z_PPM: peak.ppm[2] ?? 0,
    A_PPM: peak.ppm[3] ?? 0,
    XW: peak.widthPts[0] ?? 0,
    YW: peak.widthPts[1] ?? 0,
    ZW: peak.widthPts[2] ?? 0,
    AW: peak.widthPts[3] ?? 0,
    XW_HZ: peak.widthHz[0] ?? 0,
    YW_HZ: peak.widthHz[1] ?? 0,
    ZW_HZ: peak.widthHz[2] ?? 0,
    AW_HZ: peak.widthHz[3] ?? 0,
    HEIGHT: peak.height,
    DHEIGHT: peak.dheight,
    VOL: peak.volume,
  };
  next.rows[rowIndex] = next.vars.map((v, i) => {
    const key = v.toUpperCase();
    return key in updates ? updates[key]! : (existing[i] ?? null);
  });
  return next;
}

export function deletePeakFromTable(table: GdbTable, rowIndex: number): GdbTable {
  if (rowIndex < 0 || rowIndex >= table.rows.length) {
    return table;
  }
  const next = cloneTable(table);
  next.rows.splice(rowIndex, 1);
  return next;
}

export function relabelPeakInTable(table: GdbTable, rowIndex: number, ass: string): GdbTable {
  if (rowIndex < 0 || rowIndex >= table.rows.length) {
    return table;
  }
  const cAss = colIndex(table, "ASS");
  if (cAss < 0) {
    return table;
  }
  const next = cloneTable(table);
  const trimmed = ass.trim();
  next.rows[rowIndex]![cAss] = !trimmed || trimmed === "None" ? null : trimmed;
  return next;
}

const MAX_UNDO = 64;

export function commitPeakEdit(session: PeakSession, nextTable: GdbTable, selectedRow = session.selectedRow): PeakSession {
  const past = session.table ? [...session.past, session.table].slice(-MAX_UNDO) : session.past;
  return {
    ...session,
    table: nextTable,
    dirty: true,
    selectedRow: Math.min(selectedRow, nextTable.rows.length - 1),
    past,
    future: [],
    externalConflict: false,
  };
}

export function undoPeaks(session: PeakSession): PeakSession {
  if (session.past.length === 0 || !session.table) {
    return session;
  }
  const prev = session.past[session.past.length - 1]!;
  return {
    ...session,
    table: prev,
    dirty: true,
    selectedRow: Math.min(session.selectedRow, prev.rows.length - 1),
    past: session.past.slice(0, -1),
    future: [session.table, ...session.future].slice(0, MAX_UNDO),
  };
}

export function redoPeaks(session: PeakSession): PeakSession {
  if (session.future.length === 0 || !session.table) {
    return session;
  }
  const next = session.future[0]!;
  return {
    ...session,
    table: next,
    dirty: true,
    selectedRow: Math.min(session.selectedRow, next.rows.length - 1),
    past: [...session.past, session.table].slice(-MAX_UNDO),
    future: session.future.slice(1),
  };
}
