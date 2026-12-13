/// <reference types="node" />
// P0-02 acceptance: the same plane decodes to byte-identical Float32Arrays
// whether it arrives as an HTTP body or a Tauri ipc::Response frame. The
// fixtures are written by spex-core's encoder (crates/spex-core/tests/wire_golden.rs).
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

import manifest from "../fixtures/wire/plane.json";
import { HttpDataProvider } from "./http";
import { decodeHttpPlane, decodeTauriPlaneFrame, type PlaneFrame } from "./index";
import { TauriDataProvider, type TauriCommands } from "./tauri";

function fixture(name: string): ArrayBuffer {
  const bytes = readFileSync(new URL(`../fixtures/wire/${name}`, import.meta.url));
  // Copy into a fresh, exactly-sized ArrayBuffer, as fetch and invoke deliver.
  return new Uint8Array(bytes).buffer;
}

const httpHeaders = () =>
  new Headers({
    "Content-Type": "application/octet-stream",
    "X-Dim-X": String(manifest.width),
    "X-Dim-Y": String(manifest.height),
    "X-Noise-Mad": String(manifest.noise_mad),
  });

/** The expected payload, built from the manifest's exact bit patterns. */
function expectedBytes(): Uint8Array {
  const out = new Uint8Array(manifest.bits.length * 4);
  const view = new DataView(out.buffer);
  manifest.bits.forEach((hex, i) => view.setUint32(i * 4, Number.parseInt(hex, 16), true));
  return out;
}

const bytesOf = (plane: PlaneFrame) =>
  new Uint8Array(plane.data.buffer, plane.data.byteOffset, plane.data.byteLength);

function expectMatchesManifest(plane: PlaneFrame) {
  expect(plane.width).toBe(manifest.width);
  expect(plane.height).toBe(manifest.height);
  expect(plane.noiseMad).toBe(manifest.noise_mad);
  expect(plane.flags).toBe(manifest.flags);
  expect(plane.data.length).toBe(manifest.width * manifest.height);
}

describe("cross-language wire fixtures", () => {
  it("decode byte-identically from an HTTP body and a Tauri frame", () => {
    const http = decodeHttpPlane(fixture("plane.http.bin"), httpHeaders());
    const tauri = decodeTauriPlaneFrame(fixture("plane.tauri.bin"));

    expectMatchesManifest(http);
    expectMatchesManifest(tauri);
    expect(bytesOf(http)).toEqual(expectedBytes());
    expect(bytesOf(tauri)).toEqual(bytesOf(http));
  });

  it("keep NaN payloads, signed zeros, infinities and subnormals bit-exact", () => {
    const plane = decodeTauriPlaneFrame(fixture("plane.tauri.bin"));
    expect(Object.is(plane.data[1], -0)).toBe(true);
    expect(plane.data[5]).toBe(2 ** -149);
    expect(plane.data[6]).toBe(Infinity);
    expect(plane.data[7]).toBe(-Infinity);
    expect(new DataView(plane.data.buffer, plane.data.byteOffset + 8 * 4, 4).getUint32(0, true)).toBe(
      0x7fc00001,
    );
  });

  it("are views over the received buffers, not copies", () => {
    const httpBody = fixture("plane.http.bin");
    const tauriFrame = fixture("plane.tauri.bin");
    expect(decodeHttpPlane(httpBody, httpHeaders()).data.buffer).toBe(httpBody);
    const tauri = decodeTauriPlaneFrame(tauriFrame);
    expect(tauri.data.buffer).toBe(tauriFrame);
    expect(tauri.data.byteOffset).toBe(16);
  });

  it("decode identically through both providers", async () => {
    const fetchStub: typeof fetch = async () =>
      new Response(fixture("plane.http.bin"), { status: 200, headers: httpHeaders() });
    const commands: TauriCommands = {
      spexHealth: async () => ({ status: "ok", version: "test" }),
      spexOpenSpectrum: async () => ({ id: "p", path: "p", dims: 2, axes: [] }),
      spexGetPlane: async () => fixture("plane.tauri.bin"),
    };

    const viaHttp = await new HttpDataProvider({ fetch: fetchStub }).fetchPlane("p");
    const viaTauri = await new TauriDataProvider({ commands }).fetchPlane("p");

    expect(bytesOf(viaTauri)).toEqual(bytesOf(viaHttp));
    expect(bytesOf(viaHttp)).toEqual(expectedBytes());
  });
});
