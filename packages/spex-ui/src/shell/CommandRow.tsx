// CommandRow: the row above the plot, where nmrDraw keeps its command
// panel: the X/Y/Z/A position fields, then the contour toolbar
// and the view buttons (children: ContourToolbar, ToolbarGroup).
//
// Positions are point numbers, 1-based as nmrDraw shows them. X and Y follow
// the cursor over the plot; typing one places the crosshair there. Z and A
// are the shown plane, along the first and second axis not on the plot (Y is
// the Z field of an XZ plane): each edit previews the plane (a texture switch through
// PlaneStepper) and the settled value is committed to the store.
//
// The fields are uncontrolled and written imperatively, from the store
// (`store.subscribe`) and from the plot's cursor, so neither a moving cursor
// nor a plane step re-renders React (AGENTS.md invariant 5). Each of X and Y
// has a unit menu (pts, Hz, ppm) for its ticks and readout (Draw ▸ Units).

import type { AxisUnit } from "@spex/canvas";
import { type CSSProperties, type ReactNode, useEffect, useRef } from "react";

import { hiddenAxes, POSITION_KEYS } from "../state/plane-axes";
import { activeSpectrum, type PlaneSelection, type SpexData, type SpexStore } from "../state/store";
import { availableUnits, planeUnits } from "../state/units";
import { color, font, radius, size, space } from "./tokens";

/** Receives the point under the cursor (0-based plane indices). */
export type CursorListener = (point: { x: number; y: number } | null) => void;

export interface CommandRowProps {
  /** Contour fields and buttons, after the position fields. */
  children?: ReactNode;
  /** Without a store the row only hosts `children` (no position fields). */
  store?: SpexStore;
  /** Shows a plane without committing it (Z/A edits; hot path). */
  previewPlane?(sel: PlaneSelection): void;
  /** Moves the crosshair to plane point `(x, y)` (0-based). */
  placeCursor?(x: number, y: number): void;
  /** Points along the plot's X axis, when it is not the file's (a processed 1D trace). */
  shownPoints?(): number | null;
  /** Where the plot reports its cursor: the row installs its listener here. */
  cursorSink?: { set(listener: CursorListener | null): void };
}

type Field = "x" | "y" | "z" | "a";
const FIELDS: readonly Field[] = ["x", "y", "z", "a"];
const UNIT_LABEL: Record<AxisUnit, string> = { pts: "pts", hz: "Hz", ppm: "ppm" };

const TOOLTIP: Record<Field, string> = {
  x: "X position, in points (follows the cursor; type one to place the crosshair)",
  y: "Y position, in points (follows the cursor; type one to place the crosshair)",
  z: "Z plane (PageUp / PageDown)",
  a: "A plane (Shift+PageUp / Shift+PageDown)",
};

const noAxis = (dims: number, field: Field) => `${dims}D data has no ${field.toUpperCase()} axis`;

/** The physical axis a field shows. */
function physicalAxis(field: Field, plane: PlaneSelection): number {
  return field === "x" ? plane.xAxis : field === "y" ? plane.yAxis : hiddenAxes(plane)[field === "z" ? 0 : 1]!;
}

