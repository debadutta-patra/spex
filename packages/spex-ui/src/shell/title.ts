// The title string nmrDraw shows above its plot, e.g.
// `3D, Plane Series: ./fid/test001.fid (512x2)(22x2)(80x2) 13C=1`:
// dimensions and kind, the file holding the shown plane, each axis's size
// (`x2` for a complex axis) and, for 3D/4D, the plane on Z (and A), 1-based.

import type { SpectrumMetadata } from "@spex/protocol";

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
 * The file that holds the plane `(z, a)` of a multi-file set (`%03d` or
 * `%02d%03d`), following spex-core's `plane_file`: stored planes run Z inner,
 * A outer, and a complex axis stores two planes per point.
 */
export function planeFile(meta: SpectrumMetadata, plane: Pick<PlaneSelection, "z" | "a">): string {
  const fields = meta.path.match(FIELD)?.length ?? 0;
  if (fields === 0) {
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

/** `3D, Plane Series: ./fid/test001.fid (512x2)(22x2)(80x2) 13C=1`. */
export function nmrDrawTitle(meta: SpectrumMetadata, plane: Pick<PlaneSelection, "z" | "a">): string {
  const multi = !!meta.fileTemplate || /%0?\d*d/.test(meta.path);
  const kind = meta.dims >= 3 ? (multi ? "Plane Series" : "Cube") : meta.dims === 2 ? "Plane" : "Vector";
  const sizes = meta.axes.map((a) => `(${a.size}${a.complex ? "x2" : ""})`).join("");
  const planes: string[] = [];
  if (meta.dims >= 3 && meta.axes[2]) {
    planes.push(`${meta.axes[2].label}=${plane.z + 1}`);
  }
  if (meta.dims >= 4 && meta.axes[3]) {
    planes.push(`${meta.axes[3].label}=${plane.a + 1}`);
  }
  const file = displayPath(planeFile(meta, plane));
  return [`${meta.dims}D, ${kind}: ${file} ${sizes}`, ...planes].join(" ");
}
