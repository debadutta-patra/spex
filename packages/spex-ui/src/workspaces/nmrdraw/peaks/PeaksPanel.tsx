// PeaksPanel: automated peak detection, .tab load/save, label editing, and
// undo/redo for NmrDrawWorkspace (P2-01).

import type { SpectrumMetadata } from "@spex/protocol";
import { type CSSProperties, useState } from "react";

import { FileChooserButton, type FileChooserProvider } from "../../../shell/FileChooser";
import { color, font, radius, space } from "../../../shell/tokens";
import { unless, useLimits } from "../../../state/limits";
import { baseName, dirname } from "../../../state/paths";
import { parsePeakRows, type PeakRow, type PeakSession } from "./model";

export interface PeaksPanelProps {
  open: boolean;
  onClose(): void;
  provider: FileChooserProvider;
  meta: SpectrumMetadata | null;
  session: PeakSession;
  peakEditMode: boolean;
  onTogglePeakEditMode(): void;
  onPick(opts: { hi: number; pickNegative: boolean; minSepX: number; minSepY: number }): Promise<void>;
  onLoad(path: string): Promise<void>;
  onSave(path: string): Promise<void>;
  onSelectRow(rowIndex: number): void;
  onRelabel(rowIndex: number, ass: string): void;
  onDelete(rowIndex: number): void;
  onUndo(): void;
  onRedo(): void;
  onToggleShowPeaks(show: boolean): void;
  onToggleShowLabels(show: boolean): void;
  onResolveConflict(action: "reload" | "keep"): void;
  onOpenCalibrate(): void;
}

