import { SPEX_VERSION } from "@spex/ui";

export function desktopBootInfo(): string {
  return `spex desktop shell v${SPEX_VERSION}`;
}

/** Opened at start-up. Relative paths resolve against `SPEX_DATA_ROOT`
 * (`pnpm dev:desktop` points it at fixtures/golden). */
export const DEFAULT_SPECTRUM = "2d_real.ft2";
