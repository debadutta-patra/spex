// The title string nmrDraw shows above its plot, e.g.
// `3D, Plane Series: ./fid/test001.fid (512x2)(22x2)(80x2) 13C=1`:
// dimensions and kind, the file holding the shown plane, each axis's size
// (`x2` for a complex axis) and, for 3D/4D, the plane on Z (and A), or on the
// axes not shown, 1-based.
// A 1D file reads as nmrDraw writes it: `1D File: ./one.ft1 (1024x2)`.

import type { AxisMetadata, SpectrumMetadata } from "@spex/protocol";

import { hiddenAxes, planeIndices } from "../state/plane-axes";
import type { PlaneSelection } from "../state/store";

const FIELD = /%(0?)(\d*)d/g;

/** Fills a printf `%d` / `%03d` template's fields in order. */
export function formatTemplate(template: string, values: readonly number[]): string {
  let i = 0;
  return template.replace(FIELD, (_m, zero: string, width: string) => {
    const v = String(values[i++] ?? 0);
    const w = Number(width || 0);
    return zero ? v.padStart(w, "0") : v.padStart(w, " ");
  });
}

/**
 * The file that holds the XY plane shown of a multi-file set (`%03d` or
 * `%02d%03d`), following spex-core's `plane_file`: stored planes run Z inner,
 * A outer, and a complex axis stores two planes per point (each plane of a
 * FID is a point of its own). Another plane runs through many files: the
 * template itself names them.
 */
export function planeFile(meta: SpectrumMetadata, plane: PlaneSelection): string {
  const fields = meta.path.match(FIELD)?.length ?? 0;
  if (fields === 0 || plane.xAxis > 1 || plane.yAxis > 1) {
    return meta.path;
  }
  const z = meta.axes[2];
  const a = meta.axes[3];
  const zStored = z ? z.size * (z.complex ? 2 : 1) : 1;
  const zi = plane.z * (z?.complex ? 2 : 1);
  const ai = plane.a * (a?.complex ? 2 : 1);
  return fields >= 2 ? formatTemplate(meta.path, [ai + 1, zi + 1]) : formatTemplate(meta.path, [ai * zStored + zi + 1]);
}

/** A path as nmrDraw prints it: relative paths start with `./`; absolute ones keep their last directory. */
export function displayPath(path: string): string {
  const parts = path.split(/[\\/]+/).filter(Boolean);
  if (/^([\\/]|[A-Za-z]:)/.test(path)) {
    return `./${parts.slice(-2).join("/")}`;
  }
  return path.startsWith("./") || path.startsWith("../") ? path : `./${parts.join("/")}`;
}

/** Points along an axis: complex points of a complex one, also for the rows of a FID. */
export function axisPoints(axis: AxisMetadata): number {
  return axis.interleaved ? axis.size / 2 : axis.size;
}

/** An axis's size as nmrDraw writes it: `512x2` for 512 complex points. */
export function axisSize(axis: AxisMetadata): string {
  return `${axisPoints(axis)}${axis.complex || axis.interleaved ? "x2" : ""}`;
}

/** `3D, Plane Series: ./fid/test001.fid (512x2)(22x2)(80x2) 13C=1`. */
export function nmrDrawTitle(meta: SpectrumMetadata, plane: PlaneSelection): string {
  const x = meta.axes[0];
  if (meta.dims === 1 && x) {
    return `1D File: ${displayPath(meta.path)} (${x.size}x${x.complex ? 2 : 1})`;
  }
  const multi = !!meta.fileTemplate || /%0?\d*d/.test(meta.path);
  const kind = meta.dims >= 3 ? (multi ? "Plane Series" : "Cube") : "Plane";
  const sizes = meta.axes.map((a) => `(${axisSize(a)})`).join("");
  const planes: string[] = [];
  const at = planeIndices(plane);
  for (const i of meta.dims >= 3 ? hiddenAxes(plane, meta.dims) : []) {
    const axis = meta.axes[i];
    if (axis) {
      planes.push(`${axis.label}=${at[i]! + 1}`);
    }
  }
  const file = displayPath(planeFile(meta, plane));
  return [`${meta.dims}D, ${kind}: ${file} ${sizes}`, ...planes].join(" ");
}
