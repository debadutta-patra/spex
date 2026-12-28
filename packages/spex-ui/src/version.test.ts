import { readFileSync } from "node:fs";

import { expect, it } from "vitest";

import { SPEX_VERSION } from "./version";

const read = (file: string) => readFileSync(new URL(`../../../${file}`, import.meta.url), "utf8");

it("is the version of the server and of the packages", () => {
  expect(/\[workspace\.package\][^[]*?\nversion = "([^"]+)"/.exec(read("Cargo.toml"))?.[1]).toBe(SPEX_VERSION);
  // The desktop packages and the release tag take theirs from tauri.conf.json.
  for (const file of ["package.json", "packages/spex-viewer/package.json", "apps/desktop/src-tauri/tauri.conf.json"]) {
    expect((JSON.parse(read(file)) as { version: string }).version, file).toBe(SPEX_VERSION);
  }
});

it("is the version people cite, and has a release text", () => {
  expect(/^version: (.+)$/m.exec(read("CITATION.cff"))?.[1]).toBe(SPEX_VERSION);
  expect(read(`docs/releases/v${SPEX_VERSION}.md`)).toContain(`spex_${SPEX_VERSION}_amd64.deb`);
});
