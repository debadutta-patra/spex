// The WebGL backend of every Playwright run, chosen by SPEX_WEBGL (default:
// swiftshader on CI, gpu elsewhere):
//   gpu          ANGLE on Vulkan with the GPU blocklist ignored: the real driver path.
//   swiftshader  ANGLE's CPU Vulkan implementation: deterministic and needs no GPU,
//                for hosted CI runners.
// Do not add --enable-features=Vulkan: with ANGLE on Vulkan it leaves headless
// Chromium without WebGL2.

export const WEBGL_FLAGS = {
  gpu: ["--use-angle=vulkan", "--ignore-gpu-blocklist"],
  swiftshader: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader"],
} as const;

export const backend = (process.env.SPEX_WEBGL ?? (process.env.CI ? "swiftshader" : "gpu")) as keyof typeof WEBGL_FLAGS;
if (!(backend in WEBGL_FLAGS)) {
  throw new Error(`SPEX_WEBGL must be one of ${Object.keys(WEBGL_FLAGS).join(", ")}; got ${backend}`);
}
