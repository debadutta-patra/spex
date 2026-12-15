// Contour and pixmap controls (nmrDraw command panel: Plus, Minus, First,
// Factor, (+), (-); Draw > 2D Colors).
//
// The fields are uncontrolled. Values reach them from the store through
// `store.subscribe` and are written to the DOM directly, so stepping the
// contour level (a store write per key press) never re-renders React. While a
// field is edited or a slider dragged, `input` events preview the change as a
// uniform update; the settled value is committed to the store on `change`.

import type { HsvRamp } from "@spex/canvas";
import { type CSSProperties, useEffect, useRef } from "react";

import type { PixmapLutName, SpexData, SpexStore } from "../../state/store";
import type { PlaneController } from "./plane-controller";

export interface ContourPanelProps {
  store: SpexStore;
  controller: () => PlaneController | null;
  /**
   * "panel" (default): a column of fieldsets. "row": the contour fields in
   * one line (the shell's command row), the colour fields in a popover shown
   * while `colorsOpen` (Draw ▸ Colours…).
   */
  layout?: "panel" | "row";
  colorsOpen?: boolean;
  onColorsOpenChange?: (open: boolean) => void;
}

type RampField = "hueStart" | "hueEnd" | "saturation";
const RAMP_FIELDS: readonly RampField[] = ["hueStart", "hueEnd", "saturation"];

/** Short, stable text for a contour height. */
export function formatLevel(v: number): string {
  if (!Number.isFinite(v)) {
    return "";
  }
  const a = Math.abs(v);
  return a !== 0 && (a >= 1e6 || a < 1e-3) ? v.toExponential(4) : String(Number(v.toPrecision(6)));
}

function setField(form: HTMLFormElement, name: string, value: string | boolean): void {
  const el = form.elements.namedItem(name);
  if (!(el instanceof HTMLInputElement || el instanceof HTMLSelectElement)) {
    return;
  }
  if (el === document.activeElement && el.type !== "range" && el.type !== "checkbox") {
    return; // Do not fight the user's typing.
  }
  if (el instanceof HTMLInputElement && el.type === "checkbox") {
    el.checked = value === true;
  } else if (el.value !== value) {
    el.value = String(value);
  }
}

function writeFields(form: HTMLFormElement, s: SpexData, prev: SpexData | null): void {
  const levels = s.contour.levels;
  if (levels && (!prev || levels !== prev.contour.levels)) {
    setField(form, "fhi", formatLevel(levels.fhi));
    setField(form, "mult", String(levels.mult));
    setField(form, "plev", String(levels.plev));
    setField(form, "nlev", String(levels.nlev));
  }
  for (const sign of ["positive", "negative"] as const) {
    const ramp = s.contour[`${sign}Ramp`];
    if (!prev || ramp !== prev.contour[`${sign}Ramp`]) {
      for (const f of RAMP_FIELDS) {
        setField(form, `${sign}.${f}`, String(ramp[f]));
      }
    }
  }
  if (!prev || s.pixmap !== prev.pixmap) {
    setField(form, "lut", s.pixmap.lut);
    setField(form, "log", s.pixmap.log);
    setField(form, "abs", s.pixmap.abs);
    setField(form, "maxAbs", s.pixmap.maxAbs === null ? "" : formatLevel(s.pixmap.maxAbs));
  }
}

function readRamp(form: HTMLFormElement, sign: "positive" | "negative", base: HsvRamp): HsvRamp {
  const out = { ...base };
  for (const f of RAMP_FIELDS) {
    const el = form.elements.namedItem(`${sign}.${f}`);
    const v = el instanceof HTMLInputElement ? Number(el.value) : NaN;
    if (Number.isFinite(v)) {
      out[f] = v;
    }
  }
  return out;
}

/** Parses a level field; null when it is not a usable value. */
function levelPatch(name: string, raw: string): Partial<Record<"fhi" | "mult" | "plev" | "nlev", number>> | null {
  const v = Number(raw);
  if (raw.trim() === "" || !Number.isFinite(v)) {
    return null;
  }
  switch (name) {
    case "fhi":
      return v > 0 ? { fhi: v } : null;
    case "mult":
      return v > 1 ? { mult: v } : null;
    case "plev":
    case "nlev":
      return v >= 0 ? { [name]: Math.min(64, Math.floor(v)) } : null;
    default:
      return null;
  }
}

