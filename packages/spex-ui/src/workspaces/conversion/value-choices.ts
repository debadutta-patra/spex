// What the menus beside the widths, frequencies and centers offer: the
// values that `bruker` and `varian` work out from the parameter files, each
// with its source. JEOL data and older servers have none; then the menus have
// conv.tcl's general values.

import type { ConversionSpec } from "@spex/protocol";

import type { ConversionDim } from "./spec-edit";

export type AmbiguousKey = "swHz" | "obsMhz" | "carPpm";

export interface ValueChoice {
  label: string;
  /** What choosing it enters. */
  patch: Partial<ConversionDim>;
}

const GENERAL: Record<AmbiguousKey, readonly number[]> = {
  swHz: [8000, 5000, 2000, 1250],
  obsMhz: [750, 600, 500, 150, 60, 1],
  carPpm: [4.7, 4.71, 4.72, 4.73, 4.74, 4.75, 4.76, 0],
};

const DECIMALS = 3;
/** Shown with a script's decimals, two values are the same. */
const same = (a: number, b: number) => a.toFixed(DECIMALS) === b.toFixed(DECIMALS);

/** The menu of `key` for an axis read as `read`; the values are lined up as in `bruker`. */
export function valueChoices(spec: ConversionSpec, key: AmbiguousKey, read: ConversionDim | null): ValueChoice[] {
  const rows: { value: number; source: string; patch: Partial<ConversionDim> }[] = [];
  const fromFiles = spec.choices?.[key] ?? [];
  if (key === "obsMhz") {
    for (const c of spec.choices?.obsMhz ?? []) {
      // The nucleus and its center belong to a frequency, as in `bruker`.
      rows.push({
        value: c.value,
        source: c.source,
        patch: { obsMhz: c.value, label: c.nucleus, ...(c.carPpm != null && { carPpm: c.carPpm }) },
      });
    }
  } else {
    rows.push(...fromFiles.map((c) => ({ value: c.value, source: c.source, patch: { [key]: c.value } })));
  }
  const general = fromFiles.length === 0;
  if (general) {
    rows.push(...GENERAL[key].filter((v) => read?.[key] !== v).map((v) => ({ value: v, source: "", patch: { [key]: v } })));
  }
  if (read && !rows.some((r) => same(r.value, read[key]))) {
    rows.unshift({ value: read[key], source: "(as read)", patch: { [key]: read[key] } });
  }
  const text = (v: number) => (general ? String(Number(v.toFixed(DECIMALS))) : v.toFixed(DECIMALS));
  const width = Math.max(...rows.map((r) => text(r.value).length));
  return rows.map(({ value, source, patch }) => ({
    label: `${text(value).padStart(general ? 0 : width, "\u00a0")} ${source}`.trimEnd(),
    patch,
  }));
}
