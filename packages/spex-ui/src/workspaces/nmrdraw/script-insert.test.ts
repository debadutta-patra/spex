import { describe, expect, it } from "vitest";

import { helpAt, insertMacroHeader, insertTemplate, type ScriptChange } from "./script-insert";

/** `|` in these texts is a pipe, so `^` marks the cursor. */
function apply(marked: string, change: (doc: string, pos: number) => ScriptChange | null): string {
  const pos = marked.indexOf("^");
  const doc = marked.replace("^", "");
  const c = change(doc, pos);
  if (!c) {
    return marked;
  }
  const out = doc.slice(0, c.from) + c.insert + doc.slice(c.to);
  return `${out.slice(0, c.cursor)}^${out.slice(c.cursor)}`;
}
const insert = (marked: string, template: string) => apply(marked, (d, p) => insertTemplate(d, p, template));

const FT = "| nmrPipe -fn FT \\\n";
const WRITE = "| nmrPipe -out a.ft2 -ov\n";
const SCRIPT = "#!/bin/csh\n\nnmrPipe -in b.fid \\\n| nmrPipe -out b.ft2 -ov\n";

describe("insertTemplate", () => {
  it("builds a pipeline line by line from an empty script", () => {
    let s = insert("#!/bin/csh\n\n^", "nmrPipe -in a.fid \\\n");
    s = insert(s, FT);
    s = insert(s, WRITE);
    expect(s).toBe("#!/bin/csh\n\nnmrPipe -in a.fid \\\n| nmrPipe -fn FT \\\n| nmrPipe -out a.ft2 -ov^\n");
  });

  it("goes in after the line, never into it", () => {
    expect(insert("nmrPipe -in^ a.fid \\\n| nmrPipe -out x\n", FT)).toBe(
      "nmrPipe -in a.fid \\\n| nmrPipe -fn FT \\^\n| nmrPipe -out x\n",
    );
  });

  it("keeps a pipeline's last line last", () => {
    expect(insert("nmrPipe -in a \\\n| nmrPipe ^-out x\n", FT)).toBe("nmrPipe -in a \\\n| nmrPipe -fn FT \\^\n| nmrPipe -out x\n");
  });

  it("joins a stage to a command that ends without a backslash", () => {
    expect(insert("nmrPipe -in a^\n", WRITE)).toBe("nmrPipe -in a \\\n| nmrPipe -out a.ft2 -ov^\n");
  });

  it("puts another command after the pipeline, not into it", () => {
    expect(insert("nmrPipe -in a \\^\n| nmrPipe -out x\necho\n", "rm b\n")).toBe("nmrPipe -in a \\\n| nmrPipe -out x\nrm b^\necho\n");
    expect(insert("nmrPipe -in a \\^\n", "rm b\n")).toBe("nmrPipe -in a \\\n\nrm b^\n");
    expect(insert("nmrPipe -in a \\\n^", "rm b\n")).toBe("nmrPipe -in a \\\n\nrm b^\n");
  });

  it("replaces an empty script with a whole one, else adds its commands", () => {
    expect(insert("^", SCRIPT)).toBe(`${SCRIPT.trimEnd()}^\n`);
    expect(insert("#!/bin/csh\n\n^", SCRIPT)).toBe(`${SCRIPT.trimEnd()}^\n`);
    expect(insert("#!/bin/csh\necho hi^\n", SCRIPT)).toBe(
      "#!/bin/csh\necho hi\nnmrPipe -in b.fid \\\n| nmrPipe -out b.ft2 -ov^\n",
    );
  });

  it("adds a header line only where there is none", () => {
    expect(insertTemplate("#!/bin/csh\necho\n", 15, "#!/bin/csh\n")).toBeNull();
    expect(insert("echo^\n", "#!/bin/csh\n")).toBe("#!/bin/csh^\necho\n");
  });
});

describe("insertMacroHeader", () => {
  const header = (p: string) => `#!/bin/csh\n\nset XP0 = ${p}; set YP0 = 0\nset XP1 = 0; set YP1 = 0\n\nset INNAME  = a.fid\nset OUTNAME = a.ft2\n`;

  it("goes to the top and replaces an earlier one", () => {
    const once = insertMacroHeader("#!/bin/csh -f\n\n# mine\necho hi\n", header("1")).insert;
    expect(once).toBe(`${header("1").replace("csh", "csh -f")}\n# mine\necho hi\n`);
    expect(insertMacroHeader(once, header("2")).insert).toBe(once.replace("XP0 = 1", "XP0 = 2"));
    expect(insertMacroHeader("", header("1")).insert).toBe(`${header("1")}\n`);
  });
});

describe("helpAt", () => {
  const known = new Set(["nmrPipe", "nmrPipe.FT", "bruk2pipe"]);
  const help = (marked: string) => helpAt(marked.replace("^", ""), marked.indexOf("^"), known);

  it("finds the function, the program and a command over many lines", () => {
    expect(help("nmrPipe -in a \\\n| nmrPipe  -fn FT -au^to \\\n| nmrPipe -out x")).toBe("nmrPipe.FT");
    expect(help("nmrPipe -in^ a \\\n| nmrPipe  -fn FT \\")).toBe("nmrPipe");
    expect(help("nmrPipe -fn NEW^")).toBe("nmrPipe");
    expect(help("bruk2pipe -in ser \\\n  -xN 1024 \\\n  -xT 5^12\n")).toBe("bruk2pipe");
    expect(help("# nmrPipe -fn FT^")).toBeNull();
    expect(help("echo^")).toBeNull();
  });
});
