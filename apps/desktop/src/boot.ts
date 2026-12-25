/** Opened at start-up in development. Relative paths resolve against
 * `SPEX_DATA_ROOT` (`pnpm dev:desktop` points it at fixtures/golden). */
export const DEFAULT_SPECTRUM = "2d_real.ft2";

/** The file of the command line (`spex test.ft2`). Without one, development
 * builds open the default; an installed app starts empty. */
export async function startSpectrum(
  provider: { startFile(): Promise<string | null> },
  dev: boolean = import.meta.env.DEV,
): Promise<string | undefined> {
  return (await provider.startFile().catch(() => null)) ?? (dev ? DEFAULT_SPECTRUM : undefined);
}
