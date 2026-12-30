// The checker of the conversion form: every entry has a type and a range, and
// "Execute Script" is refused while one of them is wrong. NMRPipe's own
// `bruker` checks nothing, and the converters take what they get: bruk2pipe
// reads "7500.abc" as 7500, "H2O" as 0 and SW 0 as it is, writes a wrong
// header and reports success; sizes beyond the end of the data make it stop
// and its pipeline wait for ever (observed with NMRPipe 12.6).
//
// Errors are what cannot give a right file; anything merely unusual is a
// warning. The backend's emitter refuses the same values
// (spex-conv/src/emitter.rs); spex-conv/tests/data/entries.json holds both
// to one list. What only the form knows is checked only here: text that is
// no number, the script's name, and the size of the data file.

import type { ConversionSpec } from "@spex/protocol";

import { MAX_EXPERIMENTS, planeCount } from "./interleave";
import {
  AXIS_NAMES,
  type ConversionDim,
  convertedSize,
  isComplexMode,
  needsNusExpansion,
  seriesAxis,
} from "./spec-edit";

export type ConversionMessageLevel = "error" | "warning" | "info";

export interface ConversionMessage {
  level: ConversionMessageLevel;
  text: string;
  /** The entry it is about, as in `Drafts`; absent when it is about the data. */
  entry?: string;
}

/**
 * Entries whose text is not a value of their type, by path (`dims.1.swHz`,
 * `scale`, `temperature`, `tauList`). The spec keeps the last good value.
 */
export type Drafts = Readonly<Record<string, string>>;

/** The rows of the parameter table: `bruker`'s names, and the flag in the script. */
export const AXIS_ENTRIES: readonly { key: keyof ConversionDim; name: string; unit?: string; flag: string; title: string }[] = [
  { key: "n", name: "Total Points", unit: "R+I", flag: "N", title: "Points stored in the file, real and imaginary ones counted" },
  { key: "t", name: "Valid Points", flag: "T", title: "Points with data: complex ones for complex axes, so at most half the total points" },
  { key: "mode", name: "Acquisition Mode", flag: "MODE", title: "How the axis was recorded" },
  { key: "swHz", name: "Spectral Width", unit: "Hz", flag: "SW", title: "Full spectral width" },
  { key: "obsMhz", name: "Observe Freq", unit: "MHz", flag: "OBS", title: "Observe frequency" },
  { key: "carPpm", name: "Center Position", unit: "ppm", flag: "CAR", title: "Position of the carrier, the center of the spectrum" },
  { key: "label", name: "Axis Label", flag: "LAB", title: "Name of the axis: one word, unique, at most 8 characters" },
];

const FILTER_NAMES: Record<string, string> = { decim: "DECIM", dspfvs: "DSPFVS", grpdly: "GRPDLY" };
const NAMES: Record<string, string> = {
  input: "Spectrometer Input",
  output: "Output Template",
  scriptName: "Output Script",
  scale: "Intensity Scale",
  temperature: "Temperature",
  tauList: "Tau Values",
  interleave: "Interleaved",
  "interleave.count": "Number of Experiments",
  "interleave.rows": "Rows to Split",
  "interleave.output": "Interleaved Output",
  "interleave.coefficients": "Coefficients",
  "interleave.tau": "Tau of Each Experiment",
};

/** What the page calls the entry at `path`: "Y Spectral Width". */
export function entryName(path: string): string {
  const axis = /^dims\.(\d)\.(\w+)$/.exec(path);
  if (axis) {
    return `${AXIS_NAMES[Number(axis[1])]} ${AXIS_ENTRIES.find((e) => e.key === axis[2])?.name ?? axis[2]}`;
  }
  const experiment = /^interleave\.names\.(\d+)$/.exec(path);
  if (experiment) {
    return `Name of Experiment ${Number(experiment[1]) + 1}`;
  }
  const filter = /^options\.digitalFilter\.(\w+)$/.exec(path);
  return (filter && FILTER_NAMES[filter[1]!]) || NAMES[path] || path;
}

/** A decimal number, as both JavaScript and Rust read it; null for any other text. */
export function parseNumber(text: string): number | null {
  const t = text.trim();
  if (!/^[-+]?(\d+\.?\d*|\.\d+)(e[-+]?\d+)?$/i.test(t)) {
    return null;
  }
  const v = Number(t);
  return Number.isFinite(v) ? v : null;
}

