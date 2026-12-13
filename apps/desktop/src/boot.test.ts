import { SPEX_VERSION } from "@spex/ui";
import { describe, expect, it } from "vitest";

import { desktopBootInfo } from "./boot";

describe("desktopBootInfo", () => {
  it("names the desktop shell and the shared UI version", () => {
    expect(desktopBootInfo()).toBe(`spex desktop shell v${SPEX_VERSION}`);
  });
});