export function PeaksPanel({
  open,
  onClose,
  provider,
  meta,
  session,
  peakEditMode,
  onTogglePeakEditMode,
  onPick,
  onLoad,
  onSave,
  onSelectRow,
  onRelabel,
  onDelete,
  onUndo,
  onRedo,
  onToggleShowPeaks,
  onToggleShowLabels,
  onResolveConflict,
  onOpenCalibrate,
}: PeaksPanelProps) {
  const limits = useLimits();
  const defaultNoise = meta?.noiseMad && meta.noiseMad > 0 ? meta.noiseMad : 1;
  const defaultHi = (10 * defaultNoise).toFixed(2);
  const [hiOverride, setHiOverride] = useState<{ key: string; value: string } | null>(null);
  const hiKey = `${meta?.id ?? ""}:${defaultHi}`;
  const hiText = hiOverride?.key === hiKey ? hiOverride.value : defaultHi;
  const setHiText = (value: string) => setHiOverride({ key: hiKey, value });

  const [pickNeg, setPickNeg] = useState(true);
  const [minSepX, setMinSepX] = useState("1");
  const [minSepY, setMinSepY] = useState("1");

  const defaultTabPath = session.path ?? "peaks.tab";
  const [pathOverride, setPathOverride] = useState<{ base: string; value: string } | null>(null);
  const tabPath = pathOverride?.base === defaultTabPath ? pathOverride.value : defaultTabPath;
  const setTabPath = (value: string) => setPathOverride({ base: defaultTabPath, value });

  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  const rows: PeakRow[] = parsePeakRows(session.table, meta);
  const selected = rows.find((r) => r.rowIndex === session.selectedRow) ?? null;
  const selectedKey = selected ? `${selected.rowIndex}:${selected.ass}` : "";
  const [assOverride, setAssOverride] = useState<{ key: string; value: string } | null>(null);
  const assDraft =
    assOverride?.key === selectedKey
      ? assOverride.value
      : selected
        ? selected.ass === "None"
          ? ""
          : selected.ass
        : "";
  const setAssDraft = (value: string) => setAssOverride({ key: selectedKey, value });

  if (!open) {
    return null;
  }

  const run = async (fn: () => Promise<void>) => {
    setBusy(true);
    setErr(null);
    try {
      await fn();
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <aside style={styles.panel} data-testid="spex-peaks-panel" aria-label="Peaks">
      <header style={styles.header}>
        <strong style={styles.title}>
          Peaks {rows.length > 0 ? `(${rows.length})` : ""}
          {session.dirty ? " *" : ""}
        </strong>
        <div style={styles.headerActions}>
          <button
            type="button"
            style={{ ...styles.btn, ...(peakEditMode ? styles.btnActive : {}) }}
            onClick={onTogglePeakEditMode}
            data-testid="spex-peak-edit-toggle"
          >
            {peakEditMode ? "Edit Mode: On" : "Edit Mode"}
          </button>
          <button type="button" style={styles.btn} onClick={onOpenCalibrate} {...unless(limits.edit, !meta)}>
            Calibrate…
          </button>
          <button type="button" style={styles.btn} onClick={onClose} aria-label="Close peaks panel">
            ×
          </button>
        </div>
      </header>

      {session.externalConflict && (
        <div style={styles.conflict} data-testid="spex-peaks-conflict">
          <span>{session.path} changed on disk.</span>
          <button type="button" style={styles.btn} onClick={() => onResolveConflict("reload")}>
            Reload
          </button>
          <button type="button" style={styles.btn} onClick={() => onResolveConflict("keep")}>
            Keep mine
          </button>
        </div>
      )}

      {/* Detection controls */}
      <div style={styles.section}>
        <div style={styles.row}>
          <label style={styles.field}>
            <span>Height ≥</span>
            <input
              aria-label="Peak threshold"
              style={styles.numInput}
              value={hiText}
              onChange={(e) => setHiText(e.target.value)}
            />
          </label>
          <label style={styles.check}>
            <input type="checkbox" checked={pickNeg} onChange={(e) => setPickNeg(e.target.checked)} />
            <span>Neg</span>
          </label>
          <label style={styles.field}>
            <span>Sep</span>
            <input aria-label="Min sep X" style={styles.smallInput} value={minSepX} onChange={(e) => setMinSepX(e.target.value)} />
            <input aria-label="Min sep Y" style={styles.smallInput} value={minSepY} onChange={(e) => setMinSepY(e.target.value)} />
          </label>
          <button
            type="button"
            style={styles.btnPrimary}
            disabled={!meta || busy}
            onClick={() =>
              void run(() =>
                onPick({
                  hi: Math.max(0, Number(hiText) || 0),
                  pickNegative: pickNeg,
                  minSepX: Math.max(0, Math.trunc(Number(minSepX) || 1)),
                  minSepY: Math.max(0, Math.trunc(Number(minSepY) || 1)),
                }),
              )
            }
          >
            Pick
          </button>
        </div>
      </div>

      {/* File & undo/redo bar */}
      <div style={styles.section}>
        <div style={styles.row}>
          <input
            aria-label="Peak table path"
            style={styles.pathInput}
            value={tabPath}
            onChange={(e) => setTabPath(e.target.value)}
          />
          <FileChooserButton
            provider={provider}
            label="Choose peak table"
            dir={dirname(tabPath)}
            current={baseName(tabPath)}
            onChoose={(p) => setTabPath(p)}
          />
          <button type="button" style={styles.btn} disabled={busy || !tabPath.trim()} onClick={() => void run(() => onLoad(tabPath.trim()))}>
            Load
          </button>
          <button
            type="button"
            style={styles.btn}
            {...unless(limits.edit, busy || !session.table || !tabPath.trim())}
            onClick={() => void run(() => onSave(tabPath.trim()))}
          >
            Save
          </button>
        </div>
        <div style={styles.row}>
          <button type="button" style={styles.btn} disabled={session.past.length === 0} onClick={onUndo}>
            Undo
          </button>
          <button type="button" style={styles.btn} disabled={session.future.length === 0} onClick={onRedo}>
            Redo
          </button>
          <label style={styles.check}>
            <input type="checkbox" checked={session.showPeaks} onChange={(e) => onToggleShowPeaks(e.target.checked)} />
            <span>Markers</span>
          </label>
          <label style={styles.check}>
            <input type="checkbox" checked={session.showLabels} onChange={(e) => onToggleShowLabels(e.target.checked)} />
            <span>Labels</span>
          </label>
        </div>
      </div>

      {/* Selected peak editor */}
      {selected && (
        <div style={styles.section} data-testid="spex-peak-selected">
          <div style={styles.row}>
            <span style={styles.mono}>
              #{selected.id} ({selected.xPpm.toFixed(3)}, {selected.yPpm.toFixed(2)})
            </span>
            <input
              aria-label="Peak label"
              placeholder="Assignment"
              style={styles.assInput}
              value={assDraft}
              onChange={(e) => setAssDraft(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  onRelabel(selected.rowIndex, assDraft);
                }
              }}
            />
            <button type="button" style={styles.btn} onClick={() => onRelabel(selected.rowIndex, assDraft)}>
              Set
            </button>
            <button type="button" style={styles.btnDanger} onClick={() => onDelete(selected.rowIndex)}>
              Delete
            </button>
          </div>
        </div>
      )}

      {err && <div style={styles.err}>{err}</div>}

      {/* Peak rows table */}
      <div style={styles.list}>
        <table style={styles.table}>
          <thead>
            <tr>
              <th style={styles.th}>#</th>
              <th style={styles.th}>X ppm</th>
              <th style={styles.th}>Y ppm</th>
              <th style={styles.th}>Height</th>
              <th style={styles.th}>ASS</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => {
              const active = r.rowIndex === session.selectedRow;
              return (
                <tr
                  key={`${r.rowIndex}-${r.id}`}
                  style={{ ...styles.tr, ...(active ? styles.trActive : {}) }}
                  data-peak-row={r.rowIndex}
                  onClick={() => onSelectRow(r.rowIndex)}
                >
                  <td style={styles.td}>{r.id}</td>
                  <td style={styles.td}>{r.xPpm.toFixed(3)}</td>
                  <td style={styles.td}>{r.yPpm.toFixed(2)}</td>
                  <td style={styles.td}>{r.height.toExponential(2)}</td>
                  <td style={styles.td}>{r.ass === "None" ? "" : r.ass}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </aside>
  );
}

const styles = {
  panel: {
    position: "absolute",
    top: 8,
    right: 8,
    zIndex: 35,
    width: 390,
    maxHeight: "calc(100% - 16px)",
    display: "flex",
    flexDirection: "column",
    background: color.surface,
    border: `1px solid ${color.border}`,
    borderRadius: radius.md,
    boxShadow: `0 8px 24px ${color.shadow}`,
    color: color.text,
    fontFamily: font.ui,
    fontSize: font.size.md,
  },
  header: {
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
    padding: `${space.sm}px ${space.md}px`,
    borderBottom: `1px solid ${color.border}`,
    background: color.chrome,
  },
  title: { fontSize: font.size.lg },
  headerActions: { display: "flex", gap: space.xs, alignItems: "center" },
  section: {
    padding: `${space.sm}px ${space.md}px`,
    borderBottom: `1px solid ${color.border}`,
    display: "flex",
    flexDirection: "column",
    gap: space.xs,
  },
  row: { display: "flex", alignItems: "center", gap: space.xs, flexWrap: "wrap" },
  field: { display: "flex", alignItems: "center", gap: 4 },
  check: { display: "flex", alignItems: "center", gap: 4, cursor: "pointer" },
  numInput: { width: 62, padding: "2px 4px", background: color.bg, color: color.text, border: `1px solid ${color.border}`, borderRadius: radius.sm, fontFamily: font.mono },
  smallInput: { width: 32, padding: "2px 4px", background: color.bg, color: color.text, border: `1px solid ${color.border}`, borderRadius: radius.sm, fontFamily: font.mono },
  pathInput: { flex: 1, minWidth: 110, padding: "2px 6px", background: color.bg, color: color.text, border: `1px solid ${color.border}`, borderRadius: radius.sm, fontFamily: font.mono },
  assInput: { flex: 1, minWidth: 80, padding: "2px 6px", background: color.bg, color: color.text, border: `1px solid ${color.border}`, borderRadius: radius.sm, fontFamily: font.mono },
  btn: { padding: "2px 8px", background: color.chrome, color: color.text, border: `1px solid ${color.border}`, borderRadius: radius.sm, cursor: "pointer", fontSize: font.size.md },
  btnActive: { background: color.accent, color: color.onAccent, border: `1px solid ${color.accent}`, fontWeight: 600 },
  btnPrimary: { padding: "2px 10px", background: color.accent, color: color.onAccent, border: `1px solid ${color.accent}`, borderRadius: radius.sm, cursor: "pointer", fontWeight: 600 },
  btnDanger: { padding: "2px 8px", background: color.dangerBg, color: color.onDanger, border: `1px solid ${color.dangerBorder}`, borderRadius: radius.sm, cursor: "pointer" },
  conflict: { display: "flex", alignItems: "center", gap: space.sm, padding: `${space.xs}px ${space.md}px`, background: color.warningBg, color: color.onWarning, borderBottom: `1px solid ${color.border}` },
  err: { padding: `${space.xs}px ${space.md}px`, color: color.danger, fontSize: font.size.sm },
  mono: { fontFamily: font.mono, fontSize: font.size.sm, color: color.textMuted },
  list: { flex: 1, minHeight: 80, maxHeight: 240, overflow: "auto" },
  table: { width: "100%", borderCollapse: "collapse", fontFamily: font.mono, fontSize: font.size.sm },
  th: { textAlign: "left", padding: "3px 6px", borderBottom: `1px solid ${color.border}`, position: "sticky", top: 0, background: color.chrome },
  tr: { cursor: "pointer" },
  trActive: { background: color.selectedRow },
  td: { padding: "2px 6px", borderBottom: `1px solid ${color.rowLine}` },
} satisfies Record<string, CSSProperties>;
