// The bottom dock (P1-18): the Script tab's prompt for a missing script,
// the switch to the Job log tab when a job starts (status in the tab and in
// the status bar), and the 1D trial's named stage fields.
//
// Works on a scratch copy of 2d_hypercomplex.fid (and nmrproc.com for the
// job and trial tests) inside the server's data root, removed afterwards.
// Without SPEX_NMRPIPE=1 the job fails to start; the switch and the status
// are checked either way.
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync } from "node:fs";
import path from "node:path";

import { expect, type Page, test } from "@playwright/test";

import type { SpexStore } from "../packages/spex-ui/src/state/store";

type W = { spexNmrDraw: { store: SpexStore; comText(): string | null } };

const NMRPIPE = process.env.SPEX_NMRPIPE === "1";
const golden = path.join(__dirname, "../fixtures/golden");
const SCRATCH = "e2e-p118";
const scratch = path.join(golden, SCRATCH);

async function openWorkspace(page: Page, file?: string): Promise<string[]> {
  const problems: string[] = [];
  page.on("console", (msg) => {
    // A missing script is a 404 the browser logs as a failed resource: that is the case under test.
    if (msg.type() === "error" && !/status of 404/.test(msg.text())) {
      problems.push(`console: ${msg.text()}`);
    }
  });
  page.on("pageerror", (err) => problems.push(`pageerror: ${err.message}`));
  await page.goto(file ? `/?file=${encodeURIComponent(file)}` : "/");
  const canvas = page.getByTestId("spex-plane-canvas");
  await expect(canvas).toHaveAttribute("data-state", /ready|error/, { timeout: 30_000 });
  await expect(canvas, (await page.getByRole("status").textContent()) ?? "").toHaveAttribute("data-state", "ready");
  await page.waitForFunction(() => !!(window as unknown as Partial<W>).spexNmrDraw);
  return problems;
}

const comText = (page: Page) => page.evaluate(() => (window as unknown as W).spexNmrDraw.comText());
const trialSteps = (page: Page) =>
  page.evaluate(() => (window as unknown as W).spexNmrDraw.store.getState().nmrdraw.trial.steps);

