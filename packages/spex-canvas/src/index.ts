// @spex/canvas: pure TypeScript WebGL2 rendering. No React, no transports.

export {
  AXIS_UNITS,
  type AxisCalibration,
  type AxisTick,
  axisTicks,
  axisTicksInRange,
  type AxisUnit,
  hasCalibration,
  hzToPoint,
  niceTickStep,
  pointToHz,
  pointToPpm,
  pointToUnit,
  ppmToPoint,
  tickDecimals,
  unitText,
  unitToPoint,
  viewportToPoint,
} from "./axis";
export { Camera2D, type Camera2DOptions, type CameraListener, fullExtent, type ViewRect } from "./camera";
export {
  buildLut,
  classicLut,
  type ColorLut,
  DEFAULT_BACKGROUND,
  DEFAULT_NEGATIVE_RAMP,
  DEFAULT_POSITIVE_RAMP,
  divergingLut,
  gradientLut,
  grayscaleLut,
  type HsvRamp,
  hsvLut,
  hsvToRgb,
  levelColor,
  NMRDRAW_NEGATIVE_RAMP,
  NMRDRAW_POSITIVE_RAMP,
  nmrDrawRamp,
  rampColor,
  type Rgb,
  type Rgba,
} from "./color";
export {
  ContextManager,
  type ContextManagerOptions,
  type DeviceRect,
  type Pane,
  type PaneRect,
  type PaneRenderContext,
  paneToDevice,
  WebGLUnavailableError,
} from "./context-manager";
export {
  DEFAULT_HUD_STYLE,
  formatTick,
  type HudMargins,
  type HudOptions,
  HudOverlay2D,
  type HudMarker,
  type HudStyle,
  type PivotAxis,
} from "./hud";
export {
  contourLevelCoordinate,
  contourLevelHeights,
  contourLevelIndex,
  type ContourLevels,
  DEFAULT_CONTOUR_MULT,
  DEFAULT_NOISE_MULTIPLE,
  defaultContourLevels,
  defaultLevels,
  levelsToReach,
  MAX_DEFAULT_LEVELS,
  type PlaneLevels,
  stepContourLevels,
  validContourLevels,
} from "./levels";
export { Plane2DPane, type Plane2DPaneOptions, type PlaneDrawMode } from "./plane-pane";
export {
  Contour2DShader,
  type ContourStyle,
  DEFAULT_CONTOUR_STYLE,
  Pixmap2DShader,
  type PixmapScale,
} from "./plane-shaders";
export { PlaneViewer } from "./plane-viewer";
export {
  type PlaneSource,
  type PlaneTexture,
  type PlaneTile,
  planTileSpans,
  TexturePool,
  type TexturePoolOptions,
  TILE_OVERLAP,
  type TileSpan,
} from "./texture-pool";
export {
  resolveAlong,
  type TraceAlong,
  type TraceAxis,
  Trace1DRenderer,
  traceOrientation,
  type TraceSpec,
} from "./trace-renderer";
