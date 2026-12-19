import type { GdbTable } from "@spex/protocol";
import { describe, expect, it } from "vitest";

import { buildStripSlots, extractStripRows, filterAndSortStrips, parseStripArgs } from "./model";

const TABLE: GdbTable = {
  remarks: [],
  data: [],
  vars: ["INDEX", "X_AXIS", "Y_AXIS", "X_PPM", "Y_PPM", "Z_PPM", "ASS"],
  formats: ["%5d", "%8.3f", "%8.3f", "%8.3f", "%8.3f", "%8.3f", "%s"],
  rows: [
    [1, 33, 17, 10.45, 126.7, 55.2, "G12"],
    [2, 65, 33, 8.95, 119.3, 52.0, "A24"],
    [3, 97, 49, 7.45, 111.9, 60.1, "L47"],
  ],
};

describe("strips/model", () => {
  it("sorts by any column and filters by ASS text and numeric ranges", () => {
    const rows = extractStripRows(TABLE);
    expect(rows).toHaveLength(3);

    const byZ = filterAndSortStrips(rows, {
      sortColumn: "Z_PPM",
      sortAsc: true,
      assFilter: "",
      rangeColumn: "",
      rangeMin: null,
      rangeMax: null,
    });
    expect(byZ.map((r) => r.ass)).toEqual(["A24", "G12", "L47"]);

    const onlyA = filterAndSortStrips(rows, {
      sortColumn: "INDEX",
      sortAsc: true,
      assFilter: "a24",
      rangeColumn: "",
      rangeMin: null,
      rangeMax: null,
    });
    expect(onlyA.map((r) => r.ass)).toEqual(["A24"]);

    const inRange = filterAndSortStrips(rows, {
      sortColumn: "INDEX",
      sortAsc: true,
      assFilter: "",
      rangeColumn: "X_PPM",
      rangeMin: 8.0,
      rangeMax: 10.5,
    });
    expect(inRange.map((r) => r.ass)).toEqual(["G12", "A24"]);
  });

  it("interleaves primary and partner strips in -pair mode and parses stripArgs", () => {
    const rows = extractStripRows(TABLE).slice(0, 2);
    const slots = buildStripSlots(rows, {
      pairMode: true,
      primaryTag: "HNCA",
      pairTag: "HN(CO)CA",
      perm: "XZ",
      widthPpm: 0.5,
    });
    expect(slots).toHaveLength(4);
    expect(slots.map((s) => `${s.source}:${s.meta.label}`)).toEqual([
      "primary:G12",
      "pair:G12",
      "primary:A24",
      "pair:A24",
    ]);
    expect(parseStripArgs("-ns 128 -dx 0.35 -pair")).toEqual({ widthPpm: 0.35, pair: true });
  });
});
