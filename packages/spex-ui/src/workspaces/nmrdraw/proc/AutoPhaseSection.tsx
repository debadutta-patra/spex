// The options of an X P0 of Auto.

import type { ProcAutoPhase, ProcAutoPhaseMode } from "@spex/protocol";

import { AUTOPHASE_DEFAULTS, AUTOPHASE_MODES, autoPhaseRegion } from "../autophase";
import { type AutoPhaseTextField, intText, optionalInt, shapeOf } from "../proc-form";
import { Check, Section } from "./fields";
import { styles } from "./styles";

interface AutoPhaseSectionProps {
  ap: ProcAutoPhase | null;
  xLabel: string | undefined;
  shape: ReturnType<typeof shapeOf>;
  onChange(patch: Partial<ProcAutoPhase>): void;
}

/** `basicAutoPhase.com`'s options for an X P0 of Auto; empty fields keep its defaults (shown as placeholders). */
export function AutoPhaseSection({ ap, xLabel, shape, onChange }: AutoPhaseSectionProps) {
  const region = autoPhaseRegion(xLabel);
  const oneD = shape === "1D";
  const nd = shape === "3D" || shape === "4D";
  const text = (field: AutoPhaseTextField, label: string, title: string, placeholder = "") => (
    <label style={styles.mini} title={title}>
      <span style={styles.miniLabel}>{label}</span>
      <input
        aria-label={`Auto-phase ${label}`}
        style={styles.input}
        placeholder={placeholder}
        value={ap?.[field] ?? ""}
        onChange={(e) => onChange({ [field]: e.target.value })}
      />
    </label>
  );
  return (
    <Section title="Auto-phase (X P0)" testId="spex-proc-autophase" open>
      <p style={styles.info}>
        basicAutoPhase.com searches X P0 when the script runs; the phasing row&apos;s Auto uses these settings too. Empty fields
        keep its defaults.
      </p>
      <div style={styles.triple}>
        <label style={styles.mini} title="-apMode: the metric phaseNMR optimises">
          <span style={styles.miniLabel}>Mode</span>
          <select
            aria-label="Auto-phase mode"
            style={styles.input}
            value={ap?.mode ?? "sumNeg"}
            onChange={(e) => onChange({ mode: e.target.value as ProcAutoPhaseMode })}
          >
            {AUTOPHASE_MODES.map((m) => (
              <option key={m.value} value={m.value} title={m.title}>
                {m.label}
              </option>
            ))}
          </select>
        </label>
        <label style={styles.mini} title="-apOrd: temporary baseline order at every trial phase; -1 for none">
          <span style={styles.miniLabel}>Base ord</span>
          <input
            aria-label="Auto-phase baseline order"
            type="number"
            min={-1}
            step={1}
            style={styles.input}
            value={ap?.ord ?? AUTOPHASE_DEFAULTS.ord}
            onChange={(e) => {
              const n = Number(e.target.value);
              if (e.target.value.trim() !== "" && Number.isInteger(n)) onChange({ ord: n });
            }}
          />
        </label>
        {text("window", "Window", "-apWindow: automatic baseline window (points, or %, ppm, Hz)", AUTOPHASE_DEFAULTS.window)}
      </div>
      <div style={styles.triple}>
        {text("x1", "X start", `-apx1: analysis region start (default ${region.x1} for this X label)`, region.x1)}
        {text("xn", "X end", `-apxn: analysis region end (default ${region.xn})`, region.xn)}
      </div>
      {!oneD && (
        <div style={styles.triple}>
          {text("y1", "Y start", `-apy1: rows analysed, start (default ${region.y1})`, region.y1)}
          {text("yn", "Y end", `-apyn: rows analysed, end (default ${region.yn})`, region.yn)}
        </div>
      )}
      <div style={styles.triple}>
        {text("p0First", "P0 first", "-apxP0First: first trial P0 (degrees)", AUTOPHASE_DEFAULTS.p0First)}
        {text("p0Last", "P0 last", "-apxP0Last: last trial P0 (degrees)", AUTOPHASE_DEFAULTS.p0Last)}
        {text("p0Step", "Step", "-apxP0Step: P0 step (degrees)", AUTOPHASE_DEFAULTS.p0Step)}
      </div>
      <div style={styles.triple}>
        {text("bx1", "Base x1", "-apbx1: signal-free region whose mean is subtracted instead of the polynomial (both or none)")}
        {text("bxn", "Base xn", "-apbxn: end of the signal-free region")}
        {text("bdx", "BDX", "-apBDX: edge width for the balance mode", AUTOPHASE_DEFAULTS.bdx)}
      </div>
      <div style={styles.triple}>
        {text("sx1", "Solv x1", "-apsx1: solvent band zeroed before the search (both or none)")}
        {text("sxn", "Solv xn", "-apsxn: end of the solvent band")}
      </div>
      <div style={styles.triple}>
        {text("xElb", "X ELB", "-apxELB: extra interim exponential broadening on X (Hz); the script only, not the row's Auto", "0")}
        {text("xGlb", "X GLB", "-apxGLB: extra interim Gaussian broadening on X (Hz); the script only", "0")}
        {!oneD && text("yElb", "Y ELB", "-apyELB: extra interim exponential broadening on Y (Hz); the script only", "0")}
        {!oneD && text("yGlb", "Y GLB", "-apyGLB: extra interim Gaussian broadening on Y (Hz); the script only", "0")}
      </div>
      {nd && (
        <div style={styles.triple}>
          <label style={styles.mini} title={ap?.xz ? "-apyPlane: the Y plane of the XZ plane analysed" : "-apzPlane: the Z plane analysed (default 1)"}>
            <span style={styles.miniLabel}>Plane</span>
            <input
              aria-label="Auto-phase plane"
              style={styles.input}
              placeholder="1"
              value={intText(ap?.plane)}
              onChange={(e) => onChange({ plane: optionalInt(e.target.value) })}
            />
          </label>
          {shape === "4D" && (
            <label style={styles.mini} title="-apaPlane: the A coordinate of the plane (default 1)">
              <span style={styles.miniLabel}>A plane</span>
              <input
                aria-label="Auto-phase A plane"
                style={styles.input}
                placeholder="1"
                value={intText(ap?.aPlane)}
                onChange={(e) => onChange({ aPlane: optionalInt(e.target.value) })}
              />
            </label>
          )}
          {shape === "3D" && (
            <Check
              label="Auto-phase XZ"
              text="XZ plane"
              title="-apxz: phase on the XZ plane, with Z's phase and FT flags"
              checked={!!ap?.xz}
              onChange={(on) => onChange({ xz: on })}
            />
          )}
        </div>
      )}
    </Section>
  );
}
