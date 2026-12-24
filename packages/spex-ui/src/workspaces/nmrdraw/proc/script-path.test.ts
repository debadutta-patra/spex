import { expect, it } from "vitest";

import { splitPath } from "../../../state/paths";

it("keeps the last folder and the file in one piece, and loses nothing", () => {
  const cases: [string, string][] = [
    ["/home/me/data/N-HSQC/nmrproc.com", "/N-HSQC/nmrproc.com"],
    ["C:/data/hsqc/nmrproc.com", "/hsqc/nmrproc.com"],
    ["hsqc/nmrproc.com", "/nmrproc.com"],
    ["nmrproc.com", "nmrproc.com"],
    ["/nmrproc.com", "nmrproc.com"],
  ];
  for (const [path, tail] of cases) {
    const [head, end] = splitPath(path);
    expect(end).toBe(tail);
    expect(head + end).toBe(path);
  }
});
