import type { PlaneSource, PlaneTexture } from "@spex/canvas";
import type { PlaneFrame, PlaneRequest, SpectrumDataProvider, SpectrumMetadata } from "@spex/protocol";
import { describe, expect, it } from "vitest";

import { DEFAULT_PLANE } from "../../state/store";
import {
  clampSelection,
  LruCache,
  neighbourSelections,
  PLANE_CACHE_SIZE,
  planeRequest,
  PlaneStepper,
  stepped,
  type TextureStore,
} from "./plane-stepper";

const axis = (size: number) => ({ label: "A", size, swHz: 1000, origHz: 0, obsMhz: 600, complex: false, domain: "freq" as const });
const cube = (nz: number, na = 1): SpectrumMetadata =>
  ({ id: "s1", path: "c%03d.ft3", dims: na > 1 ? 4 : 3, axes: [axis(4), axis(2), axis(nz), ...(na > 1 ? [axis(na)] : [])] }) as SpectrumMetadata;

class FakeTextures implements TextureStore {
  readonly live = new Set<string>();
  uploads = 0;
  upload(key: string, source: PlaneSource): PlaneTexture {
    this.live.add(key);
    this.uploads++;
    return { key, width: source.width, height: source.height, tiles: [], generation: 1 };
  }
  release(key: string): void {
    this.live.delete(key);
  }
}

function fakeProvider(requests: PlaneRequest[]): SpectrumDataProvider {
  return {
    fetchPlane: async (_id: string, req?: PlaneRequest): Promise<PlaneFrame> => {
      requests.push(req!);
      const z = req?.fixedIndices?.[2] ?? 0;
      return { width: 4, height: 2, noiseMad: null, flags: 0, data: new Float32Array(8).fill(z) };
    },
  } as unknown as SpectrumDataProvider;
}

describe("LruCache", () => {
  it("evicts the least recently used entry", () => {
    const evicted: string[] = [];
    const lru = new LruCache<number>(2, (k) => evicted.push(k));
    lru.set("a", 1);
    lru.set("b", 2);
    lru.get("a");
    lru.set("c", 3);
    expect(evicted).toEqual(["b"]);
    expect(lru.keys()).toEqual(["a", "c"]);
    lru.deleteWhere((k) => k === "a");
    expect(evicted).toEqual(["b", "a"]);
    expect(() => new LruCache(0)).toThrow();
  });
});

describe("plane selections", () => {
  it("requests real planes with Z/A fixed", () => {
    expect(planeRequest({ ...DEFAULT_PLANE, z: 3, a: 1 })).toEqual({
      xAxis: 0,
      yAxis: 1,
      fixedIndices: [0, 0, 3, 1],
      component: "real",
    });
    // The axis not shown is fixed, whichever it is.
    const at = { ...DEFAULT_PLANE, x: 9, y: 5, z: 3 };
    expect(planeRequest({ ...at, yAxis: 2 })).toMatchObject({ xAxis: 0, yAxis: 2, fixedIndices: [0, 5, 0, 0] });
    expect(planeRequest({ ...at, xAxis: 1, yAxis: 2 })).toMatchObject({ xAxis: 1, yAxis: 2, fixedIndices: [9, 0, 0, 0] });
  });

  it("steps XZ planes along Y and YZ planes along X", () => {
    const [nx, ny] = cube(8).axes.map((a) => a.size) as [number, number];
    const xz = { ...DEFAULT_PLANE, yAxis: 2, z: 4 };
    expect(neighbourSelections(cube(8), xz)).toEqual(ny > 1 ? [{ ...xz, y: 1 }] : []);
    expect(stepped(cube(8), xz, 1, 1000)).toEqual({ ...xz, y: ny - 1 });
    const yz = { ...DEFAULT_PLANE, xAxis: 1, yAxis: 2, z: 4 };
    expect(neighbourSelections(cube(8), yz)).toEqual(nx > 1 ? [{ ...yz, x: 1 }] : []);
    expect(stepped(cube(8), yz, 0, 1000)).toEqual({ ...yz, x: nx - 1 });
  });

  it("clamps and lists neighbours that exist", () => {
    expect(clampSelection(cube(8), { ...DEFAULT_PLANE, z: 12, a: 3 })).toMatchObject({ z: 7, a: 0 });
    expect(neighbourSelections(cube(8), { ...DEFAULT_PLANE, z: 0 }).map((s) => s.z)).toEqual([1]);
    expect(neighbourSelections(cube(8), { ...DEFAULT_PLANE, z: 4 }).map((s) => s.z)).toEqual([5, 3]);
    expect(neighbourSelections(cube(4, 3), { ...DEFAULT_PLANE, z: 1, a: 1 }).map((s) => [s.z, s.a])).toEqual([
      [2, 1],
      [0, 1],
      [1, 2],
      [1, 0],
    ]);
  });
});

