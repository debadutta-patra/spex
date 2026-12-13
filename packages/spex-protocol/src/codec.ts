// Binary wire codec (SYSTEM_ARCHITECTURE.md §3.1 frames, §3.2 strip batches). The Rust encoder is
// `spex_core::wire`; committed cross-language fixtures in fixtures/wire keep
// the two in step.

/** HTTP response headers that describe a binary plane body. */
export const HEADER_DIM_X = "X-Dim-X";
export const HEADER_DIM_Y = "X-Dim-Y";
export const HEADER_NOISE_MAD = "X-Noise-Mad";
/** Frame flags ({@link FLAG_COMPLEX_INTERLEAVED}); absent means 0. */
export const HEADER_FLAGS = "X-Frame-Flags";

/** Length of the Tauri IPC plane-frame header, in bytes. */
export const PLANE_FRAME_HEADER_BYTES = 16;

/** Frame flag bit 0: the payload holds interleaved real/imaginary pairs. */
export const FLAG_COMPLEX_INTERLEAVED = 1;

/** One decoded 2D plane. `data` is row-major, Y-outer and X-inner. */
export interface PlaneFrame {
  width: number;
  height: number;
  /** Median-absolute-deviation noise estimate, or null when the backend sent none. */
  noiseMad: number | null;
  /** Raw frame flags; see {@link FLAG_COMPLEX_INTERLEAVED}. */
  flags: number;
  data: Float32Array;
}

export class WireFormatError extends Error {
  override name = "WireFormatError";
}

function valueCount(width: number, height: number, flags: number): number {
  return width * height * (flags & FLAG_COMPLEX_INTERLEAVED ? 2 : 1);
}

/**
 * Views `byteLength` bytes of `buffer` from `byteOffset` as little-endian f32.
 * Zero-copy when the offset is 4-byte aligned and the platform is
 * little-endian (every target spex supports); otherwise the values are copied.
 */
function viewFloat32LE(buffer: ArrayBufferLike, byteOffset: number, count: number): Float32Array {
  if (byteOffset % 4 === 0 && IS_LITTLE_ENDIAN) {
    return new Float32Array(buffer, byteOffset, count);
  }
  const view = new DataView(buffer, byteOffset, count * 4);
  const out = new Float32Array(count);
  for (let i = 0; i < count; i++) {
    out[i] = view.getFloat32(i * 4, true);
  }
  return out;
}

const IS_LITTLE_ENDIAN = new Uint8Array(new Uint32Array([1]).buffer)[0] === 1;

/** Zero-copy view over a bare little-endian f32 payload of `width x height` values. */
export function decodeFloat32Plane(
  buffer: ArrayBuffer,
  width: number,
  height: number,
  options: { noiseMad?: number | null; flags?: number } = {},
): PlaneFrame {
  const flags = options.flags ?? 0;
  const count = valueCount(width, height, flags);
  if (buffer.byteLength !== count * 4) {
    throw new WireFormatError(
      `Binary plane size mismatch: expected ${count * 4} bytes, got ${buffer.byteLength}`,
    );
  }
  return {
    width,
    height,
    noiseMad: options.noiseMad ?? null,
    flags,
    data: viewFloat32LE(buffer, 0, count),
  };
}

function parseDim(headers: Headers, name: string): number {
  const raw = headers.get(name);
  const value = raw === null ? NaN : Number(raw);
  if (!Number.isInteger(value) || value < 0) {
    throw new WireFormatError(`Missing or invalid ${name} header: ${String(raw)}`);
  }
  return value;
}

/** Decodes an HTTP plane or slice response: bare payload, dimensions,
 * noise and flags in headers. */
export function decodeHttpPlane(body: ArrayBuffer, headers: Headers): PlaneFrame {
  const width = parseDim(headers, HEADER_DIM_X);
  const height = parseDim(headers, HEADER_DIM_Y);
  const rawNoise = headers.get(HEADER_NOISE_MAD);
  const noiseMad = rawNoise === null ? null : Number(rawNoise);
  const flags = headers.get(HEADER_FLAGS) === null ? 0 : parseDim(headers, HEADER_FLAGS);
  return decodeFloat32Plane(body, width, height, { noiseMad, flags });
}

