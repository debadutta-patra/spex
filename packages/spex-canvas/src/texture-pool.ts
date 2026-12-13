// TexturePool: 2D planes as R32F textures, tiled above MAX_TEXTURE_SIZE.
//
// Textures use gl.NEAREST; shaders interpolate by hand (see shaders.ts), since
// linear filtering of float textures needs OES_texture_float_linear, which
// Linux/Mesa drivers often lack (SYSTEM_ARCHITECTURE.md §4).
//
// Tiling: a plane wider or taller than the tile limit is split into tiles that
// overlap by TILE_OVERLAP points. Each tile is drawn only over the point range
// it "owns", whose bilinear neighbours (and one extra point for the screen-
// space derivatives of helper pixels) all lie inside the tile, so seams are
// invisible: a tiled plane renders exactly like an untiled one.

/** Points shared by neighbouring tiles. */
export const TILE_OVERLAP = 2;

/** One tile along one axis: texels [start, start + size), drawn over [ownLo, ownHi]. */
export interface TileSpan {
  start: number;
  size: number;
  /** Point-coordinate range this tile draws (whole-axis edges at -0.5 / n - 0.5). */
  ownLo: number;
  ownHi: number;
}

/**
 * Splits an axis of `n` points into tiles of at most `maxSize` texels. The
 * owned ranges tile [-0.5, n - 0.5] exactly, and every point coordinate in a
 * tile's owned range has both bilinear neighbours plus one more inside it.
 */
export function planTileSpans(n: number, maxSize: number): TileSpan[] {
  if (!(n >= 1) || !Number.isInteger(n)) {
    throw new Error(`Axis size must be a positive integer, got ${n}`);
  }
  if (n <= maxSize) {
    return [{ start: 0, size: n, ownLo: -0.5, ownHi: n - 0.5 }];
  }
  if (!(maxSize > TILE_OVERLAP + 1)) {
    throw new Error(`Tile size ${maxSize} is too small to tile with overlap ${TILE_OVERLAP}`);
  }
  const step = maxSize - TILE_OVERLAP;
  const spans: TileSpan[] = [];
  for (let start = 0; ; start += step) {
    const last = start + maxSize >= n;
    const size = last ? n - start : maxSize;
    spans.push({
      start,
      size,
      ownLo: start === 0 ? -0.5 : start,
      ownHi: last ? n - 0.5 : start + step,
    });
    if (last) {
      break;
    }
  }
  return spans;
}

/** One uploaded tile. `quad` is its owned point-space rect (x0, y0, x1, y1). */
export interface PlaneTile {
  texture: WebGLTexture;
  /** Point index of texel (0, 0). */
  originX: number;
  originY: number;
  width: number;
  height: number;
  quad: [number, number, number, number];
}

/** A plane resident on the GPU. */
export interface PlaneTexture {
  readonly key: string;
  readonly width: number;
  readonly height: number;
  readonly tiles: readonly PlaneTile[];
  /** Bumped on every upload, so renderers can tell the data changed. */
  readonly generation: number;
}

/** What {@link TexturePool.upload} needs: a real, row-major (Y-outer) f32 plane. */
export interface PlaneSource {
  width: number;
  height: number;
  data: Float32Array;
}

interface MutablePlaneTexture {
  key: string;
  width: number;
  height: number;
  tiles: PlaneTile[];
  generation: number;
}

export interface TexturePoolOptions {
  /** Upper bound on tile edges; defaults to (and never exceeds) MAX_TEXTURE_SIZE. */
  maxTileSize?: number;
}

export class TexturePool {
  private readonly planes = new Map<string, MutablePlaneTexture>();
  private readonly tileLimit: number;
  /** Counters for tests and diagnostics. */
  readonly stats = { uploads: 0, texturesCreated: 0 };

  constructor(
    private readonly gl: WebGL2RenderingContext,
    options: TexturePoolOptions = {},
  ) {
    const max = gl.getParameter(gl.MAX_TEXTURE_SIZE) as number;
    this.tileLimit = Math.min(max, options.maxTileSize ?? max);
  }

  /** Largest tile edge this pool uploads. */
  get maxTileSize(): number {
    return this.tileLimit;
  }

  get(key: string): PlaneTexture | undefined {
    return this.planes.get(key);
  }

  /**
   * Uploads (or re-uploads) a plane under `key`. Textures are reused when the
   * size is unchanged. Rows are uploaded bottom-up from row 0, so point y = 0
   * (the highest ppm) is texture row 0.
   */
  upload(key: string, source: PlaneSource): PlaneTexture {
    const { gl } = this;
    const { width, height, data } = source;
    if (data.length < width * height) {
      throw new Error(`Plane has ${data.length} values, expected ${width * height}`);
    }
    let plane = this.planes.get(key);
    const reuse = plane !== undefined && plane.width === width && plane.height === height;
    if (plane && !reuse) {
      this.deleteTiles(plane);
    }
    if (!plane) {
      plane = { key, width, height, tiles: [], generation: 0 };
      this.planes.set(key, plane);
    }
    if (!reuse) {
      plane.width = width;
      plane.height = height;
      plane.tiles = this.createTiles(width, height);
    }

    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 4);
    gl.pixelStorei(gl.UNPACK_ROW_LENGTH, width);
    for (const tile of plane.tiles) {
      gl.pixelStorei(gl.UNPACK_SKIP_PIXELS, tile.originX);
      gl.pixelStorei(gl.UNPACK_SKIP_ROWS, tile.originY);
      gl.bindTexture(gl.TEXTURE_2D, tile.texture);
      gl.texSubImage2D(gl.TEXTURE_2D, 0, 0, 0, tile.width, tile.height, gl.RED, gl.FLOAT, data);
    }
    gl.pixelStorei(gl.UNPACK_ROW_LENGTH, 0);
    gl.pixelStorei(gl.UNPACK_SKIP_PIXELS, 0);
    gl.pixelStorei(gl.UNPACK_SKIP_ROWS, 0);
    gl.bindTexture(gl.TEXTURE_2D, null);
    plane.generation++;
    this.stats.uploads++;
    return plane;
  }

  release(key: string): void {
    const plane = this.planes.get(key);
    if (plane) {
      this.deleteTiles(plane);
      this.planes.delete(key);
    }
  }

  dispose(): void {
    for (const key of [...this.planes.keys()]) {
      this.release(key);
    }
  }

  private createTiles(width: number, height: number): PlaneTile[] {
    const { gl } = this;
    const tiles: PlaneTile[] = [];
    for (const ys of planTileSpans(height, this.tileLimit)) {
      for (const xs of planTileSpans(width, this.tileLimit)) {
        const texture = gl.createTexture();
        gl.bindTexture(gl.TEXTURE_2D, texture);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.NEAREST);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.NEAREST);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
        gl.texStorage2D(gl.TEXTURE_2D, 1, gl.R32F, xs.size, ys.size);
        this.stats.texturesCreated++;
        tiles.push({
          texture,
          originX: xs.start,
          originY: ys.start,
          width: xs.size,
          height: ys.size,
          quad: [xs.ownLo, ys.ownLo, xs.ownHi, ys.ownHi],
        });
      }
    }
    return tiles;
  }

  private deleteTiles(plane: MutablePlaneTexture): void {
    for (const tile of plane.tiles) {
      this.gl.deleteTexture(tile.texture);
    }
    plane.tiles = [];
  }
}
