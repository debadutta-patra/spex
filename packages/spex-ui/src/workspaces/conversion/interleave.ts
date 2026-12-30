// Several experiments recorded in the rows of one 2D (NOE and NONOE, in-phase
// and anti-phase): the section "Interleaved" of the conversion form
// (docs/specs/INTERLEAVED_2D.md). The backend finds them and writes the
// script; here are the helpers for editing. What is wrong with an entry is
// check.ts's part.

import type { ConversionSpec } from "@spex/protocol";

export type Interleave = NonNullable<ConversionSpec["interleave"]>;
export type InterleaveOrder = Interleave["order"];
export type InterleaveOutput = Interleave["output"];

/** The most experiments, or planes (spex-conv's MAX_EXPERIMENTS). */
export const MAX_EXPERIMENTS = 512;

const PLAIN_OUTPUT = "./test.fid";
const SERIES_OUTPUT = "./fid/test%03d.fid";

/** Whether `spec` is data that can be split: a Bruker 2D without NUS. */
export function canInterleave(spec: ConversionSpec): boolean {
  return spec.vendor === "bruker" && spec.dims.length === 2 && !spec.nus && !spec.tauList;
}

export function defaultNames(count: number): string[] {
  return Array.from({ length: count }, (_, i) => `Exp${i + 1}`);
}

/** `rows` cut to whole groups: two rows for each t1 point of each experiment. */
export function wholeRows(rows: number, count: number): number {
  return Math.floor(rows / (2 * count)) * 2 * count;
}

/** `spec` split as `interleave` says, or as one 2D (null). The proposed output name follows. */
export function withInterleave(spec: ConversionSpec, interleave: Interleave | null): ConversionSpec {
  const [from, to] = interleave ? [PLAIN_OUTPUT, SERIES_OUTPUT] : [SERIES_OUTPUT, PLAIN_OUTPUT];
  const changes = Boolean(spec.interleave) !== Boolean(interleave);
  return { ...spec, interleave, output: changes && spec.output === from ? to : spec.output };
}

/** What the section starts with when it is switched on: what was found, or two experiments. */
export function proposedInterleave(spec: ConversionSpec): Interleave {
  return (
    spec.interleaveFound?.proposal ?? {
      names: defaultNames(2),
      order: "inner",
      rows: wholeRows(spec.dims[1]?.n ?? 0, 2),
      output: "separate",
      coefficients: [],
      tau: null,
    }
  );
}

/** `i` with `count` experiments. `rows` are those recorded, before they were cut for another count. */
export function withExperiments(i: Interleave, count: number, rows: number): Interleave {
  if (count === i.names.length) {
    return i;
  }
  const names = defaultNames(count).map((name, k) => i.names[k] ?? name);
  return {
    ...i,
    names,
    rows: wholeRows(rows, count) || i.rows,
    output: i.output === "sumDifference" && count !== 2 ? "separate" : i.output,
    coefficients: i.coefficients.map((row) => names.map((_, k) => row[k] ?? 0)),
    tau: null,
  };
}

/** `i` with another output; custom coefficients start as those of the output before. */
export function withInterleaveOutput(i: Interleave, output: InterleaveOutput): Interleave {
  const coefficients = output === "custom" && i.coefficients.length === 0 ? planeCoefficients(i) : i.coefficients;
  return { ...i, output, coefficients };
}

/** For each plane, the coefficient of each experiment. */
export function planeCoefficients(i: Interleave): number[][] {
  switch (i.output) {
    case "separate":
      return i.names.map((_, k) => i.names.map((__, j) => (j === k ? 1 : 0)));
    case "sumDifference":
      return [
        [1, 1],
        [1, -1],
      ];
    case "custom":
      return i.coefficients;
  }
}

/** How many planes the script writes. */
export function planeCount(i: Interleave): number {
  return i.output === "separate" ? i.names.length : i.output === "sumDifference" ? 2 : i.coefficients.length;
}

/** Coefficients as text, one line for each plane; null when something is not a number. */
export function parseCoefficients(text: string): number[][] | null {
  const lines = text.split(/[\n;]/).map((l) => l.split(/[\s,]+/).filter(Boolean));
  const rows = lines.filter((l) => l.length > 0).map((l) => l.map((w) => (/^[-+]?(\d+\.?\d*|\.\d+)(e[-+]?\d+)?$/i.test(w) ? Number(w) : NaN)));
  return rows.flat().every(Number.isFinite) ? rows : null;
}