/**
 * What Tauri's `invoke` hands back for a `tauri::ipc::Response`: an ArrayBuffer
 * over the custom IPC protocol, or a plain byte array on the postMessage fallback.
 */
export type TauriBinaryPayload = ArrayBuffer | ArrayBufferView | number[];

function toBytes(payload: unknown): { buffer: ArrayBufferLike; offset: number; length: number } {
  if (payload instanceof ArrayBuffer) {
    return { buffer: payload, offset: 0, length: payload.byteLength };
  }
  if (ArrayBuffer.isView(payload)) {
    return { buffer: payload.buffer, offset: payload.byteOffset, length: payload.byteLength };
  }
  if (Array.isArray(payload) && payload.every((b) => Number.isInteger(b) && b >= 0 && b <= 255)) {
    const bytes = Uint8Array.from(payload as number[]);
    return { buffer: bytes.buffer, offset: 0, length: bytes.byteLength };
  }
  throw new WireFormatError(`Expected binary IPC payload, got ${typeof payload}`);
}

/** Decodes a Tauri IPC plane frame: 16-byte little-endian header, then the payload. */
export function decodeTauriPlaneFrame(payload: unknown): PlaneFrame {
  const { buffer, offset, length } = toBytes(payload);
  if (length < PLANE_FRAME_HEADER_BYTES) {
    throw new WireFormatError(`Plane frame too short for its header: ${length} bytes`);
  }
  const header = new DataView(buffer, offset, PLANE_FRAME_HEADER_BYTES);
  const width = header.getUint32(0, true);
  const height = header.getUint32(4, true);
  const noiseMad = header.getFloat32(8, true);
  const flags = header.getUint32(12, true);
  const count = valueCount(width, height, flags);
  const payloadBytes = length - PLANE_FRAME_HEADER_BYTES;
  if (payloadBytes !== count * 4) {
    throw new WireFormatError(
      `Binary plane size mismatch: header describes ${count * 4} bytes, got ${payloadBytes}`,
    );
  }
  return {
    width,
    height,
    noiseMad,
    flags,
    data: viewFloat32LE(buffer, offset + PLANE_FRAME_HEADER_BYTES, count),
  };
}

/** Length of the strip count that starts a §3.2 batch, in bytes. */
export const STRIP_BATCH_COUNT_BYTES = 4;
/** Length of the header before each strip of a batch, in bytes. */
export const STRIP_HEADER_BYTES = 16;

/** One strip of a §3.2 batch. `data` is row-major, real values. */
export interface StripFrame {
  width: number;
  height: number;
  noiseMad: number;
  data: Float32Array;
}

/**
 * Decodes a packed multi-strip batch (§3.2), identical over HTTP and IPC:
 * u32 count, then per strip u32 width, u32 height, f32 noise, u32 reserved
 * and width x height little-endian f32 values. Strips are views into the
 * received buffer (each payload starts 4-byte aligned).
 */
export function decodeStripBatch(payload: unknown): StripFrame[] {
  const { buffer, offset, length } = toBytes(payload);
  if (length < STRIP_BATCH_COUNT_BYTES) {
    throw new WireFormatError(`Strip batch too short for its count: ${length} bytes`);
  }
  const view = new DataView(buffer, offset, length);
  const count = view.getUint32(0, true);
  const strips: StripFrame[] = [];
  let at = STRIP_BATCH_COUNT_BYTES;
  for (let k = 0; k < count; k++) {
    if (at + STRIP_HEADER_BYTES > length) {
      throw new WireFormatError(`Strip batch truncated in the header of strip ${k}`);
    }
    const width = view.getUint32(at, true);
    const height = view.getUint32(at + 4, true);
    const noiseMad = view.getFloat32(at + 8, true);
    at += STRIP_HEADER_BYTES;
    const values = width * height;
    if (at + values * 4 > length) {
      throw new WireFormatError(`Strip batch truncated in the payload of strip ${k}`);
    }
    strips.push({ width, height, noiseMad, data: viewFloat32LE(buffer, offset + at, values) });
    at += values * 4;
  }
  if (at !== length) {
    throw new WireFormatError(`Strip batch has ${length - at} trailing bytes`);
  }
  return strips;
}