export function ContourPanel({ store, controller, layout = "panel", colorsOpen = false, onColorsOpenChange }: ContourPanelProps) {
  const formRef = useRef<HTMLFormElement>(null);

  useEffect(() => {
    const form = formRef.current;
    if (!form) {
      return;
    }
    writeFields(form, store.getState(), null);
    const unsubscribe = store.subscribe((s, prev) => writeFields(form, s, prev));

    const onInput = (event: Event) => {
      const el = event.target as HTMLInputElement;
      const c = controller();
      if (!c) {
        return;
      }
      const patch = levelPatch(el.name, el.value);
      if (patch) {
        c.previewContour(patch);
      } else if (el.name.startsWith("positive.") || el.name.startsWith("negative.")) {
        const { contour } = store.getState();
        c.previewRamps({
          positiveRamp: readRamp(form, "positive", contour.positiveRamp),
          negativeRamp: readRamp(form, "negative", contour.negativeRamp),
        });
      }
    };

    const onChange = (event: Event) => {
      const el = event.target as HTMLInputElement | HTMLSelectElement;
      const s = store.getState();
      const { actions } = s;
      const patch = levelPatch(el.name, el.value);
      if (patch && s.contour.levels) {
        actions.setContourLevels({ ...s.contour.levels, ...patch });
      } else if (el.name.startsWith("positive.") || el.name.startsWith("negative.")) {
        actions.setContourRamps({
          positiveRamp: readRamp(form, "positive", s.contour.positiveRamp),
          negativeRamp: readRamp(form, "negative", s.contour.negativeRamp),
        });
      } else if (el.name === "lut") {
        actions.setPixmap({ lut: el.value as PixmapLutName });
      } else if (el.name === "log" && el instanceof HTMLInputElement) {
        actions.setPixmap({ log: el.checked });
      } else if (el.name === "abs" && el instanceof HTMLInputElement) {
        actions.setPixmap({ abs: el.checked });
      } else if (el.name === "maxAbs") {
        const v = Number(el.value);
        actions.setPixmap({ maxAbs: el.value.trim() !== "" && v > 0 ? v : null });
      } else {
        // An unusable value: show the committed one again.
        writeFields(form, s, null);
      }
    };

    form.addEventListener("input", onInput);
    form.addEventListener("change", onChange);
    return () => {
      unsubscribe();
      form.removeEventListener("input", onInput);
      form.removeEventListener("change", onChange);
    };
  }, [store, controller]);

  const step = (n: number) => controller()?.stepContour(n);
  const row = layout === "row";
  const st = row ? rowStyles : styles;

  const colours = (
    <>
      {(["positive", "negative"] as const).map((sign) => (
        <fieldset key={sign} style={styles.fieldset}>
          <legend>{sign === "positive" ? "Positive colours" : "Negative colours"}</legend>
          {RAMP_FIELDS.map((f) => (
            <label key={f} style={styles.row}>
              {f === "hueStart" ? "Hue low" : f === "hueEnd" ? "Hue high" : "Saturation"}
              <input
                name={`${sign}.${f}`}
                aria-label={`${sign} ${f}`}
                type="range"
                min="0"
                max="1"
                step="0.01"
                style={styles.range}
              />
            </label>
          ))}
        </fieldset>
      ))}
      <fieldset style={styles.fieldset}>
        <legend>Pixmap</legend>
        <label style={styles.row}>
          Colours
          <select name="lut" aria-label="Pixmap colour table">
            <option value="hsv">HSV</option>
            <option value="diverging">Diverging</option>
            <option value="grayscale">Greyscale</option>
            <option value="classic">Classic</option>
          </select>
        </label>
        <label style={styles.row}>
          Log scale
          <input name="log" aria-label="Pixmap log scale" type="checkbox" />
        </label>
        <label style={styles.row} title="Both signs in the positive colours (the default for time-domain data)">
          Absolute value
          <input name="abs" aria-label="Pixmap absolute value" type="checkbox" />
        </label>
        <label style={styles.row}>
          Max
          <input name="maxAbs" aria-label="Pixmap maximum" inputMode="decimal" placeholder="auto" style={styles.num} />
        </label>
      </fieldset>
    </>
  );

  return (
    <form ref={formRef} style={st.panel} aria-label="Contour settings" onSubmit={(e) => e.preventDefault()}>
      <fieldset style={st.fieldset}>
        <legend style={row ? rowStyles.legend : undefined}>Contours</legend>
        <label style={st.row} title="Number of positive levels">
          Plus
          <input name="plev" aria-label="Positive levels" type="number" step="1" min="0" max="64" style={st.small} />
        </label>
        <label style={st.row} title="Number of negative levels">
          Minus
          <input name="nlev" aria-label="Negative levels" type="number" step="1" min="0" max="64" style={st.small} />
        </label>
        <label style={st.row} title="First (lowest) contour level">
          First
          <input name="fhi" aria-label="First contour" inputMode="decimal" style={st.num} />
        </label>
        <label style={st.row} title="Factor between contour levels">
          Factor
          <input name="mult" aria-label="Contour factor" type="number" step="0.05" min="1.01" style={st.small} />
        </label>
        <div style={st.buttons}>
          <button type="button" onClick={() => step(1)} title="Increment Contour (+)">
            (+)
          </button>
          <button type="button" onClick={() => step(-1)} title="Decrement Contour (-)">
            (-)
          </button>
          <button type="button" onClick={() => controller()?.estimateNoise()} title="Estimate Noise (T)">
            Noise
          </button>
          {row && (
            <button
              type="button"
              aria-expanded={colorsOpen}
              onClick={() => onColorsOpenChange?.(!colorsOpen)}
              title="2D Colours (Draw ▸ Colours…, k)"
            >
              Colours…
            </button>
          )}
        </div>
      </fieldset>
      {row ? (
        // Kept in the form while hidden: the store keeps writing its fields.
        <div
          role="group"
          aria-label="Colours"
          data-testid="spex-colours"
          hidden={!colorsOpen}
          style={colorsOpen ? rowStyles.popover : { display: "none" }}
          onKeyDown={(e) => {
            if (e.key === "Escape") {
              e.stopPropagation();
              onColorsOpenChange?.(false);
            }
          }}
        >
          {colours}
          <button type="button" onClick={() => onColorsOpenChange?.(false)} style={rowStyles.done}>
            Done
          </button>
        </div>
      ) : (
        colours
      )}
    </form>
  );
}

