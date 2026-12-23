// GdbGrid: virtualized, typed NMRPipe `.tab` table editor (P3-01).
//
// Supports column sorting, text filtering, two-way row selection (linked with
// XYPlot brush), and column-type-aware inline cell editing.

import type { GdbCell, GdbTable } from "@spex/protocol";
import { type CSSProperties, useMemo, useRef, useState } from "react";

import { color, font, radius, space } from "../../shell/tokens";
import { cellToNumber, formatGdbCell, type GdbColumnKind, inferColumnKind, parseGdbCellInput } from "./stats";

export interface GdbGridProps {
  table: GdbTable;
  selectedRows: ReadonlySet<number>;
  onSelectionChange(next: Set<number>): void;
  onEditCell(rowIndex: number, colIndex: number, value: GdbCell): void;
}

type SortDir = "asc" | "desc";

const ROW_HEIGHT = 28;
const OVERSCAN = 8;

export function GdbGrid({ table, selectedRows, onSelectionChange, onEditCell }: GdbGridProps) {
  const [filterText, setFilterText] = useState("");
  const [sortCol, setSortCol] = useState<number | null>(null);
  const [sortDir, setSortDir] = useState<SortDir>("asc");
  const [scrollTop, setScrollTop] = useState(0);
  const [viewportHeight, setViewportHeight] = useState(260);
  const [editing, setEditing] = useState<{ row: number; col: number; draft: string; error: string | null } | null>(null);
  const lastClickedRef = useRef<number | null>(null);

  const colKinds = useMemo<GdbColumnKind[]>(
    () => table.vars.map((_, idx) => inferColumnKind(table.formats[idx])),
    [table.vars, table.formats],
  );

  // Build filtered and sorted list of source row indices (0..table.rows.length - 1).
  const visibleRowIndices = useMemo(() => {
    const query = filterText.trim().toLowerCase();
    const indices: number[] = [];
    for (let r = 0; r < table.rows.length; r++) {
      const row = table.rows[r]!;
      if (query) {
        let matched = false;
        for (let c = 0; c < row.length; c++) {
          const text = formatGdbCell(row[c], colKinds[c] ?? "string").toLowerCase();
          if (text.includes(query)) {
            matched = true;
            break;
          }
        }
        if (!matched) {
          continue;
        }
      }
      indices.push(r);
    }

    if (sortCol !== null) {
      const kind = colKinds[sortCol] ?? "string";
      const mult = sortDir === "asc" ? 1 : -1;
      indices.sort((a, b) => {
        const ca = table.rows[a]?.[sortCol];
        const cb = table.rows[b]?.[sortCol];
        if (kind === "int" || kind === "float") {
          const na = cellToNumber(ca);
          const nb = cellToNumber(cb);
          const aNan = Number.isNaN(na);
          const bNan = Number.isNaN(nb);
          if (aNan && bNan) return a - b;
          if (aNan) return 1;
          if (bNan) return -1;
          return (na - nb) * mult || a - b;
        }
        const sa = formatGdbCell(ca, kind);
        const sb = formatGdbCell(cb, kind);
        return sa.localeCompare(sb) * mult || a - b;
      });
    }
    return indices;
  }, [table.rows, filterText, sortCol, sortDir, colKinds]);

  const toggleSort = (colIdx: number) => {
    if (sortCol !== colIdx) {
      setSortCol(colIdx);
      setSortDir("asc");
    } else if (sortDir === "asc") {
      setSortDir("desc");
    } else {
      setSortCol(null);
    }
  };

  const handleRowClick = (sourceRow: number, displayIdx: number, ev: React.MouseEvent) => {
    const next = new Set(selectedRows);
    if (ev.shiftKey && lastClickedRef.current !== null) {
      const a = Math.min(lastClickedRef.current, displayIdx);
      const b = Math.max(lastClickedRef.current, displayIdx);
      for (let i = a; i <= b; i++) {
        const r = visibleRowIndices[i];
        if (r !== undefined) {
          next.add(r);
        }
      }
    } else if (ev.ctrlKey || ev.metaKey) {
      if (next.has(sourceRow)) {
        next.delete(sourceRow);
      } else {
        next.add(sourceRow);
      }
    } else {
      if (next.size === 1 && next.has(sourceRow)) {
        next.clear();
      } else {
        next.clear();
        next.add(sourceRow);
      }
    }
    lastClickedRef.current = displayIdx;
    onSelectionChange(next);
  };

  const startEdit = (sourceRow: number, colIdx: number) => {
    const cell = table.rows[sourceRow]?.[colIdx];
    const kind = colKinds[colIdx] ?? "string";
    setEditing({
      row: sourceRow,
      col: colIdx,
      draft: cell === null || cell === undefined ? "None" : String(cell),
      error: null,
    });
    void kind;
  };

  const commitEdit = () => {
    if (!editing) {
      return;
    }
    const kind = colKinds[editing.col] ?? "string";
    const parsed = parseGdbCellInput(editing.draft, kind);
    if (!parsed.ok) {
      setEditing({ ...editing, error: parsed.error });
      return;
    }
    onEditCell(editing.row, editing.col, parsed.value);
    setEditing(null);
  };

  const totalHeight = visibleRowIndices.length * ROW_HEIGHT;
  const startIdx = Math.max(0, Math.floor(scrollTop / ROW_HEIGHT) - OVERSCAN);
  const endIdx = Math.min(
    visibleRowIndices.length,
    Math.ceil((scrollTop + viewportHeight) / ROW_HEIGHT) + OVERSCAN,
  );
  const topSpacer = startIdx * ROW_HEIGHT;
  const bottomSpacer = Math.max(0, totalHeight - endIdx * ROW_HEIGHT);

  return (
    <div style={styles.root} data-testid="spex-gdb-grid">
      <div style={styles.toolbar}>
        <input
          type="text"
          aria-label="Filter rows"
          placeholder="Filter rows…"
          value={filterText}
          onChange={(e) => setFilterText(e.target.value)}
          style={styles.filterInput}
        />
        <span style={styles.meta}>
          {visibleRowIndices.length} / {table.rows.length} rows
          {selectedRows.size > 0 ? ` (${selectedRows.size} selected)` : ""}
        </span>
        <button
          type="button"
          style={styles.btn}
          onClick={() => onSelectionChange(new Set(visibleRowIndices))}
          disabled={visibleRowIndices.length === 0}
        >
          Select all
        </button>
        <button
          type="button"
          style={styles.btn}
          onClick={() => onSelectionChange(new Set())}
          disabled={selectedRows.size === 0}
        >
          Clear
        </button>
      </div>

      <div
        style={styles.scrollWrap}
        onScroll={(e) => {
          const el = e.currentTarget;
          setScrollTop(el.scrollTop);
          if (el.clientHeight > 0 && el.clientHeight !== viewportHeight) {
            setViewportHeight(el.clientHeight);
          }
        }}
      >
        <table style={styles.table}>
          <thead>
            <tr>
              <th style={styles.checkCol}>#</th>
              {table.vars.map((name, colIdx) => {
                const arrow = sortCol === colIdx ? (sortDir === "asc" ? " ▲" : " ▼") : "";
                return (
                  <th key={`${name}-${colIdx}`} style={styles.th}>
                    <button type="button" style={styles.thBtn} onClick={() => toggleSort(colIdx)}>
                      {name}
                      {arrow}
                    </button>
                  </th>
                );
              })}
            </tr>
          </thead>
          <tbody>
            {topSpacer > 0 ? (
              <tr aria-hidden="true">
                <td colSpan={table.vars.length + 1} style={{ height: topSpacer, padding: 0, border: 0 }} />
              </tr>
            ) : null}
            {visibleRowIndices.slice(startIdx, endIdx).map((sourceRow, offset) => {
              const displayIdx = startIdx + offset;
              const row = table.rows[sourceRow]!;
              const isSelected = selectedRows.has(sourceRow);
              return (
                <tr
                  key={sourceRow}
                  data-source-row={sourceRow}
                  data-selected={isSelected ? "true" : "false"}
                  style={{ ...styles.tr, ...(isSelected ? styles.trSelected : {}) }}
                  onClick={(ev) => handleRowClick(sourceRow, displayIdx, ev)}
                >
                  <td style={styles.checkCell}>{sourceRow + 1}</td>
                  {table.vars.map((colName, colIdx) => {
                    const kind = colKinds[colIdx] ?? "string";
                    const isEditing = editing !== null && editing.row === sourceRow && editing.col === colIdx;
                    return (
                      <td
                        key={`${sourceRow}-${colIdx}`}
                        data-col={colName}
                        style={{
                          ...styles.td,
                          ...(kind === "string" ? styles.tdLeft : styles.tdRight),
                        }}
                        onDoubleClick={(ev) => {
                          ev.stopPropagation();
                          startEdit(sourceRow, colIdx);
                        }}
                        title="Double-click to edit"
                      >
                        {isEditing ? (
                          <input
                            type="text"
                            autoFocus
                            aria-label={`Edit ${colName} row ${sourceRow + 1}`}
                            value={editing.draft}
                            onClick={(ev) => ev.stopPropagation()}
                            onChange={(ev) => setEditing({ ...editing, draft: ev.target.value, error: null })}
                            onKeyDown={(ev) => {
                              if (ev.key === "Enter") {
                                ev.preventDefault();
                                commitEdit();
                              } else if (ev.key === "Escape") {
                                ev.preventDefault();
                                setEditing(null);
                              }
                            }}
                            onBlur={commitEdit}
                            style={{
                              ...styles.editInput,
                              ...(editing.error ? { border: `1px solid ${color.danger}` } : {}),
                            }}
                            title={editing.error ?? undefined}
                          />
                        ) : (
                          formatGdbCell(row[colIdx], kind)
                        )}
                      </td>
                    );
                  })}
                </tr>
              );
            })}
            {bottomSpacer > 0 ? (
              <tr aria-hidden="true">
                <td colSpan={table.vars.length + 1} style={{ height: bottomSpacer, padding: 0, border: 0 }} />
              </tr>
            ) : null}
          </tbody>
        </table>
      </div>
    </div>
  );
}

