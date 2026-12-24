// "Execute Script": render fid.com, write it next to the data (the backend
// stages and renames), expand NUS data into ser_full when the script reads it
// (conv.tcl does that with nusExpand.tcl), run the script as a job, write the
// NUS sampling mask beside the converted FID (conv.tcl's nusExpand.tcl -mask
// step), and report the converted file.
// Transport-neutral: everything goes through the SpectrumDataProvider.

import type { ConversionSpec, JobEvent, JobHandle, SpectrumDataProvider } from "@spex/protocol";

import { dirname } from "../../state/paths";
import { baseName, joinPath } from "./paths";
import { needsNusExpansion } from "./spec-edit";

export { needsNusExpansion };

export interface ConversionRunPaths {
  /** Where the script is written: `dir/scriptName`. */
  scriptPath: string;
  /** The converted file (or `%03d` template) the job writes. */
  outputPath: string;
}

export function conversionRunPaths(dir: string, scriptName: string, spec: ConversionSpec): ConversionRunPaths {
  return { scriptPath: joinPath(dir, scriptName), outputPath: joinPath(dir, spec.output) };
}

/** The folder the script goes to and runs in: that of the data, also when a JEOL `.jdf` file itself was named. */
export function dataFolder(dir: string, spec: ConversionSpec): string {
  const isFile = spec.vendor === "delta" && baseName(dir) === baseName(spec.input);
  return isFile ? dirname(dir) : dir;
}

/** The script on disk, or null when there is none yet (or it cannot be read). */
export async function readScriptOnDisk(provider: SpectrumDataProvider, path: string): Promise<string | null> {
  try {
    return (await provider.readComScript(path)).text;
  } catch {
    return null;
  }
}

export type ConversionRunResult =
  | {
      kind: "finished";
      outputPath: string;
      scriptText: string;
      /** The NUS sampling mask written beside the output (NUS data only). */
      maskPath?: string;
      written: true;
    }
  | { kind: "failed"; message: string; scriptText: string | null; written: boolean }
  | { kind: "cancelled"; scriptText: string; written: true };

export interface ConversionRunOptions {
  dir: string;
  scriptName: string;
  spec: ConversionSpec;
  /** Every job event, `started` first. */
  onEvent?: (ev: JobEvent) => void;
  /** Called once the job is running, with its handle (for cancel). */
  onStarted?: (handle: JobHandle) => void;
}

function errorText(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

/** Emits, writes and runs the script; resolves when the job ends. Never throws. */
export async function writeAndRun(
  provider: SpectrumDataProvider,
  { dir, scriptName, spec, onEvent, onStarted }: ConversionRunOptions,
): Promise<ConversionRunResult> {
  const { scriptPath, outputPath } = conversionRunPaths(dir, scriptName, spec);
  let scriptText: string | null = null;
  /** Whether the file holds `scriptText`. */
  let written = false;
  try {
    scriptText = await provider.emitFidCom(spec);
    scriptText = (await provider.writeComScript(scriptPath, scriptText)).text;
    written = true;
    if (needsNusExpansion(spec)) {
      await provider.expandNus(dir, spec);
    }
    const handle = await provider.runJob({ scriptPath }, (ev) => onEvent?.(ev));
    onStarted?.(handle);
    const last = await handle.done;
    switch (last.kind) {
      case "finished": {
        if (last.exitCode !== 0) {
          return { kind: "failed", message: `${scriptName} exited with status ${last.exitCode}`, scriptText, written };
        }
        if (needsNusExpansion(spec)) {
          const mask = await provider.writeNusMask(dir, spec);
          return { kind: "finished", outputPath, scriptText, maskPath: joinPath(dir, mask), written: true };
        }
        return { kind: "finished", outputPath, scriptText, written: true };
      }
      case "cancelled":
        return { kind: "cancelled", scriptText, written: true };
      case "failed":
        return { kind: "failed", message: last.message, scriptText, written };
      default:
        return { kind: "failed", message: `unexpected last job event: ${last.kind}`, scriptText, written };
    }
  } catch (err) {
    return { kind: "failed", message: errorText(err), scriptText, written };
  }
}
