// @spex/viewer: spex as a React component, for other web applications. What
// is exported here and in http.ts is all a host can use: keep it small.
// scripts/package.mjs builds the package they install (docs/EMBEDDING.md).

export { setWasmUrl } from "@spex/dsp-wasm";
export type { SpectrumDataProvider } from "@spex/protocol";
export {
  ALL_WORKSPACES,
  createSpexStore,
  type MenuCommand,
  persistSpexStore,
  SPEX_VERSION,
  type SpexStore,
  SpexViewer,
  type SpexViewerHandle,
  type SpexViewerProps,
  type SpexWorkspaceId,
} from "@spex/ui";
