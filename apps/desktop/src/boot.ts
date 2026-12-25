import type { StartRequest } from "@spex/protocol/tauri";
import type { SpexViewerProps } from "@spex/ui";

/** Opened at start-up in development. Relative paths resolve against
 * `SPEX_DATA_ROOT` (`pnpm dev:desktop` points it at fixtures/golden). */
export const DEFAULT_SPECTRUM = "2d_real.ft2";

type Start = Pick<SpexViewerProps, "file" | "initialWorkspace" | "initialConversionDir">;

/** What the window shows first: the spectrum of the command line (`spex
 * test.ft2`), or the conversion page for raw data (`spex .`). Without either,
 * development builds open the default; an installed app starts empty. */
export async function startView(
  provider: { startRequest(): Promise<StartRequest> },
  dev: boolean = import.meta.env.DEV,
): Promise<Start> {
  const { file, conversionDir } = await provider.startRequest().catch(() => ({ file: null, conversionDir: null }));
  if (conversionDir) {
    return { initialWorkspace: "conversion", initialConversionDir: conversionDir };
  }
  return { file: file ?? (dev ? DEFAULT_SPECTRUM : undefined) };
}