/** As `parseNumber`, and whole. */
export function parseWhole(text: string): number | null {
  const v = parseNumber(text);
  return v !== null && Number.isInteger(v) ? v : null;
}

/** Entries that take whole numbers only. */
export function isWholeEntry(path: string): boolean {
  return /^(dims\.\d\.[nt]|interleave\.(count|rows))$/.test(path);
}

function notANumber(path: string, text: string): string {
  const t = text.trim();
  if (!t) {
    return "is empty.";
  }
  const shown = `"${t.length > 24 ? `${t.slice(0, 24)}…` : t}"`;
  if (/^[-+]?\d*,\d+$/.test(t)) {
    return `${shown} is not a number: write the decimal point as "."`;
  }
  if (path === "interleave.coefficients") {
    return `${shown} is not a table of numbers: one line for each plane, one number for each experiment.`;
  }
  if (path === "tauList" || path === "interleave.tau") {
    return `${shown} is not a list of numbers (units s, m and u are allowed: 20m).`;
  }
  if (isWholeEntry(path)) {
    return `${shown} is not a whole number.`;
  }
  return `${shown} is not a number.`;
}

/** The largest size of an axis (spex-conv's MAX_POINTS). */
const MAX_POINTS = 2 ** 24;

/** Files a spectrometer writes: neither the script nor its output may replace them. */
const RECORDED = /^(ser|fid|ser_full|procpar|nuslist|pulseprogram|vdlist|vclist|fq1list|acqu[234]?s?)$/i;

const pathParts = (path: string): string[] =>
  path
    .split("/")
    .filter((p) => p && p !== ".")
    .map((p) => p.toLowerCase());

/** Whether writing `output` replaces recorded data or needs a folder of the input's name. */
function overwrites(input: string, output: string): boolean {
  const source = pathParts(input);
  const target = pathParts(output);
  return (
    (target.length === 1 && RECORDED.test(target[0]!)) || (source.length > 0 && source.every((part, i) => target[i] === part))
  );
}

/** As spex-conv's `check_output`: a plain path, or one with fields such as `%03d`. */
const PLAIN = String.raw`[\p{L}\p{N}/._\-+,:=@]*`;
const OUTPUT = new RegExp(String.raw`^(?!-)${PLAIN}(%(0\d{0,2})?d${PLAIN})*$`, "u");

type Nucleus = "1H" | "13C" | "15N" | "31P";
/** Frequency relative to ¹H (spex-conv's `xi_ratio`) and the carriers one can expect, ppm. */
const NUCLEI: Record<Nucleus, { label: RegExp; ratio: number; ppm: [number, number] }> = {
  "1H": { label: /^(1H|H1|H|HN|HA|HB|HAHB)([xyza]|-\w+)?$/i, ratio: 1, ppm: [-20, 30] },
  "13C": { label: /^(13C|C13|C|CA|CB|CO|CACB)[xyz]?$/i, ratio: 0.25144953, ppm: [-50, 300] },
  "15N": { label: /^(15N|N15|N)[xyza]?$/i, ratio: 0.101329118, ppm: [-100, 500] },
  "31P": { label: /^(31P|P31|P)[xyza]?$/i, ratio: 0.40480864, ppm: [-300, 300] },
};

function nucleusOf(label: string): Nucleus | null {
  return (Object.keys(NUCLEI) as Nucleus[]).find((n) => NUCLEI[n].label.test(label.trim())) ?? null;
}

export interface CheckContext {
  drafts?: Drafts;
  scriptName?: string;
  /** Size of the input file; null when there is none, undefined when it is not known. */
  inputBytes?: number | null | undefined;
  /** Paths of the entries that were changed: sizes that do not fit are put down to those. */
  changed?: ReadonlySet<string>;
  /** The pulse program does not settle whether the data are interleaved, and nobody has yet. */
  unansweredInterleave?: boolean;
}

/** A size as people write it: 28,835,840. */
const count = (n: number): string => n.toLocaleString("en-US");

