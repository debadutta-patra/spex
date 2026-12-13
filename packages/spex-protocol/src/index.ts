// @spex/protocol: backend-neutral contract shared by both app shells.
//
// This entry point never loads a transport. Apps pick one adapter:
//   apps/web      -> import { HttpDataProvider } from "@spex/protocol/http"
//   apps/desktop  -> import { TauriDataProvider } from "@spex/protocol/tauri"
// and inject it into @spex/ui as a SpectrumDataProvider.

import type { components } from "./generated/openapi";
import type { PlaneFrame } from "./codec";

export * from "./codec";

/** Backend liveness report. Generated from spex-server's OpenAPI spec; the
 * desktop backend returns the same shape (checked in index.test.ts). */
export type HealthResponse = components["schemas"]["HealthResponse"];

/** Calibration of one physical axis (`NMRPIPE_FORMAT_SPEC.md` §3). */
export type AxisMetadata = components["schemas"]["AxisMetadata"];

/** An open spectrum; `axes` are physical X then Y. */
export type SpectrumMetadata = components["schemas"]["SpectrumMetadata"];

/**
 * Everything @spex/ui may ask of a backend. Phase 0 surface; later phases add
 * the methods listed in SYSTEM_ARCHITECTURE.md §3.3.
 */
export interface SpectrumDataProvider {
  health(): Promise<HealthResponse>;
  /** Opens an NMRPipe file. Path rules belong to the backend (the server
   * confines paths to its workspace roots). */
  openSpectrum(path: string): Promise<SpectrumMetadata>;
  /** The 2D plane of an open real 2D spectrum. */
  fetchPlane(id: string): Promise<PlaneFrame>;
}