export function CommandRow({ children, store, previewPlane, placeCursor, shownPoints, cursorSink }: CommandRowProps) {
  const inputs = useRef<Partial<Record<Field, HTMLInputElement | null>>>({});
  const units = useRef<Partial<Record<"x" | "y", HTMLSelectElement | null>>>({});

  useEffect(() => {
    if (!store) {
      return;
    }
    const sizeOf = (s: SpexData, field: Field) => activeSpectrum(s)?.axes[physicalAxis(field, s.plane)]?.size ?? 0;

    const write = (s: SpexData, prev: SpexData | null) => {
      const meta = activeSpectrum(s);
      const changed =
        !prev ||
        s.activeId !== prev.activeId ||
        s.spectra !== prev.spectra ||
        s.plane !== prev.plane ||
        s.axisUnits !== prev.axisUnits;
      if (!changed) {
        return;
      }
      const spectrumChanged = !prev || s.activeId !== prev.activeId || s.spectra !== prev.spectra;
      for (const field of FIELDS) {
        const el = inputs.current[field];
        if (!el) {
          continue;
        }
        const n = sizeOf(s, field);
        const planeField = field === "z" || field === "a";
        el.max = String(Math.max(1, n));
        // A 1D file has no Y axis.
        el.disabled = !meta || n < 1 || (planeField && n <= 1);
        el.placeholder = "–";
        if (planeField) {
          const index = s.plane[POSITION_KEYS[physicalAxis(field, s.plane)]!];
          if (el !== document.activeElement) {
            el.value = n > 1 ? String(index + 1) : "";
          }
        } else if (spectrumChanged || !meta) {
          el.value = "";
        }
        const along = planeField ? ` of ${meta?.axes[physicalAxis(field, s.plane)]?.label ?? ""}` : "";
        el.title = n ? `${TOOLTIP[field]}: 1 to ${n}${along}` : meta && !planeField ? noAxis(meta.dims, field) : TOOLTIP[field];
      }
      const shown = planeUnits(meta, s.plane, s.axisUnits);
      (["x", "y"] as const).forEach((field, i) => {
        const select = units.current[field];
        if (!select) {
          return;
        }
        const axis = meta?.axes[physicalAxis(field, s.plane)];
        const ok = availableUnits(axis);
        for (const option of Array.from(select.options)) {
          option.disabled = !ok.includes(option.value as AxisUnit);
        }
        select.value = shown[i]!;
        select.disabled = !axis;
        select.title = meta && !axis ? noAxis(meta.dims, field) : `Units of the ${field.toUpperCase()} axis (Draw ▸ Units)`;
      });
    };
    write(store.getState(), null);
    const unsubscribe = store.subscribe((s, prev) => write(s, prev));

    // The plot's cursor (hot): only the DOM.
    cursorSink?.set((p) => {
      if (!p) {
        return;
      }
      for (const [field, v] of [
        ["x", p.x],
        ["y", p.y],
      ] as const) {
        const el = inputs.current[field];
        if (el && !el.disabled && el !== document.activeElement) {
          const text = String(v + 1);
          if (el.value !== text) {
            el.value = text;
          }
        }
      }
    });

    /** A field's value as a 0-based index inside the axis, or null. */
    const index = (field: Field): number | null => {
      const el = inputs.current[field];
      const v = el ? Number(el.value) : NaN;
      const n = (field === "x" ? shownPoints?.() : null) ?? sizeOf(store.getState(), field);
      if (!el || el.value.trim() === "" || !Number.isFinite(v) || n < 1) {
        return null;
      }
      return Math.min(Math.max(1, Math.round(v)), n) - 1;
    };

    const cleanups: (() => void)[] = [];
    for (const field of FIELDS) {
      const el = inputs.current[field];
      if (!el) {
        continue;
      }
      const onInput = () => {
        const s = store.getState();
        const i = index(field);
        if (i === null) {
          return;
        }
        if (field === "z" || field === "a") {
          previewPlane?.({ ...s.plane, [POSITION_KEYS[physicalAxis(field, s.plane)]!]: i });
        } else {
          const other = index(field === "x" ? "y" : "x");
          const half = (f: Field) => Math.floor(sizeOf(s, f) / 2);
          const x = field === "x" ? i : (other ?? half("x"));
          const y = field === "y" ? i : (other ?? half("y"));
          placeCursor?.(x, y);
        }
      };
      const onChange = () => {
        const s = store.getState();
        const i = index(field);
        if (field === "z" || field === "a") {
          const key = POSITION_KEYS[physicalAxis(field, s.plane)]!;
          if (i === null) {
            write(s, null);
          } else if (i !== s.plane[key]) {
            s.actions.selectPlane({ [key]: i });
          }
        }
        if (i !== null) {
          el.value = String(i + 1);
        }
      };
      el.addEventListener("input", onInput);
      el.addEventListener("change", onChange);
      cleanups.push(() => {
        el.removeEventListener("input", onInput);
        el.removeEventListener("change", onChange);
      });
    }
    for (const field of ["x", "y"] as const) {
      const select = units.current[field];
      if (!select) {
        continue;
      }
      const onChange = () => {
        const s = store.getState();
        s.actions.setAxisUnit(physicalAxis(field, s.plane), select.value as AxisUnit);
      };
      select.addEventListener("change", onChange);
      cleanups.push(() => select.removeEventListener("change", onChange));
    }

    return () => {
      unsubscribe();
      cursorSink?.set(null);
      cleanups.forEach((c) => c());
    };
  }, [store, previewPlane, placeCursor, shownPoints, cursorSink]);

  return (
    <section aria-label="Command row" data-testid="spex-command-row" className="spex-command-row" style={styles.row}>
      <style>{ROW_CSS}</style>
      {store && (
        <div role="group" aria-label="Position" style={styles.group}>
          {FIELDS.map((field) => (
            <label key={field} style={styles.field} title={TOOLTIP[field]}>
              {field.toUpperCase()}
              <input
                ref={(el) => {
                  inputs.current[field] = el;
                }}
                type="number"
                min={1}
                step={1}
                inputMode="numeric"
                aria-label={field === "x" || field === "y" ? `${field.toUpperCase()} point` : `${field.toUpperCase()} plane`}
                data-testid={field === "x" || field === "y" ? `spex-${field}-point` : `spex-${field}-plane`}
                style={styles.spinner}
              />
              {(field === "x" || field === "y") && (
                <select
                  ref={(el) => {
                    units.current[field] = el;
                  }}
                  aria-label={`${field.toUpperCase()} unit`}
                  data-testid={`spex-${field}-unit`}
                  title={`Units of the ${field.toUpperCase()} axis (Draw ▸ Units)`}
                  style={styles.unit}
                >
                  {(["pts", "hz", "ppm"] as const).map((u) => (
                    <option key={u} value={u}>
                      {UNIT_LABEL[u]}
                    </option>
                  ))}
                </select>
              )}
            </label>
          ))}
        </div>
      )}
      {children}
    </section>
  );
}

