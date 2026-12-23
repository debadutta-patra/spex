// One plane of a series (`mask/test002.fid`), as a file chooser offers it.
// A script needs the series (`mask/test%03d.fid`), which File ▸ Open takes
// in its place too: the backend tells from the header and the files beside it.

import type { SpectrumDataProvider } from "@spex/protocol";

import { baseName, dirname, joinPath } from "../../state/paths";

/**
 * The `%03d` series the file at `path` is one plane of, else `path`. The file
 * is opened to find out, and closed again unless `isOpen` says it is in use.
 */
export async function seriesOf(
  provider: Pick<SpectrumDataProvider, "openSpectrum" | "closeSpectrum">,
  path: string,
  isOpen: (id: string) => boolean,
): Promise<string> {
  const plane = baseName(path);
  if (plane.includes("%") || !/\d/.test(plane)) {
    return path;
  }
  try {
    const meta = await provider.openSpectrum(path);
    if (!isOpen(meta.id)) {
      await provider.closeSpectrum(meta.id).catch(() => undefined);
    }
    // The name only: the backend's folder may be another way to write this one.
    const series = baseName(meta.path);
    return isPlaneOf(plane, series) ? joinPath(dirname(path), series) : path;
  } catch {
    // Not a spectrum: the field keeps the name, as if it had been typed.
    return path;
  }
}

/** `test002.fid` is a plane of `test%03d.fid`. */
function isPlaneOf(plane: string, series: string): boolean {
  const field = /%0(\d+)d/.exec(series);
  if (!field) {
    return false;
  }
  const head = series.slice(0, field.index);
  const tail = series.slice(field.index + field[0].length);
  const digits = plane.slice(head.length, plane.length - tail.length);
  return plane.startsWith(head) && plane.endsWith(tail) && digits.length === Number(field[1]) && /^\d+$/.test(digits);
}
