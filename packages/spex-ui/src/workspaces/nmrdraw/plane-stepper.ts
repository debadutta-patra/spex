// PlaneStepper: stepping planes along the axes not shown, with prefetch (P1-07b).
//
// Planes come from `fetchPlane(id, req)` and are uploaded to the shared
// TexturePool under keys like `plane:<id>#<gen>:0,1:0,0,3,0`. At most
// `capacity` (8) planes stay resident; the least recently used one is
// released from the pool when another is added. Prefetching the
// neighbouring planes makes a step a texture switch with no fetch.

import type { PlaneSource, PlaneTexture } from "@spex/canvas";
import type { PlaneFrame, PlaneRequest, SpectrumDataProvider, SpectrumMetadata } from "@spex/protocol";

import { clampPositions, hiddenAxes, planeIndices, POSITION_KEYS, samePlane } from "../../state/plane-axes";
import type { PlaneSelection } from "../../state/store";

export const PLANE_CACHE_SIZE = 8;

/** Anything that can hold textures by key (TexturePool, or a fake in tests). */
export interface TextureStore {
  upload(key: string, source: PlaneSource): PlaneTexture;
  release(key: string): void;
}

export interface CachedPlane {
  key: string;
  frame: PlaneFrame;
  texture: PlaneTexture;
}

/** A least-recently-used map; `onEvict` runs for every entry it drops. */
export class LruCache<V> {
  private readonly map = new Map<string, V>();

  constructor(
    readonly capacity: number,
    private readonly onEvict: (key: string, value: V) => void = () => {},
  ) {
    if (!(capacity >= 1)) {
      throw new Error("LRU capacity must be at least 1");
    }
  }

  get size(): number {
    return this.map.size;
  }

  has(key: string): boolean {
    return this.map.has(key);
  }

  /** The value, marked most recently used. */
  get(key: string): V | undefined {
    const v = this.map.get(key);
    if (v !== undefined) {
      this.map.delete(key);
      this.map.set(key, v);
    }
    return v;
  }

  set(key: string, value: V): void {
    if (this.map.has(key)) {
      this.map.delete(key);
    }
    this.map.set(key, value);
    while (this.map.size > this.capacity) {
      const [oldest, v] = this.map.entries().next().value as [string, V];
      this.map.delete(oldest);
      this.onEvict(oldest, v);
    }
  }

  delete(key: string): void {
    const v = this.map.get(key);
    if (v !== undefined) {
      this.map.delete(key);
      this.onEvict(key, v);
    }
  }

  /** Drops every entry whose key matches. */
  deleteWhere(match: (key: string) => boolean): void {
    for (const key of [...this.map.keys()]) {
      if (match(key)) {
        this.delete(key);
      }
    }
  }

  /** Keys, least recently used first. */
  keys(): string[] {
    return [...this.map.keys()];
  }
}

/** The full request for a plane selection: real plane, the axes not shown fixed. */
export function planeRequest(sel: PlaneSelection): PlaneRequest {
  return { xAxis: sel.xAxis, yAxis: sel.yAxis, fixedIndices: planeIndices(sel), component: "real" };
}

/** Clamps a selection to the spectrum's axes (indices beyond its dimensions are 0). */
export function clampSelection(meta: SpectrumMetadata, sel: PlaneSelection): PlaneSelection {
  return { ...sel, ...clampPositions(meta, sel) };
}

/** `sel` moved by `steps` along a physical axis, inside the spectrum. */
export function stepped(meta: SpectrumMetadata, sel: PlaneSelection, axis: number, steps: number): PlaneSelection {
  const key = POSITION_KEYS[axis]!;
  return clampSelection(meta, { ...sel, [key]: sel[key] + steps });
}

/** The selections one step away along the axes not shown (those that exist). */
export function neighbourSelections(meta: SpectrumMetadata, sel: PlaneSelection): PlaneSelection[] {
  return hiddenAxes(sel, meta.axes.length)
    .flatMap((axis) => [stepped(meta, sel, axis, 1), stepped(meta, sel, axis, -1)])
    .filter((next) => !samePlane(next, sel));
}

export class PlaneStepper {
  private readonly cache: LruCache<CachedPlane>;
  private readonly inflight = new Map<string, Promise<CachedPlane>>();
  /** Bumped per spectrum when its file is replaced, so old keys are never reused. */
  private readonly generations = new Map<string, number>();

  constructor(
    private readonly provider: SpectrumDataProvider,
    private readonly textures: TextureStore,
    capacity = PLANE_CACHE_SIZE,
  ) {
    this.cache = new LruCache(capacity, (key) => this.textures.release(key));
  }

  key(id: string, sel: PlaneSelection): string {
    return `plane:${id}#${this.generations.get(id) ?? 0}:${sel.xAxis},${sel.yAxis}:${planeIndices(sel).join(",")}`;
  }

  /** Resident keys, least recently used first. */
  residentKeys(): string[] {
    return this.cache.keys();
  }

  /** The plane if resident (marks it recently used). */
  peek(id: string, sel: PlaneSelection): CachedPlane | undefined {
    return this.cache.get(this.key(id, sel));
  }

  /** The plane, fetched and uploaded unless resident. */
  get(meta: SpectrumMetadata, sel: PlaneSelection): Promise<CachedPlane> {
    const key = this.key(meta.id, sel);
    const hit = this.cache.get(key);
    if (hit) {
      return Promise.resolve(hit);
    }
    const pending = this.inflight.get(key);
    if (pending) {
      return pending;
    }
    const generation = this.generations.get(meta.id) ?? 0;
    const p = this.provider
      .fetchPlane(meta.id, planeRequest(sel))
      .then((frame) => {
        if ((this.generations.get(meta.id) ?? 0) !== generation) {
          throw new Error("The spectrum changed while its plane was loading");
        }
        if (frame.flags & 1) {
          throw new Error("Complex-interleaved planes are not supported yet");
        }
        const texture = this.textures.upload(key, frame);
        const entry = { key, frame, texture };
        this.cache.set(key, entry);
        return entry;
      })
      .finally(() => this.inflight.delete(key));
    this.inflight.set(key, p);
    return p;
  }

  /** Loads the neighbouring planes in the background; never evicts `sel` itself. */
  prefetch(meta: SpectrumMetadata, sel: PlaneSelection): Promise<void> {
    const targets = neighbourSelections(meta, sel).slice(0, Math.max(0, this.cache.capacity - 1));
    return Promise.allSettled(targets.map((s) => this.get(meta, s))).then(() => {
      // The shown plane must stay resident: touch it last.
      this.cache.get(this.key(meta.id, sel));
    });
  }

  /**
   * Stops reusing the planes of `id` (its file was replaced). Their textures
   * stay until {@link dropStale}, so the plane on screen remains drawable
   * until its replacement is shown.
   */
  invalidate(id: string): void {
    this.generations.set(id, (this.generations.get(id) ?? 0) + 1);
  }

  /** Releases planes from before the last {@link invalidate} of their spectrum. */
  dropStale(): void {
    this.cache.deleteWhere((k) => {
      const m = /^plane:(.*)#(\d+):/.exec(k);
      return !!m && Number(m[2]) !== (this.generations.get(m[1]!) ?? 0);
    });
  }

  /** Releases every plane of `id` (closed spectrum). */
  forget(id: string): void {
    this.cache.deleteWhere((k) => k.startsWith(`plane:${id}#`));
  }

  clear(): void {
    this.cache.deleteWhere(() => true);
  }
}