/** The buttons of the row, and the toggles among them (ToolbarToggle). */
const ROW_CSS = `
[data-spex-root] .spex-command-row button { font-family: ${font.ui}; font-size: ${font.size.md}px; line-height: 18px; padding: 0 7px; border: 1px solid ${color.border}; border-radius: ${radius.sm}px; background: ${color.surface}; color: ${color.text}; }
[data-spex-root] .spex-command-row button:not(:disabled):hover { border-color: ${color.accent}; }
[data-spex-root] .spex-command-row button.spex-toggle[aria-pressed="false"] { background: transparent; color: ${color.textMuted}; }
[data-spex-root] .spex-command-row button.spex-toggle[aria-pressed="true"] { background: ${color.badgeBg}; color: ${color.onBadge}; border-color: ${color.accent}; }
[data-spex-root] .spex-command-row button:disabled { opacity: 0.5; }
`;

const styles = {
  row: {
    display: "flex",
    alignItems: "center",
    // In a narrow window the groups go on in a second line.
    flexWrap: "wrap",
    gap: `${space.sm}px ${space.md}px`,
    minHeight: size.commandRow,
    flexShrink: 0,
    padding: `${space.xs}px ${space.md}px`,
    background: color.chrome,
    borderBottom: `1px solid ${color.border}`,
    fontSize: font.size.md,
    boxSizing: "border-box",
    position: "relative",
  },
  group: { display: "flex", alignItems: "center", gap: space.sm + 2, flexShrink: 0 },
  field: { display: "flex", alignItems: "center", gap: space.xs + 1 },
  spinner: { width: 46, fontFamily: font.mono },
  unit: { fontSize: font.size.sm },
} satisfies Record<string, CSSProperties>;
