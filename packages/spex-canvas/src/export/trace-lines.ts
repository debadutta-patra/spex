// The polylines of a 1D trace on an exported page. A long FID has far more
// points than a page can show, so each narrow column of the page keeps only
// its smallest and largest value: the drawn outline stays, and no peak is lost.

/** Columns per pt of page width. A line is about 0.9 pt wide, so a quarter of a pt cannot be seen. */
export const TRACE_COLUMNS_PER_PT = 4;

interface PageRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface TraceGeometry {
  data: Float32Array;
  /** Point index of `data[0]`. Default 0. */
  firstIndex?: number | undefined;
  /** Point indices at the left and right edge of the plot. */
  along: readonly [number, number];
  /** Values at the bottom and top of the plot. */
  valueRange: readonly [number, number];
}

/**
 * The part of a trace over `plot`, in page coordinates (y down). The first and
 * last segment reach past the plot, whose clip cuts them. A value that is not
 * finite interrupts the line.
 */
export function traceLines(trace: TraceGeometry, plot: PageRect): Array<Array<[number, number]>> {
  const { data, firstIndex = 0, along, valueRange } = trace;
  const span = along[1] - along[0];
  const height = valueRange[1] - valueRange[0];
  if (data.length < 2 || !Number.isFinite(span) || span === 0 || !Number.isFinite(height) || height === 0) {
    return [];
  }
  const first = Math.max(0, Math.floor(Math.min(...along) - firstIndex));
  const last = Math.min(data.length - 1, Math.ceil(Math.max(...along) - firstIndex));
  const pageX = (i: number) => plot.x + ((i + firstIndex - along[0]) / span) * plot.width;
  const pageY = (v: number) => plot.y + (1 - (v - valueRange[0]) / height) * plot.height;

  const columns = Math.ceil(plot.width * TRACE_COLUMNS_PER_PT);
  const reduce = last - first + 1 > 2 * columns;
  const lines: Array<Array<[number, number]>> = [];
  let line: Array<[number, number]> = [];
  let column = 0;
  /** The points of the column's smallest and largest value; -1 before its first point. */
  let low = -1;
  let high = -1;

  const endColumn = () => {
    if (low < 0) {
      return;
    }
    const [a, b] = low < high ? [low, high] : [high, low];
    line.push([pageX(a), pageY(data[a]!)]);
    if (b !== a) {
      line.push([pageX(b), pageY(data[b]!)]);
    }
    low = high = -1;
  };
  const endLine = () => {
    endColumn();
    if (line.length > 1) {
      lines.push(withinBand(line, plot.y - plot.height, plot.y + 2 * plot.height));
    }
    line = [];
  };

  for (let i = first; i <= last; i++) {
    const v = data[i]!;
    if (!Number.isFinite(v)) {
      endLine();
      continue;
    }
    const at = reduce ? Math.floor((pageX(i) - plot.x) * TRACE_COLUMNS_PER_PT) : i;
    if (at !== column) {
      endColumn();
      column = at;
    }
    if (low < 0) {
      low = high = i;
    } else if (v < data[low]!) {
      low = i;
    } else if (v > data[high]!) {
      high = i;
    }
  }
  endLine();
  return lines;
}

/**
 * Cuts `line` at two heights well outside the plot. Zoomed in on the noise, a
 * peak would otherwise reach coordinates that PDF viewers cannot hold (PDF 1.4
 * allows ±32767). What lies between the heights keeps its exact place.
 */
function withinBand(line: Array<[number, number]>, top: number, bottom: number): Array<[number, number]> {
  const out: Array<[number, number]> = [];
  let from: [number, number] | null = null;
  for (const to of line) {
    if (from) {
      const [x0, y0]: [number, number] = from;
      for (const edge of to[1] > y0 ? [top, bottom] : [bottom, top]) {
        if ((y0 - edge) * (to[1] - edge) < 0) {
          out.push([x0 + ((to[0] - x0) * (edge - y0)) / (to[1] - y0), edge]);
        }
      }
    }
    out.push([to[0], Math.min(Math.max(to[1], top), bottom)]);
    from = to;
  }
  return out;
}
