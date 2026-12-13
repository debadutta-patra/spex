// Minimal reader for 1D NMRPipe files (docs/reference/NMRPIPE_FORMAT_SPEC.md):
// a 512-float FDATA header, then N real floats, then N imaginary floats
// when X is complex.
import { readFileSync } from "node:fs";

const FDATA_BYTES = 2048;
const FDFLTORDER = 2;
const FDSIZE = 99;
const FDQUADFLAG = 106;

export interface Vector1D {
  re: Float32Array;
  im: Float32Array | undefined;
}

export function readPipe1D(path: string | URL): Vector1D {
  const bytes = readFileSync(path);
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const little = Math.abs(view.getFloat32(FDFLTORDER * 4, true) - 2.345) < 1e-4;
  const header = (i: number) => view.getFloat32(i * 4, little);
  const n = header(FDSIZE);
  const real = header(FDQUADFLAG) === 1;
  const floats = (bytes.byteLength - FDATA_BYTES) / 4;
  if (floats !== (real ? n : 2 * n)) {
    throw new Error(`${String(path)}: ${floats} floats for ${n} ${real ? "real" : "complex"} points`);
  }
  const data = new Float32Array(floats);
  for (let i = 0; i < floats; i++) data[i] = view.getFloat32(FDATA_BYTES + i * 4, little);
  return { re: data.subarray(0, n), im: real ? undefined : data.subarray(n) };
}

/** NMRPipe computes in single precision, spex in double: allow 1e-5 of the
 *  reference's largest magnitude (as tests/nmrpipe_parity.rs does). */
export function maxRelativeError(got: Float32Array, want: Float32Array): number {
  if (got.length !== want.length) throw new Error(`length ${got.length} vs ${want.length}`);
  const scale = want.reduce((m, v) => Math.max(m, Math.abs(v)), 1);
  let worst = 0;
  for (let i = 0; i < got.length; i++) {
    worst = Math.max(worst, Math.abs(got[i]! - want[i]!) / scale);
  }
  return worst;
}
