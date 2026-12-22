// A spectrum that another program rewrites (nmrPipe in a terminal) shows its
// new data in the web app without being opened again.
//
// Works on a scratch copy inside the server's data root, removed afterwards.
import { copyFileSync, mkdirSync, rmSync } from "node:fs";
import path from "node:path";

import { expect, test } from "@playwright/test";

import manifest from "../fixtures/golden/manifest.json" with { type: "json" };

const golden = path.join(__dirname, "../fixtures/golden");
const SCRATCH = "e2e-outside";
const scratch = path.join(golden, SCRATCH);
const shape = (name: "2d_real" | "2d_overlay_sw") => manifest.fixtures[name].shape as [number, number];

test.beforeEach(() => {
  rmSync(scratch, { recursive: true, force: true });
  mkdirSync(scratch, { recursive: true });
});
test.afterEach(() => rmSync(scratch, { recursive: true, force: true }));

test("a spectrum rewritten by another program shows its new data", async ({ page }) => {
  const file = path.join(scratch, "a.ft2");
  copyFileSync(path.join(golden, "2d_real.ft2"), file);
  await page.goto(`/?file=${SCRATCH}/a.ft2`);
  const canvas = page.getByTestId("spex-plane-canvas");
  await expect(canvas).toHaveAttribute("data-state", "ready", { timeout: 30_000 });
  const [ny, nx] = shape("2d_real");
  await expect(page.getByRole("status")).toHaveText(new RegExp(`HN ${nx} × N15 ${ny}$`));

  // In place: the file is empty for a moment, and that must not show as an error.
  copyFileSync(path.join(golden, "2d_overlay_sw.ft2"), file);
  const [ny2, nx2] = shape("2d_overlay_sw");
  await expect(page.getByRole("status")).toHaveText(new RegExp(`HN ${nx2} × N15 ${ny2}$`));
  await expect(canvas).toHaveAttribute("data-state", "ready");
  await expect(canvas).toHaveAttribute("data-gl-errors", "0");
});
