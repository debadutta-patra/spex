# @spex/ui Agent Rules

- **Transport Agnostic:** NEVER import `@tauri-apps/api` or call `fetch()` / `WebSocket` directly. All backend I/O MUST go through the injected `SpectrumDataProvider` from `@spex/protocol`.
- **Hot vs. Cold State:** Keep 60 FPS continuous interactions (cursor readout, zoom box, contour scroll, P0/P1/pivot drag) on the imperative interaction bus—only commit settled values to Zustand.
- **Nothing Lost on Unmount:** A workspace unmounts when another is shown. Edits no file holds and the results of a running job live in kept state (`state/drafts.ts`: `useKeptState`, with a description when unsaved), not in `useState`. Ask (`useConfirm`) before replacing them.
- **Embeddability:** Every workspace and `<SpexViewer/>` must work cleanly when imported by an external web app with zero desktop assumptions.
