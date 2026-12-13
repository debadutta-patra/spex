// TauriDataProvider: the desktop backend over Tauri IPC.
//
// The generated bindings (and with them @tauri-apps/api) load lazily on first
// use, so importing this module outside a Tauri webview has no side effects.

import { WireFormatError, decodeTauriPlaneFrame, type PlaneFrame } from "./codec";
import type { commands as generatedCommands, SpectrumMetadata as TauriSpectrumMetadata } from "./generated/tauri";
import type { HealthResponse, SpectrumDataProvider, SpectrumMetadata } from "./index";

/** The tauri-specta command surface this adapter uses. */
export type TauriCommands = Pick<
  typeof generatedCommands,
  "spexHealth" | "spexOpenSpectrum" | "spexGetPlane"
>;

/**
 * specta types Rust `f64` as `number | null` (serde writes NaN and infinity
 * as null). spex-core rejects non-finite calibration, so a null here is a
 * protocol error rather than data.
 */
export function toSpectrumMetadata(meta: TauriSpectrumMetadata): SpectrumMetadata {
  return {
    ...meta,
    axes: meta.axes.map(({ swHz, origHz, obsMhz, ...rest }) => {
      if (swHz === null || origHz === null || obsMhz === null) {
        throw new WireFormatError(`Axis ${rest.label} has non-finite calibration`);
      }
      return { ...rest, swHz, origHz, obsMhz };
    }),
  };
}

export interface TauriDataProviderOptions {
  /** Injected commands, for tests. Default: the generated tauri-specta bindings. */
  commands?: TauriCommands;
}

export class TauriDataProvider implements SpectrumDataProvider {
  private commandsPromise: Promise<TauriCommands> | null;

  constructor(options: TauriDataProviderOptions = {}) {
    this.commandsPromise = options.commands ? Promise.resolve(options.commands) : null;
  }

  private commands(): Promise<TauriCommands> {
    this.commandsPromise ??= import("./generated/tauri").then((m) => m.commands);
    return this.commandsPromise;
  }

  async health(): Promise<HealthResponse> {
    return (await this.commands()).spexHealth();
  }

  async openSpectrum(path: string): Promise<SpectrumMetadata> {
    return toSpectrumMetadata(await (await this.commands()).spexOpenSpectrum(path));
  }

  async fetchPlane(id: string): Promise<PlaneFrame> {
    return decodeTauriPlaneFrame(await (await this.commands()).spexGetPlane(id));
  }
}
