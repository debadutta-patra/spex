import { describe, expect, it } from "vitest";

import { ALL_WORKSPACES, isWorkspaceId, offeredWorkspaces, type SpexWorkspaceId, switcherWorkspaces, windowTitle } from "./workspaces";

describe("offeredWorkspaces", () => {
  it("is every workspace unless the host names some", () => {
    expect(offeredWorkspaces(undefined)).toEqual(ALL_WORKSPACES);
    expect(offeredWorkspaces([])).toEqual(ALL_WORKSPACES);
    expect(offeredWorkspaces(["strips", "nmrDraw", "strips"])).toEqual(["strips", "nmrDraw"]);
  });

  it("drops names it does not know", () => {
    expect(offeredWorkspaces(["bogus" as SpexWorkspaceId, "overlay"])).toEqual(["overlay"]);
    expect(offeredWorkspaces(["toString" as SpexWorkspaceId])).toEqual(ALL_WORKSPACES);
    expect(isWorkspaceId("nmrDraw")).toBe(true);
    expect(isWorkspaceId(null)).toBe(false);
  });
});

describe("switcherWorkspaces", () => {
  it("leaves the conversion to the File menu, where there is one", () => {
    expect(switcherWorkspaces(ALL_WORKSPACES)).toEqual(ALL_WORKSPACES.filter((id) => id !== "conversion"));
    expect(switcherWorkspaces(["conversion", "plotTab"])).toEqual(["conversion", "plotTab"]);
  });

  it("shows no single button", () => {
    expect(switcherWorkspaces(["nmrDraw"])).toEqual([]);
    expect(switcherWorkspaces(["nmrDraw", "conversion"])).toEqual([]);
  });
});

describe("windowTitle", () => {
  it("names the file, then the application", () => {
    expect(windowTitle("nmrDraw", "a/b.ft2")).toBe("a/b.ft2 — spex");
    expect(windowTitle("nmrDraw", null, "host")).toBe("host");
    expect(windowTitle("strips", "a.ft3")).toBe("Strips — spex");
    expect(windowTitle("coupling", null)).toBe("Coupling & RDC — spex");
  });
});
