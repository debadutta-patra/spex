import { SPEX_VERSION } from "@spex/ui";

export function bootInfo(): string {
  return `spex web shell v${SPEX_VERSION}`;
}

/** Spectrum opened at start-up: `?file=...`, else the golden Hello Plane
 * fixture (relative to the server's workspace root). */
export const DEFAULT_SPECTRUM = "2d_real.ft2";

export function initialSpectrumPath(search: string): string {
  return new URLSearchParams(search).get("file") || DEFAULT_SPECTRUM;
}