/** Everything to say about the form before it runs, errors first. */
export function checkConversion(
  spec: ConversionSpec,
  { drafts = {}, scriptName, inputBytes, changed = new Set(), unansweredInterleave = false }: CheckContext = {},
): ConversionMessage[] {
  const out: ConversionMessage[] = [];
  const say = (level: ConversionMessageLevel, entry: string, text: string) =>
    out.push({ level, entry, text: `${entryName(entry)}${/^(is|must|has) /.test(text) ? " " : ": "}${text}` });

  for (const [path, text] of Object.entries(drafts)) {
    say("error", path, notANumber(path, text));
  }
  /** Whether the entry's text is a value: only then is there one to check. */
  const typed = (path: string) => !(path in drafts);

  spec.dims.forEach((d, i) => checkAxis(d, i, typed, say));
  checkLabels(spec, say);
  checkNuclei(spec, typed, say);
  if (unansweredInterleave) {
    say("error", "interleave", "the data may hold more than one experiment. Choose whether to split them.");
  }
  checkInterleave(spec, typed, say);
  const sizesRight = !out.some((m) => m.level === "error" && /^(dims\.\d\.n|interleave\.rows)$/.test(m.entry ?? ""));
  if (sizesRight) {
    checkDataSize(spec, inputBytes, changed, say);
  }
  checkNames(spec, scriptName, inputBytes, say);

  if (spec.scale === 0 && typed("scale")) {
    say("error", "scale", "must not be 0.");
  }
  if (spec.temperature != null && typed("temperature")) {
    if (!(spec.temperature > 0)) {
      say("error", "temperature", "must be above 0 K.");
    } else if (spec.temperature < 230 || spec.temperature > 400) {
      say("warning", "temperature", `${spec.temperature} K is unusual for a sample: it is in kelvin, not °C.`);
    }
  }
  checkFilter(spec, say);
  const series = seriesAxis(spec);
  if (series && spec.tauList && typed("tauList") && spec.tauList.length !== spec.dims[series]!.n) {
    say(
      "error",
      "tauList",
      `the list has ${spec.tauList.length} values for ${spec.dims[series]!.n} planes. Empty it to number the planes.`,
    );
  }
  aboutTheData(spec, inputBytes, out);

  const rank = { error: 0, warning: 1, info: 2 };
  return out.sort((a, b) => rank[a.level] - rank[b.level]);
}

type Say = (level: ConversionMessageLevel, entry: string, text: string) => void;

function checkAxis(d: ConversionDim, i: number, typed: (path: string) => boolean, say: Say): void {
  const at = (key: keyof ConversionDim) => `dims.${i}.${key}`;
  const sizeRight = Number.isInteger(d.n) && d.n >= 1 && d.n <= MAX_POINTS;
  if (typed(at("n"))) {
    if (!sizeRight) {
      say("error", at("n"), `must be a whole number from 1 to ${count(MAX_POINTS)}.`);
    } else if (isComplexMode(d.mode) && d.n % 2) {
      say("warning", at("n"), `${d.n} is odd: the last point has no imaginary part.`);
    }
  }
  if (typed(at("t"))) {
    if (!Number.isInteger(d.t) || d.t < 1) {
      say("error", at("t"), "must be a whole number above 0.");
    } else if (sizeRight && typed(at("n")) && d.t > convertedSize(d)) {
      say(
        "error",
        at("t"),
        isComplexMode(d.mode)
          ? `${d.t} is more than there are: ${d.n} total points are ${convertedSize(d)} complex ones.`
          : `${d.t} is more than the ${d.n} total points.`,
      );
    }
  }
  // The script has three decimals: what rounds to 0 there is 0.
  for (const [key, unit] of [
    ["swHz", "Hz"],
    ["obsMhz", "MHz"],
  ] as const) {
    if (typed(at(key)) && !(Math.round(d[key] * 1000) > 0)) {
      say("error", at(key), `must be above 0 ${unit}.`);
    }
  }
  if (typed(at("carPpm")) && !Number.isFinite(d.carPpm)) {
    say("error", at("carPpm"), "must be a number.");
  }
}

