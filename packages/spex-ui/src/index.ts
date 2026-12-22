export type SpexWorkspaceId =
  | "nmrDraw"
  | "conversion"
  | "overlay"
  | "strips"
  | "plotTab"
  | "seriesFit"
  | "coupling"
  | "imageStack";

export const SPEX_VERSION = "0.1.0";

export * from "./keymap";
export * from "./state";
export { DevProfiler, type SpexDevStats } from "./dev/DevProfiler";
export {
  DEFAULT_COM_SCRIPT,
  type NmrDrawDebugHandle,
  NmrDrawWorkspace,
  type NmrDrawWorkspaceProps,
} from "./workspaces/nmrdraw/NmrDrawWorkspace";
export {
  buildTrialScript,
  type ComStage,
  parseComPipelines,
  psForDim,
  scriptInput,
  trialChainFromScript,
} from "./workspaces/nmrdraw/com-script";
export { comLanguage } from "./workspaces/nmrdraw/com-language";
export { MacroEditor, type MacroEditorProps } from "./workspaces/nmrdraw/MacroEditor";
export { PhasingRow, type PhasingRowProps } from "./workspaces/nmrdraw/PhasingRow";
export { NmrDrawPane } from "./workspaces/nmrdraw/plane-pane";
export { LruCache, PLANE_CACHE_SIZE, planeRequest, PlaneStepper } from "./workspaces/nmrdraw/plane-stepper";
export { psFromPivot, type Slice, SliceOverlay } from "./workspaces/nmrdraw/slice-overlay";
export { type EditorBridge, type NmrDrawTools } from "./workspaces/nmrdraw/tools";
export { TRIAL_OUTPUT, TrialPanel, type TrialPanelProps } from "./workspaces/nmrdraw/TrialPanel";
export { ContourPanel, type ContourPanelProps, formatLevel } from "./workspaces/nmrdraw/ContourPanel";
export {
  defaultMouseMode,
  modeTitle,
  MOUSE_MODES,
  type MouseMode,
  sliceAxes,
} from "./workspaces/nmrdraw/mouse-modes";
export { lutByName, PLOT_MARGINS, PlaneController, type PlaneControllerOptions } from "./workspaces/nmrdraw/plane-controller";
export * from "./workspaces/conversion";
export * from "./workspaces/coupling";
export * from "./workspaces/imagestack";
export * from "./workspaces/overlay";
export * from "./workspaces/plottab";
export * from "./workspaces/seriesfit";
export * from "./workspaces/strips";
export * from "./shell";
