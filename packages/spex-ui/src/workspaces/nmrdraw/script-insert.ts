// Where the script editor puts NMRPipe's templates and the Macro Header, and
// which help text a line calls for (docs/specs/SCRIPT_EDITOR.md §3). nmrDraw
// inserts at the cursor, even in the middle of a line; spex inserts lines,
// so that a script stays one that runs. Text in, text out: no editor here.

/** One replacement in a script, and where the cursor goes after it. */
export interface ScriptChange {
  from: number;
  to: number;
  insert: string;
  /** Offset in the changed text. */
  cursor: number;
}

const SHEBANG = /^#![^\n]*/;

interface Line {
  text: string;
  from: number;
}

function linesOf(doc: string): Line[] {
  let from = 0;
  return doc.split("\n").map((text) => {
    const line = { text, from };
    from += text.length + 1;
    return line;
  });
}

const isBlank = (line: Line | undefined) => line !== undefined && line.text.trim() === "";
const isComment = (line: Line) => line.text.trimStart().startsWith("#");
const continues = (line: Line | undefined) => line !== undefined && !isComment(line) && line.text.trimEnd().endsWith("\\");

function lineAt(lines: readonly Line[], pos: number): number {
  let i = 0;
  while (i + 1 < lines.length && lines[i + 1]!.from <= pos) {
    i++;
  }
  return i;
}

/** The change that puts `template` into `doc` at the line of `pos`, or null when there is nothing to add. */
export function insertTemplate(doc: string, pos: number, template: string): ScriptChange | null {
  let body = template.trimEnd();
  if (SHEBANG.test(body)) {
    // A whole script: it takes the place of an empty one, else its commands are added.
    if (doc.replace(SHEBANG, "").trim() === "") {
      return { from: 0, to: doc.length, insert: `${body}\n`, cursor: body.length };
    }
    const commands = body.replace(SHEBANG, "").replace(/^\s*\n/, "");
    if (commands.trim() === "") {
      return SHEBANG.test(doc) ? null : { from: 0, to: 0, insert: `${body}\n`, cursor: body.length };
    }
    body = commands;
  }
  if (body === "") {
    return null;
  }
  const lines = linesOf(doc);
  // In a script with nothing but its `#!` line, below that line and an empty one.
  const fresh = doc.replace(SHEBANG, "").trim() === "";
  let i = fresh ? lines.length - 1 : lineAt(lines, pos);
  const at = lines[i]!;
  const isStage = body.trimStart().startsWith("|");

  /** Puts `lead` and the template in place of `from`..`to`. */
  const put = (from: number, to: number, lead: string, tail = ""): ScriptChange => ({
    from,
    to,
    // A script ends with a line break.
    insert: lead + body + (to === doc.length ? "\n" : tail),
    cursor: from + lead.length + body.length,
  });

  if (isStage) {
    if (isBlank(at)) {
      return put(at.from, at.from + at.text.length, "");
    }
    const endsPipeline = !continues(at) && !isComment(at);
    if (endsPipeline && at.text.trimStart().startsWith("|") && body.endsWith("\\")) {
      // The pipeline's last line, usually its -out, stays the last.
      return put(at.from, at.from, "", "\n");
    }
    const end = at.from + at.text.length;
    return put(end, end, endsPipeline ? " \\\n" : "\n");
  }

  // A command of its own does not cut a pipeline in two.
  while (continues(lines[i]) && i + 1 < lines.length && !isBlank(lines[i + 1])) {
    i++;
  }
  const line = lines[i]!;
  const end = line.from + line.text.length;
  if (isBlank(line) && !continues(lines[i - 1])) {
    return put(line.from, end, "");
  }
  // After an open `\` the empty line ends the command before.
  return put(end, end, continues(line) ? "\n\n" : "\n");
}

const HEADER_LINE = /^\s*set\s+(?:XP[01]\s*=.*;\s*set\s+YP[01]\s*=.*|(?:IN|OUT)NAME\s*=.*)$/;

/**
 * Puts nmrDraw's Macro Header (its `#!` line, then the variables) at the top
 * of `doc`, where the variables come before their use. It takes the place of
 * an earlier one.
 */
export function insertMacroHeader(doc: string, header: string): ScriptChange {
  const own = SHEBANG.exec(doc)?.[0];
  const first = own ?? SHEBANG.exec(header)?.[0] ?? "#!/bin/csh";
  const variables = header.replace(SHEBANG, "").trim();
  const rest = doc
    .slice(own?.length ?? 0)
    .split("\n")
    .filter((l) => !HEADER_LINE.test(l))
    .join("\n")
    .replace(/^(?:[ \t]*\n)+/, "");
  const top = `${first}\n\n${variables}\n`;
  return { from: 0, to: doc.length, insert: rest.trim() === "" ? `${top}\n` : `${top}\n${rest}`, cursor: top.length };
}

/** The help text (`nmrPipe.FT`, `bruk2pipe`) for the command on the line of `pos`, if `known` has one. */
export function helpAt(doc: string, pos: number, known: ReadonlySet<string>): string | null {
  const lines = linesOf(doc);
  let i = lineAt(lines, pos);
  if (isComment(lines[i]!)) {
    return null;
  }
  // The command begins on the line with the program: bruk2pipe's options go over many.
  while (i > 0 && !lines[i]!.text.trimStart().startsWith("|") && continues(lines[i - 1])) {
    i--;
  }
  let command = lines[i]!.text;
  while (continues(lines[i]) && i + 1 < lines.length && !lines[i + 1]!.text.trimStart().startsWith("|")) {
    command = `${command.trimEnd().slice(0, -1)} ${lines[++i]!.text}`;
  }
  const words = command.replace(/^\s*\|?\s*/, "").split(/\s+/);
  const program = words[0]?.split("/").pop() ?? "";
  const at = words.indexOf("-fn");
  const names = at > 0 ? [`${program}.${words[at + 1]}`, program] : [program];
  return names.find((n) => known.has(n)) ?? null;
}
