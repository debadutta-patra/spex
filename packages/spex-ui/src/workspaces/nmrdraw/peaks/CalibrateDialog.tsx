// CalibrateDialog: interactive chemical-shift referencing (File ▸ Calibrate Axis, C; P2-01).
// Shifts FDORIG via atomic staged writes and displays the equivalent NMRPipe `sethdr` command (D2-2).

import type { AxisShift, CalibrateSpectrumResponse, SpectrumMetadata } from "@spex/protocol";
import { type CSSProperties, useState } from "react";

import { color, font, radius, space } from "../../../shell/tokens";
import type { PeakRow } from "./model";

export interface CalibrateDialogProps {
  open: boolean;
  onClose(): void;
  meta: SpectrumMetadata | null;
  referencePeak: PeakRow | null;
  onApply(shifts: AxisShift[]): Promise<CalibrateSpectrumResponse>;
}

export function CalibrateDialog(props: CalibrateDialogProps) {
  if (!props.open || !props.meta) {
    return null;
  }
  const key = `${props.meta.id}:${props.referencePeak?.rowIndex ?? -1}`;
  return <CalibrateDialogInner key={key} {...props} meta={props.meta} />;
}

function CalibrateDialogInner({
  onClose,
  meta,
  referencePeak,
  onApply,
}: CalibrateDialogProps & { meta: SpectrumMetadata }) {
  const dims = meta.dims;
  const initial = [
    referencePeak ? referencePeak.xPpm.toFixed(4) : "0",
    referencePeak ? referencePeak.yPpm.toFixed(4) : "0",
    referencePeak?.zPpm != null ? referencePeak.zPpm.toFixed(4) : "0",
    referencePeak?.aPpm != null ? referencePeak.aPpm.toFixed(4) : "0",
  ];
  const [curPpm, setCurPpm] = useState<string[]>(initial);
  const [truePpm, setTruePpm] = useState<string[]>(initial);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [result, setResult] = useState<CalibrateSpectrumResponse | null>(null);

  const shifts: AxisShift[] = [];
  for (let ax = 0; ax < dims; ax++) {
    const c = Number(curPpm[ax]);
    const t = Number(truePpm[ax]);
    if (Number.isFinite(c) && Number.isFinite(t) && Math.abs(t - c) > 1e-9) {
      shifts.push({ axis: ax, deltaPpm: t - c });
    }
  }

  const submit = async () => {
    if (shifts.length === 0) {
      setErr("Enter a different true ppm on at least one axis.");
      return;
    }
    setBusy(true);
    setErr(null);
    try {
      const resp = await onApply(shifts);
      setResult(resp);
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div style={styles.backdrop} role="dialog" aria-label="Calibrate Axis" data-testid="spex-calibrate-dialog">
      <div style={styles.dialog}>
        <header style={styles.header}>
          <strong>Calibrate Chemical Shift (FDORIG)</strong>
          <button type="button" style={styles.btn} onClick={onClose}>
            Done
          </button>
        </header>
        <div style={styles.body}>
          <p style={styles.note}>
            {referencePeak
              ? `Reference peak #${referencePeak.id}${referencePeak.ass !== "None" ? ` (${referencePeak.ass})` : ""}. `
              : ""}
            Shifts update FDORIG atomically in the spectrum file(s); processing scripts are not modified.
          </p>
          <table style={styles.table}>
            <thead>
              <tr>
                <th style={styles.th}>Axis</th>
                <th style={styles.th}>Current ppm</th>
                <th style={styles.th}>True ppm</th>
                <th style={styles.th}>ΔORIG (Hz)</th>
              </tr>
            </thead>
            <tbody>
              {meta.axes.slice(0, dims).map((ax, i) => {
                const c = Number(curPpm[i]);
                const t = Number(truePpm[i]);
                const dOrig = Number.isFinite(c) && Number.isFinite(t) ? (t - c) * ax.obsMhz : 0;
                return (
                  <tr key={i}>
                    <td style={styles.td}>{ax.label || `Axis ${i}`}</td>
                    <td style={styles.td}>
                      <input
                        aria-label={`Current ppm axis ${i}`}
                        style={styles.input}
                        value={curPpm[i]}
                        onChange={(e) => setCurPpm((arr) => arr.map((v, j) => (j === i ? e.target.value : v)))}
                      />
                    </td>
                    <td style={styles.td}>
                      <input
                        aria-label={`True ppm axis ${i}`}
                        style={styles.input}
                        value={truePpm[i]}
                        onChange={(e) => setTruePpm((arr) => arr.map((v, j) => (j === i ? e.target.value : v)))}
                      />
                    </td>
                    <td style={styles.tdMono}>{dOrig >= 0 ? `+${dOrig.toFixed(3)}` : dOrig.toFixed(3)}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>

          {err && <div style={styles.err}>{err}</div>}

          {result && (
            <div style={styles.result} data-testid="spex-calibrate-result">
              <div>Updated {result.filesUpdated} file(s). Equivalent NMRPipe command:</div>
              <code style={styles.code}>{result.sethdrCommand}</code>
            </div>
          )}

          <div style={styles.footer}>
            <button type="button" style={styles.btnPrimary} disabled={busy || shifts.length === 0} onClick={() => void submit()}>
              {busy ? "Applying…" : "Apply Calibration"}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}

const styles = {
  backdrop: {
    position: "fixed",
    inset: 0,
    zIndex: 80,
    background: color.backdrop,
    display: "flex",
    alignItems: "center",
    justifyContent: "center",
  },
  dialog: {
    width: 460,
    background: color.surface,
    border: `1px solid ${color.border}`,
    borderRadius: radius.md,
    boxShadow: `0 12px 32px ${color.shadow}`,
    color: color.text,
    fontFamily: font.ui,
    fontSize: font.size.md,
  },
  header: {
    display: "flex",
    justifyContent: "space-between",
    alignItems: "center",
    padding: `${space.sm}px ${space.md}px`,
    background: color.chrome,
    borderBottom: `1px solid ${color.border}`,
  },
  body: { padding: space.md, display: "flex", flexDirection: "column", gap: space.md },
  note: { margin: 0, color: color.textMuted, fontSize: font.size.sm },
  table: { width: "100%", borderCollapse: "collapse" },
  th: { textAlign: "left", padding: "4px 6px", borderBottom: `1px solid ${color.border}`, fontSize: font.size.sm },
  td: { padding: "4px 6px" },
  tdMono: { padding: "4px 6px", fontFamily: font.mono, fontSize: font.size.sm },
  input: { width: 92, padding: "2px 6px", background: color.bg, color: color.text, border: `1px solid ${color.border}`, borderRadius: radius.sm, fontFamily: font.mono },
  err: { color: color.danger, fontSize: font.size.sm },
  result: { padding: space.sm, background: color.bg, border: `1px solid ${color.border}`, borderRadius: radius.sm, display: "flex", flexDirection: "column", gap: 4, fontSize: font.size.sm },
  code: { fontFamily: font.mono, fontSize: font.size.sm, color: color.code, wordBreak: "break-all" },
  footer: { display: "flex", justifyContent: "flex-end", gap: space.sm },
  btn: { padding: "3px 10px", background: color.chrome, color: color.text, border: `1px solid ${color.border}`, borderRadius: radius.sm, cursor: "pointer" },
  btnPrimary: { padding: "4px 12px", background: color.accent, color: color.onAccent, border: `1px solid ${color.accent}`, borderRadius: radius.sm, cursor: "pointer", fontWeight: 600 },
} satisfies Record<string, CSSProperties>;
