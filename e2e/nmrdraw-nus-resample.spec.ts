// P1-30: the processing panel's NUS Resampling mode (docs/specs/P1_NUS.md
// §0.2, §3). Special ▸ NUS Resampling on the uniform HSQC writes nuslist_us,
// nus.fid and mask.fid as nmrDraw's -resample start-up does (byte-identical
// to nmrDraw's own output when ~/spex-try/nus-ref/hsqc-resample is here);
// the schedule editor resamples; Update writes both scripts with nmrDraw's
// resampleNMR.com line first (P1-32): nmrproc.com processes nus.fid into
// test.ft2, nmr_nus.com reconstructs it into ist_us.ft2; reopening the FID
// returns to the mode. With SPEX_NMRPIPE=1: every second increment, Execute
// FT (the FT script, then spex's full-data FT into full_test.ft2) and Execute
// NUS (IST, few iterations), then Compare opens ist_us.ft2 with the full-data
// FT beside, or with the FT script's output.
//
//   SPEX_NMRPIPE=1 SPEX_NMRBASE=/softwares/nmrpipe CI=1 pnpm test:e2e e2e/nmrdraw-nus-resample.spec.ts
//
// The NMRPipe run needs spex-nus beside spex-server (cargo build -p spex-conv --bin spex-nus).
import { copyFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";

import { expect, type Page, test } from "@playwright/test";

const NMRPIPE = process.env.SPEX_NMRPIPE === "1";
const golden = path.join(__dirname, "../fixtures/golden");
const SCRATCH = "e2e-p130";
const scratch = path.join(golden, SCRATCH);
const FID = `${SCRATCH}/test.fid`;
/** nmrDraw's -resample output on the full drb2d1 HSQC (and its test.fid). */
const ref = path.join(process.env.SPEX_NUS_REF ?? path.join(os.homedir(), "spex-try/nus-ref"), "hsqc-resample");
const HAVE_REF = existsSync(path.join(ref, "test.fid"));
/** The repo's cut of it (16 X points), for runs without the reference. */
const cut = path.join(__dirname, "../crates/spex-conv/tests/data/nus/hsqc_resample_cut");
const src = HAVE_REF ? ref : cut;

const RESAMPLE_LINE = "#!/bin/csh\nresampleNMR.com -in test.fid -sample nuslist_us -out nus.fid -mask mask.fid\n";
const IST_US_SCRIPT = `${RESAMPLE_LINE}ist2D.com -in nus.fid -mask mask.fid -out ist_us.ft2`;

async function openWorkspace(page: Page, file: string): Promise<string[]> {
  const problems: string[] = [];
  page.on("console", (msg) => {
    // Looking for scripts that do not exist yet is a 404 the panel expects.
    const missingScript = msg.text().includes("404") && /\/com\?path=[^&]*(nmrproc|nmr_nus)\.com/.test(msg.location().url);
    if (msg.type() === "error" && !missingScript) {
      problems.push(`console: ${msg.text()}`);
    }
  });
  page.on("pageerror", (err) => problems.push(`pageerror: ${err.message}`));
  await page.goto(`/?file=${encodeURIComponent(file)}`);
  const canvas = page.getByTestId("spex-plane-canvas");
  await expect(canvas).toHaveAttribute("data-state", /ready|error/, { timeout: 30_000 });
  await expect(canvas, (await page.getByTestId("spex-status-bar").getByRole("status").textContent()) ?? "").toHaveAttribute("data-state", "ready");
  return problems;
}

const panel = (page: Page) => page.getByTestId("spex-proc-panel");
const idle = (page: Page) => expect(panel(page)).toHaveAttribute("data-busy", "", { timeout: 30_000 });
const scheduleRows = () => readFileSync(path.join(scratch, "nuslist_us"), "utf8").split("\n").filter((l) => l.trim()).length;

/** Opens the uniform HSQC and turns on Special ▸ NUS Resampling. */
async function enterResampling(page: Page): Promise<string[]> {
  const problems = await openWorkspace(page, FID);
  await idle(page);
  const p = panel(page);
  await expect(p).toHaveAttribute("data-mode", "ft");
  await p.getByTestId("spex-proc-special").locator("summary").click();
  await p.getByLabel("NUS Resampling").click();
  await expect(p).toHaveAttribute("data-mode", "resample", { timeout: 30_000 });
  await idle(page);
  return problems;
}

test.describe("processing panel, NUS Resampling mode", () => {
  test.beforeEach(() => {
    rmSync(scratch, { recursive: true, force: true });
    mkdirSync(scratch, { recursive: true });
    copyFileSync(path.join(src, "test.fid"), path.join(scratch, "test.fid"));
  });
  test.afterAll(() => rmSync(scratch, { recursive: true, force: true }));

  test("entering the mode resamples as nmrDraw does; the schedule editor resamples; Update writes ist_us.ft2's script", async ({ page }) => {
    const problems = await enterResampling(page);
    const p = panel(page);
    await expect(p.getByTestId("spex-proc-mode")).toHaveText("NUS Resampling Mode");

    // resampleNMR.com's files, byte for byte nmrDraw's (the cut's when the full reference is not here).
    for (const f of ["nuslist_us", "nus.fid", "mask.fid"]) {
      expect(readFileSync(path.join(scratch, f)).equals(readFileSync(path.join(src, f))), `${f} equals nmrDraw's`).toBe(true);
    }
    expect(scheduleRows()).toBe(256);

    // The NUS Resampling section's four files; NUS mode's panel otherwise.
    const section = p.getByTestId("spex-proc-resample");
    await expect(section.getByLabel("NUS Schedule", { exact: true })).toHaveValue("nuslist_us");
    await expect(section.getByLabel("FID Name", { exact: true })).toHaveValue("test.fid");
    await expect(section.getByLabel("Resampled FID", { exact: true })).toHaveValue("nus.fid");
    await expect(section.getByLabel("Resample Mask", { exact: true })).toHaveValue("mask.fid");
    await expect(section.getByTestId("spex-proc-resample-count")).toHaveText("256 of 256 sampled");
    await expect(p.getByLabel("Output", { exact: true })).toHaveValue("ist_us.ft2");
    await expect(p.getByLabel("NUS Reconstruction")).toHaveValue("ist");
    await expect(p.getByTestId("spex-proc-lp")).toHaveCount(0);
    for (const name of ["Execute FT", "Execute NUS", "Show Mask", "Show Resampled", "Compare"]) {
      await expect(p.getByRole("button", { name, exact: true })).toBeVisible();
    }

    // Every second increment.
    await section.getByLabel("Schedule pattern").selectOption("every");
    await expect(section.getByTestId("spex-proc-resample-count")).toHaveText("128 of 256 sampled");
    expect(scheduleRows()).toBe(128);
    expect(readFileSync(path.join(scratch, "nuslist_us"), "utf8").startsWith("    0\n    2\n    4\n")).toBe(true);
    // Every third, from the second: typed, it resamples once typing settles.
    await section.getByLabel("Every n").fill("3");
    await section.getByLabel("First").fill("1");
    await expect(section.getByTestId("spex-proc-resample-count")).toHaveText("85 of 256 sampled");
    // Random, reproducible from the seed.
    await section.getByLabel("Schedule pattern").selectOption("random");
    await section.getByLabel("Count").fill("64");
    await expect(section.getByTestId("spex-proc-resample-count")).toHaveText("64 of 256 sampled");
    const random = readFileSync(path.join(scratch, "nuslist_us"), "utf8");
    expect(random.startsWith("    0\n")).toBe(true);
    // The schedule's text, edited.
    await section.getByLabel("Schedule pattern").selectOption("text");
    await expect(section.getByLabel("Schedule text")).toHaveValue(random);
    await section.getByLabel("Schedule text").fill("    0\n    1\n    5\n");
    await section.getByRole("button", { name: "Resample", exact: true }).click();
    await expect(section.getByTestId("spex-proc-resample-count")).toHaveText("3 of 256 sampled");
    expect(readFileSync(path.join(scratch, "nuslist_us"), "utf8")).toBe("    0\n    1\n    5\n");

    // Update writes nmr_nus.com on the resampled FID.
    await p.getByRole("button", { name: /^Update/ }).click();
    await expect(p.getByTestId("spex-proc-message")).toContainText("NUS Script: nmr_nus.com");
    expect(readFileSync(path.join(scratch, "nmr_nus.com"), "utf8")).toContain(IST_US_SCRIPT);
    const ft = readFileSync(path.join(scratch, "nmrproc.com"), "utf8");
    expect(ft.startsWith(RESAMPLE_LINE)).toBe(true);
    expect(ft).toContain("nmrPipe -in nus.fid");
    expect(ft).toContain("-out test.ft2");
    await expect(p).toHaveAttribute("data-dirty", "false");

    // Show Resampled opens nus.fid and the panel stays.
    await p.getByRole("button", { name: "Show Resampled" }).click();
    await expect(p.getByRole("button", { name: "Show Resampled" })).toHaveAttribute("aria-pressed", "true", { timeout: 30_000 });
    await expect(p).toHaveAttribute("data-mode", "resample");

    // Reopening the uniform FID (nuslist_us beside it) returns to the mode, with the edited schedule kept.
    await openWorkspace(page, FID);
    await idle(page);
    await expect(p).toHaveAttribute("data-mode", "resample");
    await expect(p.getByTestId("spex-proc-resample").getByTestId("spex-proc-resample-count")).toHaveText("3 of 256 sampled");
    await expect(p.getByLabel("Output", { exact: true })).toHaveValue("ist_us.ft2");
    // Both scripts read back as written.
    await expect(p).toHaveAttribute("data-dirty", "false");

    // Leaving the mode: the normal panel.
    await p.getByTestId("spex-proc-special").locator("summary").click();
    await p.getByLabel("NUS Resampling").click();
    await expect(p).toHaveAttribute("data-mode", "ft");

    expect(problems).toEqual([]);
  });

  test("the section's \"…\" chooses the resampling mask: it resamples into it, and Settings' NUS Mask follows", async ({ page }) => {
    // Any file will do: the resample replaces it.
    writeFileSync(path.join(scratch, "mask2.fid"), "");
    const problems = await enterResampling(page);
    const p = panel(page);
    const section = p.getByTestId("spex-proc-resample");
    await section.getByRole("button", { name: "Choose Resample Mask" }).click();
    const browser = page.getByRole("dialog", { name: "Choose Resample Mask" });
    // The server's file list, in the script's directory, the current mask selected.
    await expect(browser.getByTestId("spex-file-browser-dir")).toHaveText(`/${SCRATCH}`);
    await expect(browser.getByRole("option", { name: "mask.fid", exact: true })).toHaveAttribute("aria-selected", "true");
    await browser.getByRole("option", { name: "mask2.fid" }).dblclick();
    await expect(browser).toHaveCount(0);
    await expect(section.getByLabel("Resample Mask", { exact: true })).toHaveValue("mask2.fid");
    // Applied as a typed name and Enter: resampled into it.
    await expect.poll(() => readFileSync(path.join(scratch, "mask2.fid")).equals(readFileSync(path.join(scratch, "mask.fid")))).toBe(true);
    await idle(page);
    await expect(section.getByTestId("spex-proc-resample-count")).toHaveText("256 of 256 sampled");
    await page.getByRole("button", { name: "Settings…", exact: true }).click();
    const settings = page.getByRole("dialog", { name: "Processing settings" });
    await expect(settings.getByLabel("NUS Mask", { exact: true })).toHaveValue("mask2.fid");
    await settings.getByRole("button", { name: "Done" }).click();
    await p.getByRole("button", { name: /^Update/ }).click();
    await expect(p.getByTestId("spex-proc-message")).toContainText("NUS Script: nmr_nus.com");
    expect(readFileSync(path.join(scratch, "nmr_nus.com"), "utf8")).toContain("-mask mask2.fid");
    expect(readFileSync(path.join(scratch, "nmrproc.com"), "utf8")).toContain("-mask mask2.fid");
    expect(problems).toEqual([]);
  });

  test("every second increment, reconstructed with IST, opens next to the full-data spectrum", async ({ page }) => {
    test.skip(!NMRPIPE, "needs a local 64-bit NMRPipe: set SPEX_NMRPIPE=1 (and SPEX_NMRBASE)");
    test.skip(!HAVE_REF, `needs the HSQC at ${ref}`);
    test.setTimeout(300_000);
    const problems = await enterResampling(page);
    const p = panel(page);
    const section = p.getByTestId("spex-proc-resample");
    await section.getByLabel("Schedule pattern").selectOption("every");
    await expect(section.getByTestId("spex-proc-resample-count")).toHaveText("128 of 256 sampled");

    await p.getByRole("button", { name: /^Update/ }).click();
    await expect(p).toHaveAttribute("data-dirty", "false");
    // A few iterations, as Edit NUS would add them by hand.
    const nus = path.join(scratch, "nmr_nus.com");
    const text = readFileSync(nus, "utf8");
    expect(text).toContain(IST_US_SCRIPT);
    writeFileSync(nus, text.replace(/ \n$/, " \\\n          -istIter 5\n"));

    // The FT script (resampled data), then spex's full-data FT.
    await p.getByRole("button", { name: "Execute FT" }).click();
    await expect(p.getByTestId("spex-proc-message")).toContainText("Script finished", { timeout: 120_000 });
    await expect(p.getByTestId("spex-proc-message")).toContainText("full_test.ft2");
    expect(existsSync(path.join(scratch, "test.ft2"))).toBe(true);
    expect(existsSync(path.join(scratch, "full_test.ft2"))).toBe(true);

    // The subsampled data, reconstructed.
    await p.getByRole("button", { name: "Execute NUS" }).click();
    await page.getByRole("dialog", { name: "Execute NUS Script" }).getByRole("button", { name: "Continue" }).click();
    await expect(p.getByTestId("spex-proc-message")).toContainText("NUS script finished", { timeout: 240_000 });
    expect(existsSync(path.join(scratch, "ist_us.ft2"))).toBe(true);

    // Compare: the reconstruction in the view, the full-data FT beside it.
    await p.getByRole("button", { name: "Compare", exact: true }).click();
    await expect(p.getByRole("button", { name: "Show NUS", exact: true })).toHaveAttribute("aria-pressed", "true", { timeout: 30_000 });
    await expect(page.getByTestId("spex-plane-canvas")).toHaveAttribute("data-state", "ready");
    const compare = page.getByTestId("spex-compare");
    await expect(compare).toHaveAttribute("data-path", `${SCRATCH}/full_test.ft2`);
    await expect(page.getByTestId("spex-compare-canvas")).toHaveAttribute("data-state", "ready", { timeout: 30_000 });
    // Side by side.
    const main = await page.getByTestId("spex-viewer").boundingBox();
    const beside = await compare.boundingBox();
    expect(main && beside && beside.x >= main.x + main.width - 1).toBe(true);
    if (process.env.SPEX_E2E_SHOT) await page.screenshot({ path: process.env.SPEX_E2E_SHOT });
    await compare.getByRole("button", { name: "Close compare" }).click();
    await expect(compare).toHaveCount(0);

    // Or with the FT script's output (the FT of the resampled data).
    await p.getByLabel("Compare with").selectOption("ft");
    await p.getByRole("button", { name: "Compare", exact: true }).click();
    await expect(compare).toHaveAttribute("data-path", `${SCRATCH}/test.ft2`, { timeout: 30_000 });
    await expect(page.getByTestId("spex-compare-canvas")).toHaveAttribute("data-state", "ready", { timeout: 30_000 });
    await compare.getByRole("button", { name: "Close compare" }).click();

    expect(problems).toEqual([]);
  });
});
