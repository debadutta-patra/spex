// The table that names the strips' peaks when the user names none, as nmrDraw
// does it: the peaks of the cube's projection onto its root axes (HN and 15N),
// in `hn.proj.tab` where the processing script is.

import type { GdbTable, SpectrumDataProvider, SpectrumMetadata } from "@spex/protocol";

import { baseName, dirname, joinPath } from "../../state/paths";
import { isNotFound } from "../nmrdraw/proc-form";
import { rootPair, type StripAxes } from "./model";

/** nmrDraw's name for it. */
export const ROOT_TABLE = "hn.proj.tab";

/** Folders that basicFT's and the NUS scripts put a cube's planes in, beside the script. */
const CUBE_FOLDER = /^((ft|lp|ist|rist|smile|hmsist|nesta|maxent)(_nonuszf)?(_us)?)$/i;

export interface RootTable {
  path: string;
  table: GdbTable;
  /** Whether it was there already. */
  found: boolean;
}

/** Where the table of the cube at `path` is written. */
export function rootTablePath(path: string): string {
  const dir = dirname(path);
  return joinPath(CUBE_FOLDER.test(baseName(dir)) ? dirname(dir) : dir, ROOT_TABLE);
}

/** The `hn.proj.tab` that belongs to the cube at `path`, or null. */
export async function findRootTable(provider: SpectrumDataProvider, path: string): Promise<RootTable | null> {
  const own = rootTablePath(path);
  const beside = joinPath(dirname(path), ROOT_TABLE);
  const above = joinPath(dirname(dirname(path)), ROOT_TABLE);
  for (const candidate of new Set([own, beside, above])) {
    try {
      return { path: candidate, table: await provider.readGdbTable(candidate), found: true };
    } catch (e) {
      // The folder above may be one that the server does not serve.
      if (candidate === own && !isNotFound(e)) {
        throw e;
      }
    }
  }
  return null;
}

/** Picks the peaks of the cube's projection, for strips along `axes`, and writes them over the table that is there. */
export async function makeRootTable(provider: SpectrumDataProvider, meta: SpectrumMetadata, path: string, axes: StripAxes): Promise<RootTable> {
  if (meta.dims !== 3) {
    throw new Error(`Name a root table: spex makes one only for a 3D spectrum, and ${baseName(path)} is ${meta.dims}D`);
  }
  const { pair, names } = rootPair(meta, axes);
  const picked = await provider.pickPeaks(meta.id, { projection: pair });
  if (picked.rows.length === 0) {
    throw new Error(`No peaks found in the ${names} projection: name a root table`);
  }
  const target = rootTablePath(path);
  return { path: target, table: await provider.writeGdbTable(target, picked), found: false };
}