function checkLabels(spec: ConversionSpec, say: Say): void {
  spec.dims.forEach((d, i) => {
    const path = `dims.${i}.label`;
    if (!d.label) {
      say("error", path, "is empty.");
    } else if (d.label.startsWith("-")) {
      say("error", path, "must not start with -.");
    } else if (!/^[A-Za-z0-9_\-+.]+$/.test(d.label)) {
      say("error", path, "must be one word of letters, digits and _ - + . (for example 15N).");
    } else {
      if (d.label.length > 8) {
        say("warning", path, `only the first 8 characters are kept (${d.label.slice(0, 8)}).`);
      }
      const same = spec.dims.findIndex((o) => o.label.toLowerCase() === d.label.toLowerCase());
      if (same < i) {
        say("warning", path, `is the same as that of ${AXIS_NAMES[same]}: NMRPipe tells axes apart by their label.`);
      }
    }
  });
}

/** Carriers and frequencies that do not fit the nucleus an axis is named after: often a slip of the decimal point, or two axes exchanged. */
function checkNuclei(spec: ConversionSpec, typed: (path: string) => boolean, say: Say): void {
  const nuclei = spec.dims.map((d) => nucleusOf(d.label));
  const proton = spec.dims.find((d, i) => nuclei[i] === "1H" && d.obsMhz > 0);
  spec.dims.forEach((d, i) => {
    const nucleus = nuclei[i];
    if (!nucleus) {
      return;
    }
    const { ratio, ppm } = NUCLEI[nucleus];
    if (typed(`dims.${i}.carPpm`) && (d.carPpm < ppm[0] || d.carPpm > ppm[1])) {
      say("warning", `dims.${i}.carPpm`, `${Number(d.carPpm.toFixed(3))} ppm is unusual for ${nucleus}.`);
    }
    const expected = proton && proton.obsMhz * ratio;
    if (expected && typed(`dims.${i}.obsMhz`) && d.obsMhz > 0 && Math.abs(d.obsMhz / expected - 1) > 0.02) {
      say(
        "warning",
        `dims.${i}.obsMhz`,
        `${Number(d.obsMhz.toFixed(3))} MHz does not fit ${nucleus}, which is at about ${expected.toFixed(1)} MHz on this spectrometer.`,
      );
    }
  });
}

/** As spex-conv's `interleaved_planes`. */
function checkInterleave(spec: ConversionSpec, typed: (path: string) => boolean, say: Say): void {
  const i = spec.interleave;
  if (!i) {
    return;
  }
  const count = i.names.length;
  if (spec.vendor !== "bruker" || spec.dims.length !== 2 || spec.nus || spec.tauList) {
    say("error", "interleave", "only a 2D of Bruker data without NUS can be split.");
    return;
  }
  if (!isComplexMode(spec.dims[1]!.mode)) {
    say("error", "dims.1.mode", "interleaved data must have two rows for each t1 point: choose Complex, States or Echo-AntiEcho.");
  }
  if (typed("interleave.count") && (count < 2 || count > MAX_EXPERIMENTS)) {
    say("error", "interleave.count", `must be 2 to ${MAX_EXPERIMENTS}.`);
    return;
  }
  if (typed("interleave.rows") && !(Number.isInteger(i.rows) && i.rows > 0 && i.rows <= MAX_POINTS && i.rows % (2 * count) === 0)) {
    say("error", "interleave.rows", `must be a multiple of ${2 * count}: two rows for each t1 point of ${count} experiments.`);
  }
  i.names.forEach((name, k) => {
    if (!/^(?!-)[A-Za-z0-9_\-+.]{1,24}$/.test(name)) {
      say("error", `interleave.names.${k}`, "must be one word of up to 24 letters, digits and _ - + .");
    } else if (i.names.indexOf(name) < k) {
      say("warning", `interleave.names.${k}`, `${name} is the name of another experiment, too.`);
    }
  });
  if (i.tau && typed("interleave.tau") && (i.tau.length !== count || !i.tau.every(Number.isFinite))) {
    say("error", "interleave.tau", `the list has ${i.tau.length} values for ${count} experiments. Empty it to number them.`);
  }
  if (i.output === "sumDifference" && count !== 2) {
    say("error", "interleave.output", "sum and difference need exactly 2 experiments.");
  }
  if (i.output === "custom" && typed("interleave.coefficients")) {
    const wrong = i.coefficients.findIndex(
      (row) => row.length !== count || !row.every((v) => Number.isFinite(v) && Math.abs(v) <= 1e6) || row.every((v) => v === 0),
    );
    if (i.coefficients.length < 2 || i.coefficients.length > MAX_EXPERIMENTS) {
      say("error", "interleave.coefficients", `there must be 2 to ${MAX_EXPERIMENTS} planes, one on each line.`);
    } else if (wrong >= 0) {
      say("error", "interleave.coefficients", `plane ${wrong + 1} needs ${count} numbers (at most 1e6), not all 0.`);
    }
  }
}

