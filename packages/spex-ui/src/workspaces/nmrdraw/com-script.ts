// Client-side reading of NMRPipe `.com` scripts, for the macro editor's
// two-way PS sync and the 1D trial Proc menu.
//
// Patching stays on the backend (`patchComPs`, spex-runner `script_ast`);
// this module only reads. Its dimension tracking mirrors `script_ast`:
// `TP`/`YTP`/`XY2YX` swap X and Y, `ZTP`/`XYZ2ZYX` X and Z, `ATP`/`XYZA2AYZX`
// X and A, and `xyz2pipe -x|-y|-z|-a` restarts from that axis.

import { TRIAL_FUNCTIONS, type TrialStep } from "../../state/nmrdraw";

/** One program of a pipeline, e.g. `nmrPipe -fn PS -p0 0.0 -p1 0.0 -di`. */
export interface ComStage {
  program: string;
  /** Words after the program name, unquoted. */
  args: string[];
  /** The `-fn` function name, if any. */
  fn: string | null;
  /** Original dimension the stage acts on (0 = direct/X). */
  dim: number;
  /** 0-based line where the stage's program name is. */
  line: number;
}

interface Word {
  value: string;
  line: number;
}

/** Splits script text into pipelines of stages of words (csh-like: `#` comments, quotes, `\` continuations). */
function tokenize(text: string): Word[][][] {
  const pipelines: Word[][][] = [];
  let stages: Word[][] = [];
  let words: Word[] = [];
  let line = 0;
  let i = 0;
  const endStage = () => {
    if (words.length) {
      stages.push(words);
    }
    words = [];
  };
  const endPipeline = () => {
    endStage();
    if (stages.length) {
      pipelines.push(stages);
    }
    stages = [];
  };
  while (i < text.length) {
    const c = text[i]!;
    if (c === "\\" && text[i + 1] === "\n") {
      i += 2;
      line++;
    } else if (c === "\n" || c === ";") {
      endPipeline();
      if (c === "\n") {
        line++;
      }
      i++;
    } else if (c === "|") {
      endStage();
      i++;
    } else if (c === " " || c === "\t" || c === "\r") {
      i++;
    } else if (c === "#") {
      while (i < text.length && text[i] !== "\n") {
        i++;
      }
    } else {
      const start = line;
      let value = "";
      while (i < text.length && !" \t\r\n|;".includes(text[i]!)) {
        const q = text[i]!;
        if (q === "'" || q === '"') {
          i++;
          while (i < text.length && text[i] !== q) {
            value += text[i]!;
            i++;
          }
          i++;
        } else if (q === "\\" && text[i + 1] === "\n") {
          break;
        } else {
          value += q;
          i++;
        }
      }
      words.push({ value, line: start });
    }
  }
  endPipeline();
  return pipelines;
}

const SWAP: Record<string, number> = { TP: 1, YTP: 1, XY2YX: 1, ZTP: 2, XYZ2ZYX: 2, ATP: 3, XYZA2AYZX: 3 };

/** Every program stage with the dimension it acts on, pipeline by pipeline. */
export function parseComPipelines(text: string): ComStage[][] {
  return tokenize(text).map((pipeline) => {
    let perm = [0, 1, 2, 3];
    return pipeline.map((words) => {
      const program = words[0]!.value.split("/").pop() ?? "";
      const args = words.slice(1).map((w) => w.value);
      if (program === "xyz2pipe") {
        ["-x", "-y", "-z", "-a"].forEach((f, k) => {
          if (args.includes(f)) {
            perm = [0, 1, 2, 3];
            [perm[0], perm[k]] = [perm[k]!, perm[0]!];
          }
        });
      }
      const at = args.indexOf("-fn");
      const fn = at >= 0 ? (args[at + 1] ?? null) : null;
      const dim = perm[0]!;
      const swap = fn ? SWAP[fn] : undefined;
      if (swap !== undefined) {
        [perm[0], perm[swap]] = [perm[swap]!, perm[0]!];
      }
      return { program, args, fn, dim, line: words[0]!.line };
    });
  });
}

