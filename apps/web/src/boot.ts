/** Spectrum opened at start-up: `?file=...`, else the golden Hello Plane
 * fixture (relative to the server's workspace root). */
export const DEFAULT_SPECTRUM = "2d_real.ft2";

export function initialSpectrumPath(search: string): string {
  return new URLSearchParams(search).get("file") || DEFAULT_SPECTRUM;
}

export type ShellWorkspace =
  | "nmrDraw"
  | "conversion"
  | "overlay"
  | "strips"
  | "plotTab"
  | "seriesFit"
  | "coupling"
  | "imageStack";

/** `?workspace=conversion|overlay|strips|plotTab|seriesFit|coupling|imageStack` starts in that workspace; nmrDraw otherwise. */
export function initialWorkspace(search: string): ShellWorkspace {
  const ws = new URLSearchParams(search).get("workspace");
  if (
    ws === "conversion" ||
    ws === "overlay" ||
    ws === "strips" ||
    ws === "plotTab" ||
    ws === "seriesFit" ||
    ws === "coupling" ||
    ws === "imageStack"
  ) {
    return ws;
  }
  return "nmrDraw";
}

/** Spectrometer directory scanned when the conversion workspace opens (`?dir=`). */
export function initialConversionDir(search: string): string | undefined {
  return new URLSearchParams(search).get("dir") || undefined;
}

/** GDB `.tab` file opened when the Table/XY Plot workspace opens (`?tab=`). */
export function initialTabPath(search: string): string | undefined {
  return new URLSearchParams(search).get("tab") || undefined;
}
