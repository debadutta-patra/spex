import { describe, expect, it } from "vitest";

import { describeStage, JobStages, parseCount } from "./job-stages";

const count = (line: string) => parseCount(line)!;

describe("the counts of a job", () => {
  it("reads what nmrPipe and its converters print", () => {
    const cases: [string, string][] = [
      ["FT        16 of 5776   HN     ", "FT (HN): 16/5776"],
      ["POLY       1 of 64     1H     ", "POLY (1H): 1/64"],
      ["XY Plane: 1 of 76", "XY Plane: 1/76"],
      ["Plane 17 of 76", "Plane: 17/76"],
    ];
    for (const [line, text] of cases) {
      expect(describeStage(count(line))).toBe(text);
    }
    for (const line of ["", "XYZ2Pipe Partition: Plane 1 to 76 of 76", "Error 3 of the kind", "FT 1 of 0 HN", "[finished]", "16 of 20"]) {
      expect(parseCount(line), line).toBeNull();
    }
  });

  it("keeps one stage for each function and axis, and a new one for a second pass", () => {
    const s = new JobStages();
    const names: string[] = [];
    for (const line of ["FT 1 of 4 HN", "PS 1 of 4 HN", "FT 4 of 4 HN", "PS 3 of 4 HN", "FT 4 of 4 HN", "FT 2 of 4 HN", "FT 1 of 9 HN"]) {
      const { stage, isNew } = s.count(count(line), 0);
      if (isNew) {
        names.push(describeStage(stage));
      }
    }
    expect(names).toEqual(["FT (HN): 1/4", "PS (HN): 1/4", "FT (HN): 2/4", "FT (HN): 1/9"]);
  });

  it("measures progress by the slowest stage that still counts", () => {
    const s = new JobStages();
    expect(s.fraction()).toBeNull();
    s.count(count("FT 2 of 4 HN"), 0);
    s.count(count("PS 1 of 4 HN"), 0);
    expect(s.fraction()).toBe(0.25);
    s.count(count("FT 3 of 4 HN"), 10_000);
    expect(s.fraction()).toBe(0.75);
    s.count(count("FT 4 of 4 HN"), 10_001);
    expect(s.fraction()).toBeNull();
  });
});