function flagNumber(args: string[], flag: string): number | null {
  const at = args.indexOf(flag);
  const v = at >= 0 ? Number(args[at + 1]) : NaN;
  return Number.isFinite(v) ? v : null;
}

/** The phases of the first `PS` stage on `dim` (missing flags read as 0), or null. */
export function psForDim(text: string, dim: number): { p0: number; p1: number } | null {
  for (const stage of parseComPipelines(text).flat()) {
    if (stage.fn === "PS" && stage.dim === dim) {
      return { p0: flagNumber(stage.args, "-p0") ?? 0, p1: flagNumber(stage.args, "-p1") ?? 0 };
    }
  }
  return null;
}

/** The `-in` file of the script's first pipeline that reads one. */
export function scriptInput(text: string): string | null {
  for (const stage of parseComPipelines(text).flat()) {
    const at = stage.args.indexOf("-in");
    if (at >= 0 && stage.args[at + 1]) {
      return stage.args[at + 1]!;
    }
  }
  return null;
}

/**
 * The trial-allowed steps acting on `dim` in the first pipeline that has any
 * (spex-runner `TrialChain::from_script`), without I/O flags.
 */
export function trialChainFromScript(text: string, dim: number): TrialStep[] {
  for (const pipeline of parseComPipelines(text)) {
    const steps: TrialStep[] = [];
    for (const stage of pipeline) {
      if (stage.fn && stage.dim === dim && isTrialFunction(stage.fn) && !SWAP[stage.fn]) {
        const args: string[] = [];
        for (let i = 0; i < stage.args.length; i++) {
          const a = stage.args[i]!;
          if (a === "-fn" || a === "-in" || a === "-out") {
            i++;
          } else if (a !== "-ov" && a !== "-verb") {
            args.push(a);
          }
        }
        steps.push({ fn: stage.fn, args: args.map(cshQuote).join(" ") });
      }
    }
    if (steps.length) {
      return steps;
    }
  }
  return [];
}

export function isTrialFunction(fn: string): fn is TrialStep["fn"] {
  return (TRIAL_FUNCTIONS as readonly string[]).includes(fn);
}

/** spex-runner `fmt_phase`: 4 decimals, at least one fractional digit, no `-0.0`. */
export function fmtPhase(v: number): string {
  const r = Math.round(v * 1e4) / 1e4;
  if (r === 0) {
    return "0.0";
  }
  const s = String(r);
  return s.includes(".") || s.includes("e") ? s : `${s}.0`;
}

/** spex-runner `csh_quote`. */
export function cshQuote(s: string): string {
  return s !== "" && /^[A-Za-z0-9/._\-+%,:=@]+$/.test(s) ? s : `'${s.replace(/'/g, "'\\''")}'`;
}

/** Splits typed arguments into words (quotes group, as csh would). */
export function splitArgs(args: string): string[] {
  return tokenize(args.replace(/\n/g, " ")).flat(2).map((w) => w.value);
}