test.describe("dock", () => {
  test.describe.configure({ mode: "serial" });

  test.beforeEach(() => {
    rmSync(scratch, { recursive: true, force: true });
    mkdirSync(scratch, { recursive: true });
    cpSync(path.join(golden, "2d_hypercomplex.fid"), path.join(scratch, "2d_hypercomplex.fid"));
  });

  test.afterAll(() => rmSync(scratch, { recursive: true, force: true }));

  test("a missing script offers to create one, and Save writes it", async ({ page }) => {
    const problems = await openWorkspace(page, `${SCRATCH}/2d_hypercomplex.fid`);
    await page.getByRole("tab", { name: "Script" }).click();
    const editor = page.getByTestId("spex-macro-editor");
    const prompt = page.getByTestId("spex-com-missing");
    // The workspace points the Script tab at nmrproc.com next to the FID; there is none.
    await expect(page.getByLabel("Script path")).toHaveValue(`${SCRATCH}/nmrproc.com`);
    await expect(prompt).toContainText(`There is no script at ${SCRATCH}/nmrproc.com yet`);
    await expect(editor.getByRole("alert")).toHaveCount(0);
    await expect(page.getByTestId("spex-com-run")).toBeDisabled();
    await expect(page.getByTestId("spex-com-save")).toBeDisabled();

    // From the processing defaults: loaded unsaved, then saved.
    await prompt.getByRole("button", { name: "Create from processing defaults" }).click();
    await expect(prompt).toHaveCount(0);
    await expect.poll(() => comText(page)).toContain("nmrPipe -in 2d_hypercomplex.fid");
    await expect(page.getByTestId("spex-com-save")).toHaveText("Save *");
    expect(existsSync(path.join(scratch, "nmrproc.com"))).toBe(false);
    const text = (await comText(page))!;
    await page.getByTestId("spex-com-save").click();
    await expect(page.getByTestId("spex-com-save")).toHaveText("Save");
    expect(readFileSync(path.join(scratch, "nmrproc.com"), "utf8")).toBe(text);
    await expect(page.getByTestId("spex-com-run")).toBeEnabled();

    // Another missing path: an empty csh stub.
    await page.getByLabel("Script path").fill(`${SCRATCH}/empty.com`);
    await page.getByRole("button", { name: "Load", exact: true }).click();
    await expect(prompt).toContainText(`${SCRATCH}/empty.com`);
    await expect.poll(() => comText(page)).toBe("");
    await prompt.getByRole("button", { name: "Create empty" }).click();
    await expect.poll(() => comText(page)).toBe("#!/bin/csh\n\n");
    await page.getByTestId("spex-com-save").click();
    await expect(page.getByTestId("spex-com-save")).toHaveText("Save");
    expect(readFileSync(path.join(scratch, "empty.com"), "utf8")).toBe("#!/bin/csh\n\n");

    // An existing file loads without the prompt.
    await page.getByLabel("Script path").fill(`${SCRATCH}/nmrproc.com`);
    await page.getByRole("button", { name: "Load", exact: true }).click();
    await expect.poll(() => comText(page)).toBe(text);
    await expect(prompt).toHaveCount(0);
    expect(problems).toEqual([]);
  });

  test("a job that starts opens the collapsed dock on the Job log", async ({ page }) => {
    cpSync(path.join(golden, "nmrproc.com"), path.join(scratch, "nmrproc.com"));
    const problems = await openWorkspace(page, `${SCRATCH}/2d_hypercomplex.fid`);
    const dock = page.getByTestId("spex-dock");
    await expect(dock).toHaveAttribute("data-open", "false");

    // Proc ▸ Execute script runs the workspace's script with the dock collapsed.
    await page.getByRole("menuitem", { name: "Proc" }).click();
    await page.getByRole("menuitem", { name: /Execute script/ }).click();
    await expect(dock).toHaveAttribute("data-open", "true");
    await expect(page.getByRole("tab", { name: "Job log" })).toHaveAttribute("aria-selected", "true");
    await expect(page.getByTestId("spex-job-log")).toBeVisible();

    // The status shows in the Job log tab and in the status bar, with the same text.
    const bar = page.getByTestId("spex-job-status");
    const tab = page.getByTestId("spex-job-log-status");
    await expect(bar).toHaveAttribute("data-state", NMRPIPE ? "finished" : /finished|failed/, { timeout: 60_000 });
    await expect(tab).toHaveAttribute("data-state", (await bar.getAttribute("data-state"))!);
    expect(await tab.textContent()).toBe(await bar.textContent());
    expect(await tab.textContent()).toMatch(new RegExp(`^${SCRATCH}/nmrproc.com: `));
    if (NMRPIPE) {
      await expect(page.getByTestId("spex-job-log")).toContainText("[finished]");
    }
    // Missing NMRPipe reports through the job log, not the console.
    expect(problems.filter((p) => !/status of 503/.test(p))).toEqual([]);
  });

  test("1D trial stages show named fields and keep the script's arguments", async ({ page }) => {
    cpSync(path.join(golden, "nmrproc.com"), path.join(scratch, "nmrproc.com"));
    const problems = await openWorkspace(page, `${SCRATCH}/2d_hypercomplex.fid`);
    await page.getByRole("tab", { name: "1D trial" }).click();
    await page.getByRole("button", { name: "From script" }).click();
    await expect.poll(() => trialSteps(page)).toEqual([
      { fn: "SP", args: "-off 0.5 -end 0.98 -pow 2 -c 0.5" },
      { fn: "ZF", args: "-auto" },
      { fn: "FT", args: "-auto" },
      { fn: "PS", args: "-p0 0.0 -p1 0.0 -di" },
    ]);
    await expect(page.getByLabel("Step 1 SP off")).toHaveValue("0.5");
    await expect(page.getByLabel("Step 1 SP end")).toHaveValue("0.98");
    await expect(page.getByLabel("Step 1 SP pow")).toHaveValue("2");
    await expect(page.getByLabel("Step 1 SP c")).toHaveValue("0.5");
    await expect(page.getByLabel("Step 2 ZF auto")).toBeChecked();
    await expect(page.getByLabel("Step 3 FT auto")).toBeChecked();
    await expect(page.getByLabel("Step 3 FT neg")).not.toBeChecked();
    await expect(page.getByLabel("Step 4 PS p0")).toHaveValue("0.0");
    await expect(page.getByLabel("Step 4 PS di")).toBeChecked();

    // One field changes only its own words.
    await page.getByLabel("Step 1 SP end").fill("0.95");
    await page.getByLabel("Step 3 FT neg").check();
    await page.getByLabel("Step 4 PS p0").fill("-98.0");
    // Other arguments commit on Enter.
    await page.getByLabel("Step 2 other arguments").fill("-xyz 1");
    await page.getByLabel("Step 2 other arguments").press("Enter");
    await expect.poll(() => trialSteps(page)).toEqual([
      { fn: "SP", args: "-off 0.5 -end 0.95 -pow 2 -c 0.5" },
      { fn: "ZF", args: "-auto -xyz 1" },
      { fn: "FT", args: "-auto -neg" },
      { fn: "PS", args: "-p0 -98.0 -p1 0.0 -di" },
    ]);

    // A new function starts from its defaults; SOL has no fields, only arguments.
    await page.getByLabel("Step 2 function").selectOption("EM");
    await expect(page.getByLabel("Step 2 EM lb")).toHaveValue("5");
    await page.getByLabel("Step 2 function").selectOption("SOL");
    await expect(page.getByLabel("Step 2 other arguments")).toHaveValue("");
    expect(problems).toEqual([]);
  });
});
