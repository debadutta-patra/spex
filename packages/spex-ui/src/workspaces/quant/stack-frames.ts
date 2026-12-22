// Opens the frames of an image stack as one list of planes: a cube, or a
// `%03d` series of 2D files (which does not open as one spectrum).

import type { PlaneFrame, SpectrumDataProvider } from "@spex/protocol";

/** The largest stack read into memory, in points. */
export const MAX_STACK_POINTS = 64 * 1024 * 1024;

const TEMPLATE = /%(0?)(\d*)d/;

/** File `n` of a one-field template; null when `path` is not one. */
export function frameFile(path: string, n: number): string | null {
  const m = TEMPLATE.exec(path);
  if (!m) {
    return null;
  }
  return path.replace(TEMPLATE, String(n).padStart(Number(m[2] || 0), m[1] === "0" ? "0" : " "));
}

const plane = (provider: SpectrumDataProvider, id: string, k: number) =>
  provider.fetchPlane(id, { xAxis: 0, yAxis: 1, fixedIndices: [0, 0, k, 0], component: "real" });

/** Every frame of `path`, in order; all have the same size. */
export async function readFrames(provider: SpectrumDataProvider, path: string): Promise<PlaneFrame[]> {
  let whole;
  try {
    whole = await provider.openSpectrum(path);
  } catch (err) {
    return readFrameFiles(provider, path, err);
  }
  const [x, y, z] = whole.axes;
  if ((x?.size ?? 1) * (y?.size ?? 1) * (z?.size ?? 1) > MAX_STACK_POINTS) {
    throw new Error(`${path} is too large to show as an image stack`);
  }
  return Promise.all(Array.from({ length: Math.max(1, z?.size ?? 1) }, (_, k) => plane(provider, whole.id, k)));
}

async function readFrameFiles(provider: SpectrumDataProvider, path: string, cause: unknown): Promise<PlaneFrame[]> {
  const frames: PlaneFrame[] = [];
  let points = 0;
  for (let n = 1; ; n++) {
    const file = frameFile(path, n);
    // The series ends at the first number that does not open; with none at
    // all, the template's own error says more.
    const meta = file === null ? null : await provider.openSpectrum(file).catch(() => null);
    if (!meta) {
      if (frames.length === 0) {
        throw cause;
      }
      return frames;
    }
    const frame = await plane(provider, meta.id, 0);
    if (frames[0] && (frames[0].width !== frame.width || frames[0].height !== frame.height)) {
      throw new Error(`${file} is ${frame.width}×${frame.height}, unlike the frames before it`);
    }
    points += frame.data.length;
    if (points > MAX_STACK_POINTS) {
      throw new Error(`${path} is too large to show as an image stack`);
    }
    frames.push(frame);
  }
}