const UNSAFE_ARG = /[`$;&|<>()\n\\]/;

/** The quadrature of the trial input's X and Y axes. */
export interface TrialInputQuad {
  xComplex: boolean;
  yComplex: boolean;
}

/**
 * `EXT -y1 -yn` bounds that cut 1-based Y row `row` (a complex point when Y
 * is complex) from the trial input. `EXT` counts `FDSPECNUM` units
 * (NMRPIPE_FORMAT_SPEC §4 sizing rule): stored rows when X is complex, so one
 * complex Y point of complex-X data is the stored pair `2k-1..2k`; complex Y
 * points when X is real; points when Y is real.
 */
export function trialRowExt(row: number, { xComplex, yComplex }: TrialInputQuad): [number, number] {
  const k = Math.trunc(row);
  if (!(k >= 1)) {
    throw new Error(`trial row ${row} must be at least 1`);
  }
  return xComplex && yComplex ? [2 * k - 1, 2 * k] : [k, k];
}

export interface TrialScriptOptions {
  /** NMRPipe file the trial reads (relative to the job's cwd). */
  input: string;
  output: string;
  steps: TrialStep[];
  /** For an input with a Y axis: the 1-based row to cut before the steps, and the input's quadrature. */
  row?: { row: number } & TrialInputQuad;
}

/**
 * A csh script running `steps` on `input`, as spex-runner
 * `TrialChain::render` does. With `row`, it first cuts that one row with
 * `EXT` ({@link trialRowExt}), so the output holds just that row (one
 * complex Y point when Y is complex, which spex-core reads as
 * `FDSPECNUM = 1`).
 * Throws on functions outside the trial set or on shell syntax in arguments.
 */
export function buildTrialScript({ input, output, steps, row }: TrialScriptOptions): string {
  if (!steps.length) {
    throw new Error("The trial chain is empty");
  }
  let s = `#!/bin/csh\n\nnmrPipe -in ${cshQuote(input)} \\\n`;
  if (row) {
    const [y1, yn] = trialRowExt(row.row, row);
    s += `| nmrPipe -fn EXT -y1 ${y1} -yn ${yn} \\\n`;
  }
  for (const step of steps) {
    if (!isTrialFunction(step.fn)) {
      throw new Error(`function ${step.fn} is not allowed in a 1D trial chain`);
    }
    if (UNSAFE_ARG.test(step.args) || /['"]/.test(step.args)) {
      throw new Error(`${step.fn}: arguments ${JSON.stringify(step.args)} are not allowed (shell syntax)`);
    }
    const words = splitArgs(step.args);
    const bad = words.find((w) => w === "-in" || w === "-out");
    if (bad !== undefined) {
      throw new Error(`${step.fn}: argument ${JSON.stringify(bad)} is not allowed`);
    }
    s += `| nmrPipe -fn ${step.fn}${words.map((w) => ` ${cshQuote(w)}`).join("")} \\\n`;
  }
  s += `   -ov -out ${cshQuote(output)}\n`;
  return s;
}

/** Directory part of a path ("" for a bare name). */
export function dirname(path: string): string {
  const at = path.lastIndexOf("/");
  return at < 0 ? "" : at === 0 ? "/" : path.slice(0, at);
}

/** Joins a directory and a relative name. */
export function joinPath(dir: string, name: string): string {
  if (!dir || name.startsWith("/")) {
    return name;
  }
  return dir.endsWith("/") ? dir + name : `${dir}/${name}`;
}

/**
 * `path` relative to the directory `dir` (a chooser's answer as a field
 * value): `name` beside it, `sub/name` below it, `../name` above it. Both
 * must be absolute, or both relative to the same root (the server's form);
 * otherwise `path` comes back unchanged.
 */
export function relativePath(dir: string, path: string): string {
  const absolute = path.startsWith("/");
  if (absolute !== dir.startsWith("/")) {
    return path;
  }
  const parts = (p: string) => p.split("/").filter((s) => s && s !== ".");
  const from = parts(dir);
  const to = parts(path);
  if (from.includes("..") || to.includes("..")) {
    return path;
  }
  let same = 0;
  while (same < from.length && same < to.length - 1 && from[same] === to[same]) {
    same++;
  }
  return [...from.slice(same).map(() => ".."), ...to.slice(same)].join("/");
}

/** A changed line: 0-based `line`, old and new text (the `patchComPs` diff shape). */
export interface LineChange {
  line: number;
  old: string;
  new: string;
}

/**
 * Line-by-line changes between two texts with the same number of lines
 * (PS patches never add or remove lines); null when the line counts differ.
 */
export function lineDiff(before: string, after: string): LineChange[] | null {
  const a = before.split("\n");
  const b = after.split("\n");
  if (a.length !== b.length) {
    return null;
  }
  const out: LineChange[] = [];
  a.forEach((line, i) => {
    if (line !== b[i]) {
      out.push({ line: i, old: line, new: b[i]! });
    }
  });
  return out;
}
