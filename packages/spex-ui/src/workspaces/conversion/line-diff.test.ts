import { describe, expect, it } from "vitest";

import { diffLines, hasChanges, splitLines } from "./line-diff";

describe("splitLines", () => {
  it("ignores one trailing newline and handles CRLF", () => {
    expect(splitLines("")).toEqual([]);
    expect(splitLines("a\nb\n")).toEqual(["a", "b"]);
    expect(splitLines("a\r\nb")).toEqual(["a", "b"]);
    expect(splitLines("a\n\n")).toEqual(["a", ""]);
  });
});

describe("diffLines", () => {
  it("reports identical texts as unchanged", () => {
    const d = diffLines("a\nb\n", "a\nb\n");
    expect(hasChanges(d)).toBe(false);
    expect(d.map((l) => [l.oldLine, l.newLine])).toEqual([
      [1, 1],
      [2, 2],
    ]);
  });

  it("finds a changed line with deletion before addition", () => {
    const d = diffLines("#!/bin/csh\n-yCAR 118.005\n-out x\n", "#!/bin/csh\n-yCAR 120.000\n-out x\n");
    expect(d.map((l) => `${l.op} ${l.text}`)).toEqual([
      "same #!/bin/csh",
      "del -yCAR 118.005",
      "add -yCAR 120.000",
      "same -out x",
    ]);
    expect(d[1]!.oldLine).toBe(2);
    expect(d[2]!.newLine).toBe(2);
  });

  it("handles insertions, deletions and empty sides", () => {
    expect(diffLines("", "a\nb").map((l) => l.op)).toEqual(["add", "add"]);
    expect(diffLines("a\nb", "").map((l) => l.op)).toEqual(["del", "del"]);
    expect(diffLines("a\nc", "a\nb\nc").map((l) => `${l.op}${l.text}`)).toEqual(["samea", "addb", "samec"]);
  });
});
