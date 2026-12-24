// The counts of `nmrPipe -verb` and its converters, as stages of a job:
// `FT  16 of 128  15N`, `XY Plane: 32 of 76`, `Plane 17 of 76`.

export interface Count {
  /** What counts: `FT`, `XY Plane`. */
  name: string;
  /** The axis, or "". */
  label: string;
  done: number;
  total: number;
}

export interface Stage extends Count {
  /** When it last counted, in ms. */
  updated: number;
}

/** A count, or null: `Partition: Plane 1 to 76 of 76` says a range, not how far it is. */
export function parseCount(line: string): Count | null {
  const m = /^\s*([A-Za-z][^\d]*?):?\s+(\d+) of (\d+)(?:\s+(\S+))?\s*$/.exec(line);
  if (!m || / to$/.test(m[1]!)) {
    return null;
  }
  const done = Number(m[2]);
  const total = Number(m[3]);
  return total > 0 ? { name: m[1]!, label: m[4] ?? "", done, total } : null;
}

/** `FT (15N): 16/128`. */
export function describeStage({ name, label, done, total }: Count): string {
  return `${name}${label ? ` (${label})` : ""}: ${done}/${total}`;
}

/** A stage that has not counted for this long, while others did, is not waited for. */
const QUIET_MS = 3000;

/** The stages of one job, in the order they began. */
export class JobStages {
  private readonly stages: Stage[] = [];

  /**
   * Counts one on. The same function on the same axis is a new stage when it
   * starts again after its end, as in the second pipe of a 3D script; in one
   * pipe the count that is further ahead is kept. Returns the stage and
   * whether it is new.
   */
  count(c: Count, now: number): { stage: Stage; isNew: boolean } {
    const last = this.stages.filter((s) => s.name === c.name && s.label === c.label && s.total === c.total).at(-1);
    if (last && !(last.done >= last.total && c.done < last.done)) {
      last.done = Math.max(last.done, c.done);
      last.updated = now;
      return { stage: last, isNew: false };
    }
    const stage = { ...c, updated: now };
    this.stages.push(stage);
    return { stage, isNew: true };
  }

  /** How far the stages that run now are, by the slowest one, from 0 to 1; null when none counts. */
  fraction(): number | null {
    const newest = Math.max(...this.stages.map((s) => s.updated));
    const running = this.stages.filter((s) => s.done < s.total && s.updated >= newest - QUIET_MS);
    return running.length ? Math.min(...running.map((s) => s.done / s.total)) : null;
  }
}
