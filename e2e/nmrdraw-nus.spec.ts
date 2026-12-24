// P1-29: the processing panel's NUS mode (docs/specs/P1_NUS.md §3). An
// expanded NUS FID with mask/ and nuslist beside it opens in NUS mode; Update
// writes nmrproc.com and nmr_nus.com (§0.1, IST and SMILE); Show Mask opens
// the mask. With SPEX_NMRPIPE=1 and the IST reference cut
// (~/spex-try/nus-ref/ist-ref/hnca_cut, or $SPEX_NUS_REF/ist-ref): Execute
// NUS with a few IST iterations finishes, then Show NUS and Show NUS XY open
// the reconstruction and its projection.
//
//   SPEX_NMRPIPE=1 SPEX_NMRBASE=/softwares/nmrpipe CI=1 pnpm test:e2e e2e/nmrdraw-nus.spec.ts
//
// The NMRPipe run needs spex-nus beside spex-server (cargo build -p spex-conv --bin spex-nus).
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";

import { expect, type Page, test } from "@playwright/test";

const NMRPIPE = process.env.SPEX_NMRPIPE === "1";
const golden = path.join(__dirname, "../fixtures/golden");
const SCRATCH = "e2e-p129";
const scratch = path.join(golden, SCRATCH);
const FID = `${SCRATCH}/fid/test%03d.fid`;
const repoCut = path.join(__dirname, "../crates/spex-conv/tests/data/nus/hnca_cut");
const istRef = path.join(process.env.SPEX_NUS_REF ?? path.join(os.homedir(), "spex-try/nus-ref"), "ist-ref/hnca_cut");

/** What nmrDraw saved and wrote for this cut with RIST, Extrapolate off. */
const probe = path.join(__dirname, "../fixtures/nmrdraw-probes-2026-12-19/nus-rist-noext");

const IST_SCRIPT =
  "#!/bin/csh\nist3D.com -in fid/test%03d.fid -mask mask/test%03d.fid \\\n" +
  "          -out ist/test%03d.ft3 -xEXTX1 3% -xEXTXN 47% -nusZF \n";
const SMILE_SCRIPT =
  "#!/bin/csh\nsmile3D.com -in fid/test%03d.fid -sample nuslist -out smile/test%03d.ft3 \\\n" +
  "            -xEXTX1 3% -xEXTXN 47% -nusZF \n";

/**
 * The demo HNCA cut, 128 planes: the repo keeps its first FID plane and 8
 * mask planes, so every FID plane is a copy of the first and the mask is
 * made from nuslist (plane p, row r: 1 when increment (r/2, (p-1)/2) was
 * sampled, as nusExpand writes it).
 */
function buildCut(dir: string) {
  mkdirSync(path.join(dir, "fid"), { recursive: true });
  mkdirSync(path.join(dir, "mask"), { recursive: true });
  cpSync(path.join(repoCut, "nuslist"), path.join(dir, "nuslist"));
  const fid = readFileSync(path.join(repoCut, "fid/test001.fid"));
  const maskHeader = readFileSync(path.join(repoCut, "mask/test001.fid")).subarray(0, 2048);
  const sampled = new Set(
    readFileSync(path.join(repoCut, "nuslist"), "utf8")
      .split("\n")
      .filter((l) => l.trim())
      .map((l) => l.trim().split(/\s+/).join(",")),
  );
  for (let p = 1; p <= 128; p++) {
    const name = `test${String(p).padStart(3, "0")}.fid`;
    writeFileSync(path.join(dir, "fid", name), fid);
    const data = new Float32Array(64 * 4);
    for (let r = 0; r < 64; r++) {
      data.fill(sampled.has(`${r >> 1},${(p - 1) >> 1}`) ? 1 : 0, r * 4, r * 4 + 4);
    }
    writeFileSync(path.join(dir, "mask", name), Buffer.concat([maskHeader, Buffer.from(data.buffer)]));
  }
}

