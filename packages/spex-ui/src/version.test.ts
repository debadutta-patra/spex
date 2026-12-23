import { readFileSync } from "node:fs";

import { expect, it } from "vitest";

import { SPEX_VERSION } from "./version";

it("is the version of the server and of the packages", () => {
  const read = (file: string) => readFileSync(new URL(`../../../${file}`, import.meta.url), "utf8");
  expect(/\[workspace\.package\][^[]*?\nversion = "([^"]+)"/.exec(read("Cargo.toml"))?.[1]).toBe(SPEX_VERSION);
  expect((JSON.parse(read("package.json")) as { version: string }).version).toBe(SPEX_VERSION);
});
