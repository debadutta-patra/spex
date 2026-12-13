// @spex/canvas: pure TypeScript WebGL2 rendering. No React, no transports.

export {
  type AxisCalibration,
  type AxisTick,
  axisTicks,
  pointToPpm,
  ppmToPoint,
  viewportToPoint,
} from "./axis";
export { DEFAULT_NOISE_MULTIPLE, defaultLevels, type PlaneLevels } from "./levels";
export { PlaneViewer, WebGLUnavailableError } from "./plane-viewer";
