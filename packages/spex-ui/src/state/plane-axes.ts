// Where the shown plane stands along the axes that are not on the plot.
//
// A selection keeps one position for each physical axis (0 = X … 3 = A). The
// positions of the two plotted axes have no meaning while they are plotted;
// they are kept, so that going back to a plane shows the same one. The first
// axis not plotted is what the wheel, the page keys and the Z field step
// (Z for XY planes, Y for XZ, X for YZ), the second is the A field's.

import type { SpectrumMetadata } from "@spex/protocol";

import type { PlaneSelection } from "./store";

/** The selection's position field for each physical axis. */
export const POSITION_KEYS = ["x", "y", "z", "a"] as const;

/** The physical axes not shown on the plot: nmrDraw's Z, then A. */
export function hiddenAxes(sel: Pick<PlaneSelection, "xAxis" | "yAxis">, dims = 4): number[] {
  return [0, 1, 2, 3].filter((a) => a < dims && a !== sel.xAxis && a !== sel.yAxis);
}

/** Point indices on every physical axis (`[x, y, z, a]`), 0 on the plotted ones, as plane requests fix them. */
export function planeIndices(sel: PlaneSelection): [number, number, number, number] {
  const at = (axis: number) => (axis === sel.xAxis || axis === sel.yAxis ? 0 : sel[POSITION_KEYS[axis]!]);
  return [at(0), at(1), at(2), at(3)];
}

/** The positions along the first and the second axis not shown, e.g. `3,0` (the canvases' `data-plane`). */
export function planeLabel(sel: PlaneSelection): string {
  const at = planeIndices(sel);
  return hiddenAxes(sel)
    .map((axis) => at[axis])
    .join(",");
}

/** Whether two selections show the same plane. */
export function samePlane(a: PlaneSelection, b: PlaneSelection): boolean {
  return a.xAxis === b.xAxis && a.yAxis === b.yAxis && planeLabel(a) === planeLabel(b);
}

/** The position fields of `sel`, each inside its axis (0 where the spectrum has no such axis). */
export function clampPositions(
  meta: Pick<SpectrumMetadata, "axes"> | null | undefined,
  sel: PlaneSelection,
): Pick<PlaneSelection, "x" | "y" | "z" | "a"> {
  const index = (axis: number) => {
    const size = meta?.axes[axis]?.size ?? 1;
    return Math.min(Math.max(0, Math.trunc(sel[POSITION_KEYS[axis]!])), Math.max(0, size - 1));
  };
  return { x: index(0), y: index(1), z: index(2), a: index(3) };
}