/** The names of the first planes: a field such as %d could make one of them `acqu2s`. */
function firstPlanes(spec: ConversionSpec): string[] {
  const planes = Math.min(9, planeCount(spec.interleave!));
  return Array.from({ length: planes }, (_, k) =>
    spec.output.replace(/%0?(\d*)d/, (_field, width: string) => String(k + 1).padStart(Number(width), "0")),
  );
}

/** Bytes for each point of the data file, when it has nothing else in it (Bruker). */
function pointBytes(spec: ConversionSpec): number | null {
  return spec.options.vendor === "bruker" ? (spec.options.float64 ? 8 : 4) : null;
}

/** Whether the sizes are those of the input file. */
function checkDataSize(
  spec: ConversionSpec,
  bytes: number | null | undefined,
  changed: ReadonlySet<string>,
  say: Say,
): void {
  if (spec.nus && needsNusExpansion(spec)) {
    // `ser_full` is made to these sizes, and samples outside them would be left out without a word.
    spec.dims.slice(1).forEach((d, k) => {
      const column = spec.nus!.rows.map((r) => r[k] ?? 0);
      const span = column.reduce((m, v) => Math.max(m, v), 0) - column.reduce((m, v) => Math.min(m, v), Infinity) + 1;
      if (span > convertedSize(d)) {
        say("error", `dims.${k + 1}.n`, `is too small for the sampling schedule, which needs at least ${isComplexMode(d.mode) ? 2 * span : span}.`);
      }
    });
    return;
  }
  const word = pointBytes(spec);
  if (word === null || bytes == null || spec.dims.length === 0) {
    return;
  }
  const rows = spec.dims.length === 2 ? spec.interleave?.rows : undefined;
  const sizes = rows === undefined ? spec.dims.map((d) => d.n) : [spec.dims[0]!.n, rows];
  const path = (i: number) => (i === 1 && rows !== undefined ? "interleave.rows" : `dims.${i}.n`);
  /** The axis to put it down to: one that was changed, or else the slowest, which an experiment that was stopped leaves short. */
  const at = sizes.reduce((found, _, i) => (changed.has(path(i)) ? i : found), -1);
  const axis = at >= 0 ? at : sizes.length - 1;
  const entry = path(axis);
  const others = sizes.reduce((product, n, i) => (i === axis ? product : product * n), word);
  const needed = others * sizes[axis]!;
  const points = `${sizes.join(" × ")} points of ${word} bytes`;
  const fits = Math.floor(bytes / others);
  if (needed > bytes) {
    const hint = fits > 0 ? ` With the other sizes as they are, ${fits} would fit.` : "";
    say("error", entry, `${points} are ${count(needed)} bytes, but ${spec.input} has only ${count(bytes)}.${hint}`);
  } else if (sizes.length > 1 && bytes % (sizes[0]! * word)) {
    say("error", "dims.0.n", `${spec.input} (${count(bytes)} bytes) is not a whole number of FIDs of ${sizes[0]} points of ${word} bytes.`);
  } else if (needed < bytes) {
    say("warning", entry, `${points} are ${count(needed)} of the ${count(bytes)} bytes of ${spec.input}: the rest is not converted.`);
  }
}