describe("PlaneStepper", () => {
  it("fetches once, prefetches neighbours and keeps at most 8 textures", async () => {
    const requests: PlaneRequest[] = [];
    const textures = new FakeTextures();
    const stepper = new PlaneStepper(fakeProvider(requests), textures);
    const meta = cube(20);

    const first = await stepper.get(meta, DEFAULT_PLANE);
    expect(first.frame.data[0]).toBe(0);
    await stepper.get(meta, DEFAULT_PLANE);
    expect(requests).toHaveLength(1);

    await stepper.prefetch(meta, DEFAULT_PLANE);
    expect(requests.map((r) => r.fixedIndices![2])).toEqual([0, 1]);
    // A prefetched step is a cache hit.
    expect(stepper.peek("s1", { ...DEFAULT_PLANE, z: 1 })?.frame.data[0]).toBe(1);

    for (let z = 0; z < 20; z++) {
      const sel = { ...DEFAULT_PLANE, z };
      await stepper.get(meta, sel);
      await stepper.prefetch(meta, sel);
      expect(textures.live.size).toBeLessThanOrEqual(PLANE_CACHE_SIZE);
      // The shown plane is never the one evicted.
      expect(stepper.residentKeys().at(-1)).toBe(stepper.key("s1", sel));
    }
    expect([...textures.live].sort()).toEqual(stepper.residentKeys().sort());
  });

  it("shares in-flight fetches", async () => {
    const requests: PlaneRequest[] = [];
    const stepper = new PlaneStepper(fakeProvider(requests), new FakeTextures());
    await Promise.all([stepper.get(cube(3), DEFAULT_PLANE), stepper.get(cube(3), DEFAULT_PLANE)]);
    expect(requests).toHaveLength(1);
  });

  it("refetches after invalidate and releases stale textures on dropStale", async () => {
    const requests: PlaneRequest[] = [];
    const textures = new FakeTextures();
    const stepper = new PlaneStepper(fakeProvider(requests), textures);
    const old = await stepper.get(cube(3), DEFAULT_PLANE);
    stepper.invalidate("s1");
    // The old texture stays drawable until the new plane is shown.
    expect(textures.live.has(old.key)).toBe(true);
    const fresh = await stepper.get(cube(3), DEFAULT_PLANE);
    expect(fresh.key).not.toBe(old.key);
    expect(requests).toHaveLength(2);
    stepper.dropStale();
    expect([...textures.live]).toEqual([fresh.key]);
    stepper.forget("s1");
    expect(textures.live.size).toBe(0);
  });

  it("rejects complex-interleaved planes", async () => {
    const provider = {
      fetchPlane: async () => ({ width: 1, height: 1, noiseMad: null, flags: 1, data: new Float32Array(2) }),
    } as unknown as SpectrumDataProvider;
    await expect(new PlaneStepper(provider, new FakeTextures()).get(cube(2), DEFAULT_PLANE)).rejects.toThrow(/Complex/);
  });
});
