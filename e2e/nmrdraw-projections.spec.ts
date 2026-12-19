// P1-24: projections. A 3D script's panel shows Show XY / XZ / YZ, which
// open ftproj/proj*.dat as nmrDraw's do, and Strips, disabled until P2-03.
// The plane axes of the cube moved to Draw ▸ Plane XY/XZ/YZ.
//
// The projections come from POST /processing/projections, the call the
// panel makes after a 3D Execute succeeds (Execute itself needs NMRPipe and a
// 3D FID, which the fixtures do not have).
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";

import { expect, type Locator, type Page, test } from "@playwright/test";

import type { SpexStore } from "../packages/spex-ui/src/state/store";

type W = { spexNmrDraw: { store: SpexStore } };

const golden = path.join(__dirname, "../fixtures/golden");
const SCRATCH = "e2e-p124";
const scratch = path.join(golden, SCRATCH);
const CUBE = `${SCRATCH}/test%03d.ft3`;

async function openWorkspace(page: Page, file: string): Promise<string[]> {
  const problems: string[] = [];
  page.on("console", (msg) => {
    if (msg.type() === "error") {
      problems.push(`console: ${msg.text()}`);
    }
  });
  page.on("pageerror", (err) => problems.push(`pageerror: ${err.message}`));
  await page.goto(`/?file=${encodeURIComponent(file)}`);
  const canvas = page.getByTestId("spex-plane-canvas");
  await expect(canvas).toHaveAttribute("data-state", "ready", { timeout: 30_000 });
  await page.waitForFunction(() => !!(window as unknown as Partial<W>).spexNmrDraw);
  return problems;
}

function openMenu(page: Page, name: string): Promise<Locator> {
  return page
    .getByRole("menubar", { name: "Menu bar" })
    .getByRole("menuitem", { name, exact: true })
    .click()
    .then(() => page.getByRole("menu", { name }));
}

const plane = (page: Page) =>
  page.evaluate(() => {
    const p = (window as unknown as W).spexNmrDraw.store.getState().plane;
    return [p.xAxis, p.yAxis];
  });

test.describe("projections", () => {
  test.beforeEach(() => {
    rmSync(scratch, { recursive: true, force: true });
    mkdirSync(scratch, { recursive: true });
    for (const f of readdirSync(path.join(golden, "cube3d"))) {
      cpSync(path.join(golden, "cube3d", f), path.join(scratch, f));
    }
    // A basicFT3.com script whose output is the cube beside it.
    const ref = path.join(__dirname, "../crates/spex-runner/tests/data/proc_script/hnco_default.com");
    writeFileSync(path.join(scratch, "nmrproc.com"), readFileSync(ref, "utf8").replace("-out ft/test%03d.ft3", "-out test%03d.ft3"));
  });
  test.afterAll(() => rmSync(scratch, { recursive: true, force: true }));

  test("Show XY/XZ/YZ open ftproj/proj*.dat; Strips waits for P2-03; Draw picks the cube's plane", async ({ page }) => {
    const problems = await openWorkspace(page, CUBE);

    // Draw ▸ Plane XZ / YZ / XY choose the plane axes of the cube.
    await (await openMenu(page, "Draw")).getByRole("menuitemradio", { name: /Plane XZ/ }).click();
    await expect.poll(() => plane(page)).toEqual([0, 2]);
    const draw = await openMenu(page, "Draw");
    await expect(draw.getByRole("menuitemradio", { name: /Plane XZ/ })).toHaveAttribute("aria-checked", "true");
    await draw.getByRole("menuitemradio", { name: /Plane YZ/ }).click();
    await expect.poll(() => plane(page)).toEqual([1, 2]);
    await (await openMenu(page, "Draw")).getByRole("menuitemradio", { name: /Plane XY/ }).click();
    await expect.poll(() => plane(page)).toEqual([0, 1]);

    // The panel reads the 3D script: projection buttons and a disabled Strips.
    const p = page.getByTestId("spex-proc-panel");
    await p.getByRole("button", { name: "Read script" }).click();
    await expect(p.getByTestId("spex-proc-hand-edited")).toHaveCount(0);
    const row = p.getByTestId("spex-proc-projections");
    await expect(row.getByRole("button")).toHaveText(["Show XY", "Show XZ", "Show YZ", "Strips"]);
    await expect(row.getByRole("button", { name: "Strips" })).toBeDisabled();
    await expect(row.getByRole("button", { name: "Strips" })).toHaveAttribute("title", "Phase 2 (P2-03)");

    // What the panel asks for after Execute: the projections, beside the script.
    const res = await page.request.post("/api/v1/processing/projections", {
      data: { input: CUBE, outDir: `${SCRATCH}/ftproj` },
    });
    expect(res.ok(), await res.text()).toBe(true);
    expect((await res.json()).files.map((f: { path: string }) => f.path)).toEqual(
      ["XY", "XZ", "YZ"].map((k) => `${SCRATCH}/ftproj/proj${k}.dat`),
    );
    expect(existsSync(path.join(scratch, "ftproj/projXZ.dat"))).toBe(true);

    // Show XZ opens the projection: a 2D spectrum, X by Z (64 x 8).
    await row.getByRole("button", { name: "Show XZ" }).click();
    await expect(page.getByTestId("spex-status-bar").getByRole("status")).toContainText(`${SCRATCH}/ftproj/projXZ.dat`);
    await expect(page.getByTestId("spex-plane-canvas")).toHaveAttribute("data-state", "ready");
    const shown = await page.evaluate(() => {
      const s = (window as unknown as W).spexNmrDraw.store.getState();
      return s.spectra[s.activeId!]!.axes.map((a) => a.size);
    });
    expect(shown).toEqual([64, 8]);
    // The panel stays on its script, with Show XZ pressed.
    await expect(row.getByRole("button", { name: "Show XZ" })).toHaveAttribute("aria-pressed", "true");
    await row.getByRole("button", { name: "Show YZ" }).click();
    await expect(page.getByTestId("spex-status-bar").getByRole("status")).toContainText("projYZ.dat");
    await expect(row.getByRole("button", { name: "Show YZ" })).toHaveAttribute("aria-pressed", "true");
    // 2D data: the Draw ▸ Plane items have nothing to choose.
    const menu = await openMenu(page, "Draw");
    await expect(menu.getByRole("menuitemradio", { name: /Plane XZ/ })).toHaveAttribute("aria-disabled", "true");
    await page.keyboard.press("Escape");
    expect(problems).toEqual([]);
  });
});