const styles = {
  panel: { display: "flex", flexDirection: "column", gap: 6, fontSize: 12, width: 220, flexShrink: 0, overflowY: "auto" },
  fieldset: { border: "1px solid #2d333b", borderRadius: 4, margin: 0, padding: "4px 8px 8px", display: "grid", gap: 4 },
  row: { display: "flex", alignItems: "center", justifyContent: "space-between", gap: 6 },
  num: { width: 96, fontFamily: "monospace" },
  small: { width: 96, fontFamily: "monospace" },
  range: { width: 110 },
  buttons: { display: "flex", gap: 4, marginTop: 2 },
} satisfies Record<string, CSSProperties>;

/** The one-line layout of the command row. */
const rowStyles = {
  panel: { display: "flex", alignItems: "center", fontSize: 12, minWidth: 0 },
  fieldset: { border: "none", margin: 0, padding: 0, display: "flex", alignItems: "center", gap: 8 },
  legend: { position: "absolute", width: 1, height: 1, overflow: "hidden", clipPath: "inset(50%)" },
  row: { display: "flex", alignItems: "center", gap: 4 },
  num: { width: 80, fontFamily: "monospace" },
  small: { width: 46, fontFamily: "monospace" },
  buttons: { display: "flex", gap: 4 },
  popover: {
    position: "absolute",
    top: "100%",
    right: 8,
    zIndex: 30,
    display: "grid",
    gap: 6,
    width: 240,
    padding: 8,
    background: "#1c2128",
    border: "1px solid #2d333b",
    borderRadius: 6,
    boxShadow: "0 8px 24px rgba(0, 0, 0, 0.45)",
  },
  done: { justifySelf: "end" },
} satisfies Record<string, CSSProperties>;