const styles = {
  root: {
    display: "flex",
    flexDirection: "column",
    flex: 1,
    minHeight: 0,
    background: color.inset,
    border: `1px solid ${color.border}`,
    borderRadius: radius.sm,
  },
  toolbar: {
    display: "flex",
    alignItems: "center",
    gap: space.md,
    padding: `${space.sm}px ${space.md}px`,
    borderBottom: `1px solid ${color.border}`,
    background: color.chrome,
    flexShrink: 0,
  },
  filterInput: {
    background: color.inset,
    color: color.text,
    border: `1px solid ${color.border}`,
    borderRadius: radius.sm,
    padding: `2px ${space.md}px`,
    fontSize: font.size.md,
    fontFamily: font.ui,
    width: 180,
  },
  meta: { fontSize: font.size.sm, color: color.textMuted, marginRight: "auto" },
  btn: {
    background: color.surface,
    color: color.text,
    border: `1px solid ${color.border}`,
    borderRadius: radius.sm,
    padding: `2px ${space.md}px`,
    fontSize: font.size.sm,
    cursor: "pointer",
  },
  scrollWrap: {
    flex: 1,
    minHeight: 0,
    overflow: "auto",
  },
  table: {
    width: "100%",
    borderCollapse: "collapse",
    fontFamily: font.mono,
    fontSize: font.size.sm,
  },
  checkCol: {
    position: "sticky",
    top: 0,
    zIndex: 2,
    background: color.chrome,
    color: color.textMuted,
    borderBottom: `1px solid ${color.border}`,
    padding: `4px ${space.sm}px`,
    textAlign: "right",
    width: 36,
  },
  th: {
    position: "sticky",
    top: 0,
    zIndex: 2,
    background: color.chrome,
    borderBottom: `1px solid ${color.border}`,
    padding: 0,
    textAlign: "left",
  },
  thBtn: {
    width: "100%",
    background: "transparent",
    color: color.text,
    border: 0,
    padding: `5px ${space.md}px`,
    textAlign: "left",
    fontFamily: font.mono,
    fontSize: font.size.sm,
    fontWeight: 600,
    cursor: "pointer",
    whiteSpace: "nowrap",
  },
  tr: {
    height: ROW_HEIGHT,
    borderBottom: `1px solid ${color.border}`,
    cursor: "pointer",
  },
  trSelected: {
    background: color.selectedRow,
  },
  checkCell: {
    padding: `0 ${space.sm}px`,
    color: color.textMuted,
    textAlign: "right",
    userSelect: "none",
  },
  td: {
    padding: `0 ${space.md}px`,
    whiteSpace: "nowrap",
    color: color.text,
  },
  tdRight: { textAlign: "right" },
  tdLeft: { textAlign: "left" },
  editInput: {
    width: "100%",
    minWidth: 72,
    background: color.bg,
    color: color.text,
    border: `1px solid ${color.accent}`,
    borderRadius: 2,
    padding: "1px 4px",
    fontFamily: font.mono,
    fontSize: font.size.sm,
  },
} satisfies Record<string, CSSProperties>;