function checkNames(spec: ConversionSpec, scriptName: string | undefined, inputBytes: number | null | undefined, say: Say): void {
  if (!spec.input) {
    say("error", "input", "is empty.");
  } else if (spec.input.startsWith("-")) {
    say("error", "input", "must not start with - (write ./ before it).");
    // eslint-disable-next-line no-control-regex
  } else if (/[\u0000-\u001f\u007f-\u009f]/.test(spec.input)) {
    say("error", "input", "must not have line breaks or other control characters.");
  } else if (inputBytes === null && !needsNusExpansion(spec)) {
    say("error", "input", `there is no file ${spec.input} in this directory.`);
  } else if (inputBytes === 0 && !needsNusExpansion(spec)) {
    say("error", "input", `${spec.input} is empty.`);
  }

  const fields = spec.output.match(/%/g)?.length ?? 0;
  if (!spec.output) {
    say("error", "output", "is empty.");
  } else if (!OUTPUT.test(spec.output)) {
    say(
      "error",
      "output",
      spec.output.startsWith("-")
        ? "must not start with - (write ./ before it)."
        : "must be one path of letters, digits and / . _ - + , : = @, with number fields such as %03d.",
    );
  } else if (spec.interleave && fields !== 1) {
    say("error", "output", "must have one number field such as %03d: each experiment becomes a file of its own.");
  } else if ((spec.interleave ? firstPlanes(spec) : [spec.output]).some((o) => overwrites(spec.input, o))) {
    say("error", "output", `${spec.output} would replace the recorded data.`);
  } else if (spec.dims.length >= 3 && fields === 0) {
    say("warning", "output", "3D and 4D data are usually written as planes, such as ./fid/test%03d.fid.");
  } else if (spec.dims.length < 3 && fields > 0 && !spec.interleave) {
    say("warning", "output", "a number field such as %03d is for the planes of 3D and 4D data.");
  }

  if (scriptName === undefined) {
    return;
  }
  const name = scriptName.trim();
  if (!name) {
    say("error", "scriptName", "is empty.");
  } else if (!/^[\p{L}\p{N}_][\p{L}\p{N}._+-]*$/u.test(name)) {
    say("error", "scriptName", "must be a file name of letters, digits and . _ + -, without a folder: the script runs beside the data.");
  } else if (RECORDED.test(name) || [spec.input, spec.output].some((p) => pathParts(p).join("/") === name.toLowerCase())) {
    say("error", "scriptName", `${name} would replace ${RECORDED.test(name) ? "the recorded data" : "the input or the output"}.`);
  }
}

function checkFilter(spec: ConversionSpec, say: Say): void {
  const filter = spec.options.vendor === "bruker" ? spec.options.digitalFilter : null;
  if (!filter) {
    return;
  }
  for (const key of ["decim", "dspfvs", "grpdly"] as const) {
    const path = `options.digitalFilter.${key}`;
    const v = parseNumber(filter[key]);
    if (v === null) {
      say("error", path, notANumber(path, filter[key]));
    } else if (key === "decim" && v <= 1) {
      say("warning", path, `${filter[key]} means that there was no digital filter: choose "None" for the correction.`);
    }
  }
}

/** What is about the data, not about an entry: NUS, untested vendors, the parser's notes. */
function aboutTheData(spec: ConversionSpec, inputBytes: number | null | undefined, out: ConversionMessage[]): void {
  if (spec.nus) {
    const rows = spec.nus.rows.length;
    out.push(
      needsNusExpansion(spec)
        ? {
            level: "info",
            text:
              `NUS data (${rows} sampled increments): the script reads ser_full, which spex makes from ser when it runs, ` +
              "with zeros where nothing was sampled, as conv.tcl does with nusExpand.tcl. " +
              "Reconstruct the spectrum afterwards with NUS processing (SMILE or IST).",
          }
        : {
            level: "warning",
            text:
              `NUS data (${rows} sampled increments): spex converts it unexpanded, ` +
              "because the schedule does not match the indirect dimensions.",
          },
    );
  }
  if (spec.vendor === "delta") {
    out.push({
      level: "warning",
      text: "JEOL Delta conversion is unverified: the emitted script has not been checked against delta2pipe output yet.",
    });
  }
  // The parser's note on the size of the data is about the sizes as recorded; the check above follows the entries.
  const sizeChecked = inputBytes != null && pointBytes(spec) !== null && !spec.nus;
  for (const text of spec.notes) {
    if (!(sizeChecked && /bytes, expected \d+ from TD values$/.test(text))) {
      out.push({ level: "info", text });
    }
  }
}

/** True when nothing in `messages` speaks against running the script. */
export function canRun(messages: readonly ConversionMessage[]): boolean {
  return messages.every((m) => m.level !== "error");
}
