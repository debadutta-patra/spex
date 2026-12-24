// P1-17: the processing panel. A FID with no nmrproc.com starts from
// basicFT's defaults; Update writes the script (showing a diff first when the
// file was edited outside the panel), Edit opens the editor, the phase
// fields follow the phasing row's settled phase. With SPEX_NMRPIPE=1:
// change a setting, Update, Execute, Show FT, and the spectrum is in ppm with
// the size the script asks for.
//
//   SPEX_NMRPIPE=1 SPEX_NMRBASE=/softwares/nmrpipe CI=1 pnpm test:e2e
import { cpSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";

import { expect, type Page, test } from "@playwright/test";

import type { SpexStore } from "../packages/spex-ui/src/state/store";

type W = { spexNmrDraw: { store: SpexStore; comText(): string | null } };

const NMRPIPE = process.env.SPEX_NMRPIPE === "1";
const golden = path.join(__dirname, "../fixtures/golden");
const SCRATCH = "e2e-p117";
const scratch = path.join(golden, SCRATCH);
const FID = `${SCRATCH}/2d_hypercomplex.fid`;
const script = path.join(scratch, "nmrproc.com");

async function openWorkspace(page: Page, file: string): Promise<string[]> {
  const problems: string[] = [];
  page.on("console", (msg) => {
    // Looking for a script that does not exist yet is a 404 the panel expects.
    const missingScript = msg.text().includes("404") && /\/com\?path=[^&]*(nmrproc|my_ft)\.com/.test(msg.location().url);
    if (msg.type() === "error" && !missingScript) {
      problems.push(`console: ${msg.text()}`);
    }
  });
  page.on("pageerror", (err) => problems.push(`pageerror: ${err.message}`));
  await page.goto(`/?file=${encodeURIComponent(file)}`);
  const canvas = page.getByTestId("spex-plane-canvas");
  await expect(canvas).toHaveAttribute("data-state", /ready|error/, { timeout: 30_000 });
  await expect(canvas, (await page.getByTestId("spex-status-bar").getByRole("status").textContent()) ?? "").toHaveAttribute("data-state", "ready");
  await page.waitForFunction(() => !!(window as unknown as Partial<W>).spexNmrDraw);
  return problems;
}

const panel = (page: Page) => page.getByTestId("spex-proc-panel");

/** Waits until the panel has loaded (not busy) and shows a form. */
async function panelReady(page: Page) {
  await expect(panel(page)).toHaveAttribute("data-busy", "");
  await expect(panel(page).getByLabel("Output", { exact: true })).toBeVisible();
}

function freshScratch() {
  rmSync(scratch, { recursive: true, force: true });
  mkdirSync(scratch, { recursive: true });
  cpSync(path.join(golden, "2d_hypercomplex.fid"), path.join(scratch, "2d_hypercomplex.fid"));
}

test.describe("processing panel", () => {
  test.beforeEach(freshScratch);
  test.afterAll(() => rmSync(scratch, { recursive: true, force: true }));

  test("a FID with no script starts from defaults; Update writes it, and a hand edit shows a diff first", async ({ page }) => {
    const problems = await openWorkspace(page, FID);
    await panelReady(page);
    const p = panel(page);

    // Defaults, not a "not found" error.
    await expect(p.getByTestId("spex-proc-script")).toContainText(`${SCRATCH}/nmrproc.com (new)`);
    await expect(p.getByRole("alert")).toHaveCount(0);
    await expect(p.getByLabel("Output", { exact: true })).toHaveValue("test.ft2");
    await expect(p.getByTestId("spex-proc-axis-x")).toBeVisible();
    await expect(p.getByTestId("spex-proc-axis-y")).toBeVisible();
    await expect(p.getByTestId("spex-proc-axis-z")).toHaveCount(0);
    await expect(p.getByLabel("X window")).toHaveValue("SP");
    await expect(p.getByLabel("X pow")).toHaveValue("2");
    await expect(p.getByLabel("Y pow")).toHaveValue("1");
    // 2D data: no plane buttons (as nmrDraw); Other Options shown but disabled.
    await expect(p.getByRole("button", { name: "Show XY" })).toHaveCount(0);
    // NUS-Style Extrapolation (P1-29) renames the default output as nmrDraw does, and back.
    await expect(p.getByLabel("NUS-Style Extrapolation")).toHaveValue("");
    await p.getByTestId("spex-proc-special").locator("summary").click();
    await p.getByLabel("NUS-Style Extrapolation").selectOption("smile");
    await expect(p.getByLabel("Output", { exact: true })).toHaveValue("smile.ft2");
    await expect(p.getByLabel("Y NUS zero fill")).toBeVisible();
    await p.getByLabel("NUS-Style Extrapolation").selectOption("");
    await expect(p.getByLabel("Output", { exact: true })).toHaveValue("test.ft2");
    await expect(p.getByLabel("Other Options")).toBeDisabled();
    await expect(p.getByLabel("Exchange Y and Z Axis")).toBeDisabled();
    // One plane (basicFT2.com -xy/-xz/-xa) is for 3D/4D plane series only.
    await expect(p.getByLabel("One Plane Only")).toHaveCount(0);
    // nmrDraw's menus: SOL, baseline, presets (Auto on X only).
    await expect(p.getByLabel("X solvent filter")).toHaveValue("none");
    await expect(p.getByLabel("X baseline")).toHaveValue("none");
    await expect(p.getByLabel("X phase presets").locator("option", { hasText: "Auto" })).toHaveCount(1);
    await expect(p.getByLabel("Y phase presets").locator("option", { hasText: "Auto" })).toHaveCount(0);
    // The store's script is the panel's.
    expect(await page.evaluate(() => (window as unknown as W).spexNmrDraw.store.getState().nmrdraw.comPath)).toBe(
      `${SCRATCH}/nmrproc.com`,
    );

    // Update writes the script; no diff for a new file.
    await expect(p).toHaveAttribute("data-dirty", "true");
    await p.getByRole("button", { name: /^Update/ }).click();
    await expect(p.getByTestId("spex-proc-message")).toHaveText(`Wrote ${SCRATCH}/nmrproc.com`);
    await expect(p).toHaveAttribute("data-dirty", "false");
    const written = readFileSync(script, "utf8");
    expect(written).toContain("nmrPipe -in 2d_hypercomplex.fid");
    expect(written).toMatch(/-out test\.ft2/);

    // A second Update with a change and no edit on disk: no diff either.
    await p.getByLabel("Y zero fill", { exact: true }).fill("2");
    await expect(p).toHaveAttribute("data-dirty", "true");
    await p.getByRole("button", { name: /^Update/ }).click();
    await expect(p).toHaveAttribute("data-dirty", "false");
    await expect(p.getByTestId("spex-proc-message")).toHaveText(`Wrote ${SCRATCH}/nmrproc.com`);
    expect(readFileSync(script, "utf8")).toMatch(/ZF -zf 2 -auto/);

    // Edited by hand outside the panel (a stage basicFT does not write): reload says so.
    const hand = readFileSync(script, "utf8").replace("| nmrPipe -fn TP", "| nmrPipe -fn MC \\\n| nmrPipe -fn TP");
    writeFileSync(script, hand);
    await p.getByRole("button", { name: "Reload script" }).click();
    await expect(p.getByTestId("spex-proc-hand-edited")).toBeVisible();

    // Update shows the diff; Cancel leaves the file alone, Replace writes it.
    await p.getByRole("button", { name: /^Update/ }).click();
    const dialog = page.getByRole("dialog", { name: "Replace processing script" });
    await expect(dialog).toBeVisible();
    await expect(dialog.locator('[data-op="del"]').filter({ hasText: "MC" })).toHaveCount(1);
    await dialog.getByRole("button", { name: "Cancel" }).click();
    await expect(dialog).toHaveCount(0);
    expect(readFileSync(script, "utf8")).toBe(hand);
    await p.getByRole("button", { name: /^Update/ }).click();
    await dialog.getByRole("button", { name: "Replace script" }).click();
    await expect(dialog).toHaveCount(0);
    await expect(p.getByTestId("spex-proc-hand-edited")).toHaveCount(0);
    expect(readFileSync(script, "utf8")).not.toContain("-fn MC");

    // Edit Script opens the script editor on the same file.
    await p.getByRole("button", { name: "Edit Script", exact: true }).click();
    await expect(page.getByTestId("spex-macro-editor")).toBeVisible();
    await expect.poll(() => page.evaluate(() => (window as unknown as W).spexNmrDraw.comText())).toBe(readFileSync(script, "utf8"));
    expect(problems).toEqual([]);
  });

  test("the phase fields follow the phasing row, and typed phase settles into it", async ({ page }) => {
    const problems = await openWorkspace(page, FID);
    await panelReady(page);
    const p = panel(page);
    await page.evaluate(() => (window as unknown as W).spexNmrDraw.store.getState().actions.setPhase({ p0: 45, p1: -12.5, axis: 0 }));
    await expect(p.getByLabel("X P0")).toHaveValue("45.0");
    await expect(p.getByLabel("X P1")).toHaveValue("-12.5");
    await expect(p.getByLabel("Y P0")).toHaveValue("0.0");

    await p.getByLabel("X P0").fill("30");
    await expect
      .poll(() => page.evaluate(() => (window as unknown as W).spexNmrDraw.store.getState().nmrdraw.phase.p0))
      .toBeCloseTo(30, 4);
    // Another axis' phase does not move the phasing row (it phases X).
    await p.getByLabel("Y P0").fill("90");
    await page.waitForTimeout(400);
    expect(await page.evaluate(() => (window as unknown as W).spexNmrDraw.store.getState().nmrdraw.phase.p0)).toBeCloseTo(30, 4);
    // The script's own output is another spectrum: the row starts at 0, and the panel keeps what the script applies.
    cpSync(path.join(golden, "2d_real.ft2"), path.join(scratch, "test.ft2"));
    await page.getByRole("menuitem", { name: "File" }).click();
    await page.getByRole("menuitem", { name: /Open…/ }).click();
    await page.getByLabel("Spectrum path").fill(`${SCRATCH}/test.ft2`);
    await page.getByRole("button", { name: "Open", exact: true }).click();
    await expect
      .poll(() => page.evaluate(() => (window as unknown as W).spexNmrDraw.store.getState().nmrdraw.phase.p0))
      .toBe(0);
    await expect(p.getByLabel("X P0")).toHaveValue("30");
    await expect(p.getByLabel("Y P0")).toHaveValue("90");
    expect(problems).toEqual([]);
  });

  test("menus and presets write nmrDraw's flags; Settings saves, reads and renames", async ({ page }) => {
    const problems = await openWorkspace(page, FID);
    await panelReady(page);
    const p = panel(page);

    await p.getByLabel("X solvent filter").selectOption("polyTime");
    await p.getByLabel("Y baseline").selectOption("2");
    await p.getByLabel("Y phase presets").selectOption("-90.0 180.0");
    await expect(p.getByLabel("Y P0")).toHaveValue("-90.0");
    await expect(p.getByLabel("Y P1")).toHaveValue("180.0");
    await p.getByLabel("X region presets").selectOption("11.5ppm 5.5ppm");
    await expect(p.getByLabel("X extract x1")).toHaveValue("11.5ppm");
    await p.getByTestId("spex-proc-lp").locator("summary").click();
    await p.getByLabel("Use Y-Axis Linear Prediction").check();
    await expect(p.getByLabel("Y LP order")).toHaveValue("8");
    await p.getByLabel("Y LP mode").selectOption("ps90-180");
    await p.getByLabel("Y FT -neg").check();

    // Save Parameters: procParm.txt beside the script, in nmrDraw's format.
    await page.getByRole("button", { name: "Settings…", exact: true }).click();
    const settings = page.getByRole("dialog", { name: "Processing settings" });
    await expect(settings.getByLabel("FT Script", { exact: true })).toHaveValue("nmrproc.com");
    // No mask beside this FID: NUS Mask and NUS Schedule are empty (naming one enters NUS mode, P1-29).
    await expect(settings.getByLabel("NUS Mask", { exact: true })).toHaveValue("");
    await expect(settings.getByLabel("NUS Schedule", { exact: true })).toHaveValue("");
    await expect(settings.getByLabel("Parameter file", { exact: true })).toHaveValue(`${SCRATCH}/procParm.txt`);
    await settings.getByRole("button", { name: "Save Parameters…" }).click();
    await expect(p.getByTestId("spex-proc-message")).toHaveText(`Saved parameters to ${SCRATCH}/procParm.txt`);
    const parm = readFileSync(path.join(scratch, "procParm.txt"), "utf8");
    expect(parm).toContain("xSOL            2 POLY,time\n");
    expect(parm).toContain("yBASE_VAL       3 ord=2\n");
    expect(parm).toContain("yLP_VAL         3 mir\n");
    expect(parm).toContain("yFT_VAL         1 neg\n");
    expect(parm).toContain("ftScriptName    nmrproc.com\n");

    // Rename the script (Settings ▸ FT Script); Update Script now also writes the parameter file.
    await settings.getByLabel("FT Script", { exact: true }).fill("my_ft.com");
    await settings.getByRole("button", { name: "Done" }).click();
    await expect(settings).toHaveCount(0);
    await expect(p.getByTestId("spex-proc-script")).toContainText(`${SCRATCH}/my_ft.com (new)`);
    await p.getByRole("button", { name: /^Update Script/ }).click();
    await expect(p.getByTestId("spex-proc-message")).toHaveText(`Wrote ${SCRATCH}/my_ft.com and ${SCRATCH}/procParm.txt`);
    const text = readFileSync(path.join(scratch, "my_ft.com"), "utf8");
    expect(text).toMatch(/POLY -time/);
    expect(text).toMatch(/LP -ps90-180 -ord 8/);
    expect(text).toMatch(/PS -p0 -90\.0 -p1 180\.0/);
    expect(text).toMatch(/EXT -x1 11\.5ppm -xn 5\.5ppm -sw/);
    expect(readFileSync(path.join(scratch, "procParm.txt"), "utf8")).toContain("ftScriptName    my_ft.com\n");

    // Change the form, then Read Parameters brings the file's values back.
    await p.getByLabel("Y baseline").selectOption("none");
    await page.getByRole("button", { name: "Settings…", exact: true }).click();
    await settings.getByRole("button", { name: "Read Parameters…" }).click();
    await expect(p.getByTestId("spex-proc-message")).toHaveText(`Read parameters from ${SCRATCH}/procParm.txt`);
    await settings.getByRole("button", { name: "Done" }).click();
    await expect(p.getByLabel("Y baseline")).toHaveValue("2");
    await expect(p.getByLabel("X solvent filter")).toHaveValue("polyTime");
    await expect(p).toHaveAttribute("data-dirty", "false");
    expect(problems).toEqual([]);
  });

  test("processed data reads the script on request; a hand-written one says so", async ({ page }) => {
    // fixtures/golden/nmrproc.com is a one-line script, not basicFT's form. Read only.
    const problems = await openWorkspace(page, "2d_real.ft2");
    const p = panel(page);
    const read = p.getByRole("button", { name: "Read script" });
    await expect(read).toBeEnabled();
    await expect(p.getByLabel("Output", { exact: true })).toHaveCount(0);
    await read.click();
    await expect(p.getByTestId("spex-proc-hand-edited")).toBeVisible();
    await expect(p.getByTestId("spex-proc-script")).toContainText("nmrproc.com");
    expect(problems).toEqual([]);
  });

  test("the pill says how form and script stand; Execute asks before it replaces a script edited by hand", async ({ page }) => {
    const problems = await openWorkspace(page, FID);
    await panelReady(page);
    const p = panel(page);
    const pill = p.getByTestId("spex-proc-pill");
    await expect(pill).toHaveAttribute("data-kind", "notWritten");
    await p.getByRole("button", { name: /^Update/ }).click();
    await expect(pill).toHaveAttribute("data-kind", "notRun");
    await p.getByLabel("Y pow").fill("2");
    await expect(pill).toHaveAttribute("data-kind", "notWritten");
    await p.getByLabel("Y pow").fill("1");
    await expect(pill).toHaveAttribute("data-kind", "notRun");

    // Saved in the script editor: a form without changes follows it.
    await p.getByRole("button", { name: "Edit Script", exact: true }).click();
    const editor = page.getByTestId("spex-macro-editor");
    await expect.poll(() => page.evaluate(() => (window as unknown as W).spexNmrDraw.comText())).toContain("SP -off 0.5 -end 0.95 -pow 2");
    await editor.locator(".cm-content").click();
    await page.keyboard.press("ControlOrMeta+a");
    const written = readFileSync(script, "utf8");
    await page.keyboard.insertText(written.replace("-pow 2", "-pow 1"));
    await editor.getByTestId("spex-com-save").click();
    await expect(p.getByLabel("X pow")).toHaveValue("1");
    await expect(p).toHaveAttribute("data-dirty", "false");
    await editor.getByRole("button", { name: "Close macro editor" }).click();

    // Edited by hand elsewhere, and the form changed: a question, and Cancel runs and writes nothing.
    const hand = readFileSync(script, "utf8").replace("| nmrPipe -fn TP", "| nmrPipe -fn MC \\\n| nmrPipe -fn TP");
    writeFileSync(script, hand);
    await p.getByRole("button", { name: "Reload script" }).click();
    await expect(p.getByTestId("spex-proc-hand-edited")).toBeVisible();
    await p.getByLabel("Y zero fill", { exact: true }).fill("2");
    await p.getByRole("button", { name: "Execute Script", exact: true }).click();
    const dialog = page.getByRole("dialog", { name: "Replace processing script" });
    await expect(dialog.getByRole("button", { name: "Replace and run" })).toBeVisible();
    await expect(dialog.getByRole("button", { name: "Run without replacing" })).toBeVisible();
    await dialog.getByRole("button", { name: "Cancel" }).click();
    await expect(dialog).toHaveCount(0);
    expect(readFileSync(script, "utf8")).toBe(hand);
    await expect(page.getByTestId("spex-job-status")).not.toHaveAttribute("data-state", /.+/);
    expect(problems).toEqual([]);
  });

  test("nothing scrolls sideways at the smallest width, and the path keeps its last folder", async ({ page }) => {
    await openWorkspace(page, FID);
    await panelReady(page);
    const p = panel(page);
    await page.getByRole("separator", { name: "Resize processing panel" }).focus();
    await page.keyboard.press("Home");
    const left = page.getByTestId("spex-left-panel");
    await expect.poll(async () => (await left.boundingBox())!.width).toBe(280);
    await p.getByLabel("X extract", { exact: true }).check();
    for (const id of ["spex-proc-lp", "spex-proc-special"]) await p.getByTestId(id).locator("summary").click();
    await p.getByLabel("Use Y-Axis Linear Prediction").check();
    await p.getByLabel("X phase presets").selectOption("Auto 0.0");
    await expect(p.getByTestId("spex-proc-autophase")).toBeVisible();
    // Neither the panel nor any card in it is wider than its place.
    const wide = await left.evaluate((el) =>
      [el.lastElementChild!, ...Array.from(el.querySelectorAll("details, details > div, .spex-segments"))]
        .filter((e) => e.scrollWidth > e.clientWidth + 1)
        .map((e) => `${e.tagName} ${(e as HTMLElement).dataset.testid ?? ""} ${e.scrollWidth} > ${e.clientWidth}`),
    );
    expect(wide).toEqual([]);
    await expect(p.getByTestId("spex-proc-script")).toHaveAttribute("title", `${SCRATCH}/nmrproc.com`);
  });

  test("after a click on a button or a checkbox the keys still go to the plot; a field keeps them", async ({ page }) => {
    await openWorkspace(page, FID);
    await panelReady(page);
    const p = panel(page);
    const row = page.getByTestId("spex-phasing-row");
    const dollar = async (shown: boolean) => {
      await page.keyboard.press("$");
      await (shown ? expect(row).toBeVisible() : expect(row).toBeHidden());
    };
    await p.getByLabel("X FT -neg").click();
    await expect(p.getByLabel("X FT -neg")).toBeChecked();
    await dollar(true);
    await p.getByRole("button", { name: /^Update/ }).click();
    await expect(p.getByTestId("spex-proc-message")).toBeVisible();
    await dollar(false);
    // Space is the checkbox's own.
    await p.getByLabel("X FT -neg").focus();
    await page.keyboard.press("Space");
    await expect(p.getByLabel("X FT -neg")).not.toBeChecked();
    await p.getByLabel("X pow").click();
    await page.keyboard.press("$");
    await expect(row).toBeHidden();
  });

  test("with NMRPipe: Execute writes a changed form first, and a failed run leads to the Job log", async ({ page }) => {
    test.skip(!NMRPIPE, "needs a local 64-bit NMRPipe: set SPEX_NMRPIPE=1 (and SPEX_NMRBASE)");
    const problems = await openWorkspace(page, FID);
    await panelReady(page);
    const p = panel(page);
    const pill = p.getByTestId("spex-proc-pill");
    const run = p.getByRole("button", { name: "Execute Script", exact: true });
    // No script yet: Execute writes the defaults and runs them.
    await run.click();
    await expect(pill).toHaveAttribute("data-kind", "upToDate", { timeout: 60_000 });
    // From the menu too.
    await p.getByLabel("X zero fill", { exact: true }).fill("2");
    await page.getByRole("menuitem", { name: "Proc", exact: true }).click();
    await page.getByRole("menuitem", { name: /Execute script/ }).click();
    await expect(pill).toHaveAttribute("data-kind", "upToDate", { timeout: 60_000 });
    expect(readFileSync(script, "utf8")).toMatch(/ZF -zf 2 -auto/);

    // A script edited by hand runs as it is while the form beside it is unchanged.
    const hand = "#!/bin/csh\necho by hand\nnmrPipe -in missing.fid -out byhand.ft2 -ov\n";
    writeFileSync(script, hand);
    await p.getByRole("button", { name: "Reload script" }).click();
    await expect(pill).toHaveAttribute("data-kind", "notRun");
    await run.click();
    await expect(pill).toHaveAttribute("data-kind", "failed", { timeout: 60_000 });
    expect(readFileSync(script, "utf8")).toBe(hand);
    await page.getByRole("button", { name: "Collapse dock" }).click();
    await pill.click();
    await expect(page.getByTestId("spex-job-log")).toBeVisible();
    await expect(page.getByTestId("spex-job-log")).toContainText("by hand");

    // With a changed form Execute asks; running without replacing leaves the file.
    await p.getByLabel("X zero fill", { exact: true }).fill("3");
    await run.click();
    const dialog = page.getByRole("dialog", { name: "Replace processing script" });
    await dialog.getByRole("button", { name: "Run without replacing" }).click();
    await expect(pill).toHaveAttribute("data-kind", "failed", { timeout: 60_000 });
    expect(readFileSync(script, "utf8")).toBe(hand);
    await p.getByLabel("X zero fill", { exact: true }).fill("1");
    await run.click();
    await dialog.getByRole("button", { name: "Replace and run" }).click();
    await expect(pill).toHaveAttribute("data-kind", "upToDate", { timeout: 60_000 });
    expect(readFileSync(script, "utf8")).toMatch(/ZF -zf 1 -auto/);
    // The switch marks what is shown.
    await p.getByRole("button", { name: "Show FT", exact: true }).click();
    await expect(p.getByRole("button", { name: "Show FT", exact: true })).toHaveAttribute("aria-pressed", "true");
    await expect(p.getByRole("button", { name: "Show FID", exact: true })).toHaveAttribute("aria-pressed", "false");
    expect(problems).toEqual([]);
  });

  test("with NMRPipe: change a setting, Update, Execute, Show FT: the spectrum is in ppm at the script's size", async ({ page }) => {
    test.skip(!NMRPIPE, "needs a local 64-bit NMRPipe: set SPEX_NMRPIPE=1 (and SPEX_NMRBASE)");
    const problems = await openWorkspace(page, FID);
    await panelReady(page);
    const p = panel(page);
    await expect(page.getByTestId("spex-viewer")).toHaveAttribute("data-units", "pts,pts");
    const fid = await page.evaluate(() => {
      const s = (window as unknown as W).spexNmrDraw.store.getState();
      return s.spectra[s.activeId!]!.axes.map((a) => a.size);
    });

    // One setting: zero fill X twice (-zf 2) instead of once.
    await p.getByLabel("X zero fill", { exact: true }).fill("2");
    await p.getByRole("button", { name: /^Update/ }).click();
    await expect(p.getByTestId("spex-proc-message")).toHaveText(`Wrote ${SCRATCH}/nmrproc.com`);
    expect(readFileSync(script, "utf8")).toMatch(/ZF -zf 2 -auto/);

    await p.getByRole("button", { name: "Execute Script", exact: true }).click();
    await expect(page.getByTestId("spex-job-status")).toHaveAttribute("data-state", "finished", { timeout: 60_000 });
    await expect(p.getByTestId("spex-proc-pill")).toHaveAttribute("data-kind", "upToDate");

    await p.getByRole("button", { name: "Show FT", exact: true }).click();
    await expect(page.getByTestId("spex-status-bar").getByRole("status")).toContainText(`${SCRATCH}/test.ft2`);
    await expect(page.getByTestId("spex-plane-canvas")).toHaveAttribute("data-state", "ready");
    await expect(page.getByTestId("spex-viewer")).toHaveAttribute("data-units", "ppm,ppm");
    const ft = await page.evaluate(() => {
      const s = (window as unknown as W).spexNmrDraw.store.getState();
      const m = s.spectra[s.activeId!]!;
      return { path: m.path, sizes: m.axes.map((a) => a.size), domains: m.axes.map((a) => a.domain) };
    });
    expect(ft.domains).toEqual(["freq", "freq"]);
    // X: complex points ×4 (-zf 2), to a power of two (-auto), real after PS -di, EXT 0%–100%.
    // Y: ×2 (-zf 1), the same rounding. The FID shows two rows for each complex Y point.
    const pow2 = (n: number) => 2 ** Math.ceil(Math.log2(n));
    expect(ft.sizes).toEqual([pow2(fid[0]! * 4), pow2((fid[1]! / 2) * 2)]);
    // The panel keeps the script it showed (the output is the script's own).
    await expect(p.getByTestId("spex-proc-script")).toContainText(`${SCRATCH}/nmrproc.com`);
    await expect(p.getByLabel("X zero fill", { exact: true })).toHaveValue("2");

    // Show FID goes back to the input.
    await p.getByRole("button", { name: "Show FID", exact: true }).click();
    await expect(page.getByTestId("spex-viewer")).toHaveAttribute("data-units", "pts,pts");
    expect(problems).toEqual([]);
  });
});
