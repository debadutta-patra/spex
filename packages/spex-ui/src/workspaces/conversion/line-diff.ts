// Line diff for comparing the fid.com preview with the script on disk.
// Scripts are a few dozen lines, so a plain LCS table is fast enough.

export type DiffOp = "same" | "add" | "del";

export interface DiffLine {
  op: DiffOp;
  text: string;
  /** 1-based line in the old text (`same`, `del`). */
  oldLine?: number;
  /** 1-based line in the new text (`same`, `add`). */
  newLine?: number;
}

/** Splits on newlines; a trailing newline does not make an empty last line. */
export function splitLines(text: string): string[] {
  if (text === "") {
    return [];
  }
  const lines = text.split(/\r?\n/);
  if (lines.at(-1) === "") {
    lines.pop();
  }
  return lines;
}

/** The edit script from `oldText` to `newText`, deletions before additions in each changed run. */
export function diffLines(oldText: string, newText: string): DiffLine[] {
  const a = splitLines(oldText);
  const b = splitLines(newText);
  const n = a.length;
  const m = b.length;
  // lcs[i][j]: LCS length of a[i..] and b[j..].
  const lcs: number[][] = Array.from({ length: n + 1 }, () => new Array<number>(m + 1).fill(0));
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      lcs[i]![j] = a[i] === b[j] ? lcs[i + 1]![j + 1]! + 1 : Math.max(lcs[i + 1]![j]!, lcs[i]![j + 1]!);
    }
  }
  const out: DiffLine[] = [];
  let i = 0;
  let j = 0;
  while (i < n || j < m) {
    if (i < n && j < m && a[i] === b[j]) {
      out.push({ op: "same", text: a[i]!, oldLine: i + 1, newLine: j + 1 });
      i++;
      j++;
    } else if (j >= m || (i < n && lcs[i + 1]![j]! >= lcs[i]![j + 1]!)) {
      out.push({ op: "del", text: a[i]!, oldLine: i + 1 });
      i++;
    } else {
      out.push({ op: "add", text: b[j]!, newLine: j + 1 });
      j++;
    }
  }
  return out;
}

/** True when the diff has any change. */
export function hasChanges(diff: readonly DiffLine[]): boolean {
  return diff.some((d) => d.op !== "same");
}