export function formatCoefficients(rows: readonly (readonly number[])[]): string {
  return rows.map((r) => r.join(" ")).join("\n");
}

/**
 * The first rows of the data by experiment and quadrature step, in groups:
 * a group is what repeats (one t1 point), or for the outer order one
 * experiment. Long lists are cut with "…".
 */
export function rowSequence(i: Pick<Interleave, "names" | "order">): string[][] {
  const shown = i.names.length > 4 ? [...i.names.slice(0, 3), "…"] : i.names;
  const row = (name: string, step: number) => (name === "…" ? name : `${name} ${step}`);
  switch (i.order) {
    case "inner":
      return [[1, 2].flatMap((step) => shown.map((name) => row(name, step)))];
    case "middle":
      return [shown.flatMap((name) => (name === "…" ? [name] : [row(name, 1), row(name, 2)]))];
    case "outer":
      return shown.map((name) => (name === "…" ? [name] : [row(name, 1), row(name, 2), "…"]));
  }
}

/** A choice kept for data with the same loops: how to split them, or not to (null). Rows and tau belong to the data. */
export interface InterleaveChoice {
  /** The text of the loops (`interleaveFound.key`). */
  key: string;
  interleave: Pick<Interleave, "names" | "order" | "output" | "coefficients"> | null;
}

export const MAX_INTERLEAVE_CHOICES = 50;

const sameKey = (key: string): string => key.trim().split(/\s+/).join(" ");

/** The choice remembered for the loops of `spec`. Data without interleaved loops, or split already, have none. */
export function rememberedChoice(spec: ConversionSpec, choices: readonly InterleaveChoice[]): InterleaveChoice | undefined {
  const key = spec.interleaveFound?.key;
  return key ? choices.find((c) => c.key === sameKey(key)) : undefined;
}

/** `choices` with the one in `spec`, the latest first; the oldest go. */
export function rememberChoice(spec: ConversionSpec, choices: readonly InterleaveChoice[]): InterleaveChoice[] {
  const found = spec.interleaveFound;
  if (!found) {
    return [...choices];
  }
  const key = sameKey(found.key);
  const i = spec.interleave;
  const choice: InterleaveChoice = {
    key,
    interleave: i ? { names: i.names, order: i.order, output: i.output, coefficients: i.coefficients } : null,
  };
  return [choice, ...choices.filter((c) => c.key !== key)].slice(0, MAX_INTERLEAVE_CHOICES);
}

export function forgetChoice(spec: ConversionSpec, choices: readonly InterleaveChoice[]): InterleaveChoice[] {
  const key = sameKey(spec.interleaveFound?.key ?? "");
  return choices.filter((c) => c.key !== key);
}

/** `spec`, as read, with a remembered choice. */
export function withChoice(spec: ConversionSpec, choice: InterleaveChoice): ConversionSpec {
  const proposal = spec.interleaveFound?.proposal;
  if (!choice.interleave || !proposal) {
    return withInterleave(spec, null);
  }
  const count = choice.interleave.names.length;
  return withInterleave(spec, {
    ...choice.interleave,
    rows: wholeRows(proposal.rows, count),
    tau: proposal.tau?.length === count ? proposal.tau : null,
  });
}

/** Choices from the browser's storage; anything malformed is dropped. */
export function readInterleaveChoices(raw: unknown): InterleaveChoice[] {
  if (!Array.isArray(raw)) {
    return [];
  }
  return raw.filter(isChoice).slice(0, MAX_INTERLEAVE_CHOICES);
}

function isChoice(raw: unknown): raw is InterleaveChoice {
  const { key, interleave } = (raw ?? {}) as Record<string, unknown>;
  if (typeof key !== "string" || !key) {
    return false;
  }
  if (interleave === null) {
    return true;
  }
  const { names, order, output, coefficients } = (interleave ?? {}) as Record<string, unknown>;
  return (
    Array.isArray(names) &&
    names.length >= 2 &&
    names.length <= MAX_EXPERIMENTS &&
    names.every((n) => typeof n === "string") &&
    ["inner", "middle", "outer"].includes(order as string) &&
    ["separate", "sumDifference", "custom"].includes(output as string) &&
    Array.isArray(coefficients) &&
    coefficients.every((r) => Array.isArray(r) && r.every((v) => typeof v === "number"))
  );
}