async function openWorkspace(page: Page, file: string): Promise<string[]> {
  const problems: string[] = [];
  page.on("console", (msg) => {
    // Looking for scripts that do not exist yet is a 404 the panel expects.
    const missingScript = msg.text().includes("404") && /\/com\?path=[^&]*(nmrproc|nmr_nus|my_nus)\.com/.test(msg.location().url);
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

async function nusReady(page: Page) {
  await expect(panel(page)).toHaveAttribute("data-busy", "", { timeout: 30_000 });
  // The menu is in Special, which starts closed.
  await panel(page).getByTestId("spex-proc-special").locator("summary").click();
  await expect(panel(page).getByLabel("NUS Reconstruction")).toBeVisible();
}

test.describe("processing panel, NUS mode", () => {
  test.beforeEach(() => rmSync(scratch, { recursive: true, force: true }));
  test.afterAll(() => rmSync(scratch, { recursive: true, force: true }));

  test("the HNCA cut opens in NUS mode; Update writes nmr_nus.com for IST and SMILE; Show Mask opens the mask", async ({ page }) => {
    buildCut(scratch);
    const problems = await openWorkspace(page, FID);
    await nusReady(page);
    const p = panel(page);

    // nmrDraw's NUS mode: its buttons, no LP section, IST with Extrapolate.
    for (const name of ["Edit FT", "Edit NUS", "Execute FT", "Execute NUS", "Show FID", "Show Mask", "Show FT", "Show NUS"]) {
      await expect(p.getByRole("button", { name, exact: true })).toBeVisible();
    }
    await expect(p.getByTestId("spex-proc-nus-show").getByRole("button", { name: "Show NUS XY" })).toBeVisible();
    await expect(p.getByLabel("NUS Reconstruction")).toHaveValue("ist");
    await expect(p.getByLabel("Extrapolate")).toBeChecked();
    await expect(p.getByLabel("Output", { exact: true })).toHaveValue("ist/test%03d.ft3");
    await expect(p.getByTestId("spex-proc-lp")).toHaveCount(0);
    await expect(p.getByLabel("NUS-Style Extrapolation")).toHaveCount(0);
    // Methods spex runs only when their program is installed say so.
    for (const label of ["hmsIST", "NESTA", "MAXENT"]) {
      const option = p.getByLabel("NUS Reconstruction").locator("option", { hasText: new RegExp(label, "i") });
      await expect(option).toHaveCount(1);
    }

    // Update writes both scripts.
    await p.getByRole("button", { name: /^Update/ }).click();
    await expect(p.getByTestId("spex-proc-message")).toContainText("NUS Script: nmr_nus.com");
    expect(readFileSync(path.join(scratch, "nmr_nus.com"), "utf8")).toBe(IST_SCRIPT);
    expect(readFileSync(path.join(scratch, "nmrproc.com"), "utf8")).toContain("-out ft/test%03d.ft3");

    // Edit NUS opens nmr_nus.com in the script editor; the phasing row keeps the FT script.
    await p.getByRole("button", { name: "Edit NUS", exact: true }).click();
    await expect(page.getByLabel("Script path")).toHaveValue(`${SCRATCH}/nmr_nus.com`);
    await page.getByTestId("spex-script-window").getByRole("button", { name: "Dock", exact: true }).click();
    await expect(page.getByLabel("Script path")).toHaveValue(`${SCRATCH}/nmr_nus.com`);
    const box = (await page.getByTestId("spex-plane-canvas").boundingBox())!;
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.keyboard.press("$");
    await expect(page.getByTestId("spex-phasing-row")).toBeVisible();
    await expect(page.getByRole("button", { name: /^Apply to/ })).toHaveText(`Apply to ${SCRATCH}/nmrproc.com`);
    await page.keyboard.press("$");
    // Edit FT shows the FT script again.
    await p.getByRole("button", { name: "Edit FT", exact: true }).click();
    await expect(page.getByLabel("Script path")).toHaveValue(`${SCRATCH}/nmrproc.com`);

    // SMILE: renamed output, the schedule instead of the mask.
    await p.getByLabel("NUS Reconstruction").selectOption("smile");
    await expect(p.getByLabel("Output", { exact: true })).toHaveValue("smile/test%03d.ft3");
    await p.getByRole("button", { name: /^Update/ }).click();
    await expect(p).toHaveAttribute("data-dirty", "false");
    expect(readFileSync(path.join(scratch, "nmr_nus.com"), "utf8")).toBe(SMILE_SCRIPT);

    // Save Parameters in NUS mode writes NUS mode's keys too.
    await page.getByRole("button", { name: "Settings…", exact: true }).click();
    const settings = page.getByRole("dialog", { name: "Processing settings" });
    await settings.getByRole("button", { name: "Save Parameters…" }).click();
    await expect(p.getByTestId("spex-proc-message")).toHaveText(`Saved parameters to ${SCRATCH}/procParm.txt`);
    const parm = readFileSync(path.join(scratch, "procParm.txt"), "utf8");
    expect(parm).toMatch(/^NUS_FLAG\s+1$/m);
    expect(parm).toMatch(/^NUS_RECON_VAL\s+2 SMILE$/m);
    expect(parm).toMatch(/^nusScriptName\s+nmr_nus\.com$/m);
    await settings.getByRole("button", { name: "Done" }).click();

    // Read Parameters sets NUS Reconstruction and Extrapolate from the file (P1-33).
    await p.getByLabel("NUS Reconstruction").selectOption("ist");
    await p.getByLabel("Extrapolate").uncheck();
    await expect(p.getByLabel("Output", { exact: true })).toHaveValue("ist_nonuszf/test%03d.ft3");
    await page.getByRole("button", { name: "Settings…", exact: true }).click();
    await settings.getByRole("button", { name: "Read Parameters…" }).click();
    await expect(p.getByTestId("spex-proc-message")).toHaveText(`Read parameters from ${SCRATCH}/procParm.txt`);
    await expect(p.getByLabel("NUS Reconstruction")).toHaveValue("smile");
    await expect(p.getByLabel("Extrapolate")).toBeChecked();
    await expect(p.getByLabel("Output", { exact: true })).toHaveValue("smile/test%03d.ft3");

    // Settings ▸ NUS Mask's "…" (P1-33): the server's file list on the web,
    // starting in the script's directory; the choice is relative to it and
    // applies on Done as a typed name does. One plane stands for its series,
    // which is what the script needs (File ▸ Open does the same).
    await settings.getByLabel("NUS Mask", { exact: true }).fill("other.fid");
    await settings.getByRole("button", { name: "Done" }).click();
    await page.getByRole("button", { name: "Settings…", exact: true }).click();
    await expect(settings.getByLabel("NUS Mask", { exact: true })).toHaveValue("other.fid");
    await settings.getByRole("button", { name: "Choose NUS Mask" }).click();
    const browser = page.getByRole("dialog", { name: "Choose NUS Mask" });
    await expect(browser.getByTestId("spex-file-browser-dir")).toHaveText(`/${SCRATCH}`);
    await expect(browser.getByRole("option", { name: "mask/" })).toBeVisible();
    await browser.getByRole("option", { name: "mask/" }).click();
    await expect(browser.getByTestId("spex-file-browser-dir")).toHaveText(`/${SCRATCH}/mask`);
    await browser.getByRole("option", { name: "test002.fid" }).click();
    await browser.getByRole("button", { name: "Choose" }).click();
    await expect(browser).toHaveCount(0);
    await expect(settings.getByLabel("NUS Mask", { exact: true })).toHaveValue("mask/test%03d.fid");
    // Up, and Cancel leaves the field alone.
    await settings.getByRole("button", { name: "Choose NUS Schedule" }).click();
    const schedule = page.getByRole("dialog", { name: "Choose NUS Schedule" });
    await schedule.getByRole("button", { name: "Up one directory" }).click();
    await expect(schedule.getByTestId("spex-file-browser-dir")).toHaveText("/");
    await schedule.getByRole("button", { name: "Cancel" }).click();
    await expect(settings.getByLabel("NUS Schedule", { exact: true })).toHaveValue("nuslist");
    await settings.getByRole("button", { name: "Done" }).click();
    await page.getByRole("button", { name: "Settings…", exact: true }).click();
    await expect(settings.getByLabel("NUS Mask", { exact: true })).toHaveValue("mask/test%03d.fid");
    // FID Name's "…" too.
    await settings.getByRole("button", { name: "Choose FID Name" }).click();
    const fids = page.getByRole("dialog", { name: "Choose FID Name" });
    await fids.getByRole("option", { name: "fid/" }).click();
    await fids.getByRole("option", { name: "test003.fid" }).dblclick();
    await expect(fids).toHaveCount(0);
    await expect(settings.getByLabel("FID Name", { exact: true })).toHaveValue("fid/test%03d.fid");
    await settings.getByRole("button", { name: "Done" }).click();

    // Show Mask opens the sampling mask.
    await p.getByRole("button", { name: "Show Mask" }).click();
    await expect(p.getByRole("button", { name: "Show Mask" })).toHaveAttribute("aria-pressed", "true", { timeout: 30_000 });
    await expect(page.getByTestId("spex-plane-canvas")).toHaveAttribute("data-state", "ready");
    // Still in NUS mode on the mask.
    await expect(p.getByLabel("NUS Reconstruction")).toHaveValue("smile");

    expect(problems).toEqual([]);
  });

  test("Read Parameters enters NUS mode for a FID with no mask beside it", async ({ page }) => {
    buildCut(scratch);
    rmSync(path.join(scratch, "mask"), { recursive: true });
    rmSync(path.join(scratch, "nuslist"));
    // nmrDraw's own file, saved in NUS mode: RIST, Extrapolate off. The NUS
    // script renamed, as Settings ▸ NUS Script would.
    writeFileSync(
      path.join(scratch, "procParm.txt"),
      readFileSync(path.join(probe, "procParm.txt"), "utf8").replace("nmr_nus.com", "my_nus.com"),
    );
    const problems = await openWorkspace(page, FID);
    const p = panel(page);
    await expect(p).toHaveAttribute("data-busy", "", { timeout: 30_000 });
    await expect(p).toHaveAttribute("data-mode", "ft");

    await page.getByRole("button", { name: "Settings…", exact: true }).click();
    const settings = page.getByRole("dialog", { name: "Processing settings" });
    await expect(settings.getByLabel("NUS Mask", { exact: true })).toHaveValue("");
    await settings.getByRole("button", { name: "Read Parameters…" }).click();
    await expect(p.getByTestId("spex-proc-message")).toHaveText(
      `Read parameters from ${SCRATCH}/procParm.txt. It was saved in NUS mode: check NUS Mask and NUS Schedule in Settings.`,
    );
    await expect(p).toHaveAttribute("data-mode", "nus");
    // The open window shows the names NUS mode has now, and Done keeps them.
    await expect(settings.getByLabel("NUS Mask", { exact: true })).toHaveValue("mask/test%03d.fid");
    await expect(settings.getByLabel("NUS Schedule", { exact: true })).toHaveValue("nuslist");
    await expect(settings.getByLabel("NUS Script", { exact: true })).toHaveValue("my_nus.com");
    await settings.getByRole("button", { name: "Done" }).click();
    await expect(settings).toHaveCount(0);

    await nusReady(page);
    await expect(p.getByLabel("NUS Reconstruction")).toHaveValue("rist");
    await expect(p.getByLabel("Extrapolate")).not.toBeChecked();
    await expect(p.getByLabel("Output", { exact: true })).toHaveValue("rist_nonuszf/test%03d.ft3");
    await p.getByRole("button", { name: /^Update/ }).click();
    await expect(p.getByTestId("spex-proc-message")).toContainText("NUS Script: my_nus.com");
    // nmrDraw's script but for its last line: spex makes the projections itself.
    const drawn = readFileSync(path.join(probe, "nmr_nus.com"), "utf8").replace(/^proj3D\.tcl .*\n/m, "");
    expect(readFileSync(path.join(scratch, "my_nus.com"), "utf8")).toBe(drawn);

    expect(problems).toEqual([]);
  });

  test("Execute NUS runs IST, then Show NUS and Show NUS XY open the results", async ({ page }) => {
    test.skip(!NMRPIPE, "needs a local 64-bit NMRPipe: set SPEX_NMRPIPE=1 (and SPEX_NMRBASE)");
    test.skip(!existsSync(path.join(istRef, "nuslist")), `needs the IST reference cut at ${istRef}`);
    test.setTimeout(300_000);
    mkdirSync(scratch, { recursive: true });
    cpSync(istRef, scratch, { recursive: true });

    const problems = await openWorkspace(page, FID);
    await nusReady(page);
    const p = panel(page);
    await p.getByRole("button", { name: /^Update/ }).click();
    await expect(p).toHaveAttribute("data-dirty", "false");
    // A few iterations, as Edit NUS would add them by hand.
    const nus = path.join(scratch, "nmr_nus.com");
    expect(readFileSync(nus, "utf8")).toBe(IST_SCRIPT);
    writeFileSync(nus, IST_SCRIPT.replace("-nusZF \n", "-nusZF \\\n          -istIter 5\n"));

    // Execute NUS asks first; Cancel runs nothing.
    await p.getByRole("button", { name: "Execute NUS" }).click();
    const confirm = page.getByRole("dialog", { name: "Execute NUS Script" });
    await expect(confirm).toBeVisible();
    await confirm.getByRole("button", { name: "Cancel" }).click();
    await expect(confirm).toHaveCount(0);
    await p.getByRole("button", { name: "Execute NUS" }).click();
    await confirm.getByRole("button", { name: "Continue" }).click();
    await expect(p.getByTestId("spex-proc-message")).toContainText("NUS script finished, projections written", { timeout: 240_000 });
    for (const n of ["projXY.dat", "projXZ.dat", "projYZ.dat"]) {
      expect(existsSync(path.join(scratch, "nusproj", n)), n).toBe(true);
    }
    expect(existsSync(path.join(scratch, "ist/test001.ft3"))).toBe(true);

    const shows = p.getByTestId("spex-proc-nus-show");
    await shows.getByRole("button", { name: "Show NUS", exact: true }).click();
    await expect(shows.getByRole("button", { name: "Show NUS", exact: true })).toHaveAttribute("aria-pressed", "true", { timeout: 30_000 });
    await expect(page.getByTestId("spex-plane-canvas")).toHaveAttribute("data-state", "ready");
    await shows.getByRole("button", { name: "Show NUS XY" }).click();
    await expect(shows.getByRole("button", { name: "Show NUS XY" })).toHaveAttribute("aria-pressed", "true", { timeout: 30_000 });
    await expect(page.getByTestId("spex-plane-canvas")).toHaveAttribute("data-state", "ready");

    expect(problems).toEqual([]);
  });
});
