// The bottom dock (P1-18): the Script tab's prompt for a missing script,
// the Job log tab, which a failed job opens (status in the tab and in
// the status bar), the log and a running script after another workspace was
// shown, and the 1D trial's named stage fields.
//
// Works on a scratch copy of 2d_hypercomplex.fid (and nmrproc.com for the
// job and trial tests) inside the server's data root, removed afterwards.
// Without SPEX_NMRPIPE=1 the job fails to start; the switch and the status
// are checked either way.
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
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

/** A script line that writes `out` (spex refuses a script without an output). */
const pipeTo = (out: string) => `nmrPipe -in 2d_hypercomplex.fid -fn MULT -c 2 -ov -out ${out}\n`;

async function procMenu(page: Page, item: RegExp): Promise<void> {
  await page.getByRole("menuitem", { name: "Proc" }).click();
  await page.getByRole("menuitem", { name: item }).click();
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

  test("a job leaves the dock collapsed and shows a sign on the tab; a failed one opens the Job log", async ({ page }) => {
    const script = readFileSync(path.join(golden, "nmrproc.com"), "utf8").replaceAll("-fn FT -auto", "-fn FT -auto -verb");
    writeFileSync(path.join(scratch, "nmrproc.com"), script);
    const problems = await openWorkspace(page, `${SCRATCH}/2d_hypercomplex.fid`);
    const dock = page.getByTestId("spex-dock");
    await expect(dock).toHaveAttribute("data-open", "false");

    // Proc ▸ Execute script runs the workspace's script with the dock collapsed.
    await page.getByRole("menuitem", { name: "Proc" }).click();
    await page.getByRole("menuitem", { name: /Execute script/ }).click();
    const badge = page.getByTestId("spex-job-badge");
    await expect(badge).toHaveAttribute("data-state", NMRPIPE ? "finished" : "failed", { timeout: 60_000 });
    await expect(page.getByTestId("spex-job-progress")).toBeHidden();
    if (NMRPIPE) {
      await expect(badge).toHaveText("✓");
      await expect(dock).toHaveAttribute("data-open", "false");
      // Ctrl+J shows the dock and hides it.
      await page.getByTestId("spex-viewer").focus();
      await page.keyboard.press("ControlOrMeta+j");
      await expect(page.getByTestId("spex-job-log")).toBeVisible();
      // One line for each stage; the raw output has them as printed.
      const log = page.getByTestId("spex-job-log");
      await expect(log).toContainText("FT (1H): 32/32\nFT (15N): 128/128\n");
      await page.getByRole("button", { name: "Raw output" }).click();
      await expect(log).toContainText(/FT +32 of 32 +1H/);
      await page.getByRole("button", { name: "Raw output" }).click();
      await expect(log).not.toContainText("32 of 32");
      await page.keyboard.press("ControlOrMeta+j");
      await expect(dock).toHaveAttribute("data-open", "false");
      writeFileSync(path.join(scratch, "nmrproc.com"), `#!/bin/csh\n${pipeTo("bad.fid").replace("2d_hypercomplex.fid", "missing.fid")}`);
      await procMenu(page, /Execute script/);
      await expect(badge).toHaveAttribute("data-state", "failed", { timeout: 60_000 });
    }
    await expect(badge).toHaveText("!");
    await expect(dock).toHaveAttribute("data-open", "true");
    await expect(page.getByRole("tab", { name: "Job log" })).toHaveAttribute("aria-selected", "true");
    await expect(page.getByTestId("spex-job-log")).toBeVisible();

    // The status shows in the Job log tab and in the status bar, there with the script's file name only.
    const bar = page.getByTestId("spex-job-status");
    const tab = page.getByTestId("spex-job-log-status");
    await expect(bar).toHaveAttribute("data-state", "failed", { timeout: 60_000 });
    await expect(tab).toHaveAttribute("data-state", (await bar.getAttribute("data-state"))!);
    expect(await bar.getAttribute("title")).toBe(await tab.textContent());
    expect(await tab.textContent()).toBe(`${SCRATCH}/${await bar.textContent()}`);
    expect(await tab.textContent()).toMatch(new RegExp(`^${SCRATCH}/nmrproc.com: `));
    // Missing NMRPipe reports through the job log, not the console.
    expect(problems.filter((p) => !/status of 503/.test(p))).toEqual([]);
  });

  test("the job log is there again after another workspace was shown", async ({ page }) => {
    writeFileSync(path.join(scratch, "nmrproc.com"), `#!/bin/csh\necho one\n${pipeTo("one.fid")}`);
    await openWorkspace(page, `${SCRATCH}/2d_hypercomplex.fid`);
    const log = page.getByTestId("spex-job-log");
    const bar = page.getByTestId("spex-job-status");
    await procMenu(page, /Execute script/);
    await expect(bar).toHaveAttribute("data-state", NMRPIPE ? "finished" : /finished|failed/, { timeout: 60_000 });
    const before = { text: await log.textContent(), html: await log.innerHTML(), status: await bar.textContent(), whole: await bar.getAttribute("title") };
    expect(before.text).not.toBe("");

    await page.locator('[data-workspace="overlay"]').click();
    await expect(log).toHaveCount(0);
    await page.locator('[data-workspace="nmrDraw"]').click();
    await expect(log).toHaveText(before.text!);
    expect(await log.innerHTML()).toBe(before.html);
    await expect(bar).toHaveText(before.status!);
    await expect(page.getByTestId("spex-job-log-status")).toHaveText(before.whole!);
    await expect(bar).toHaveAttribute("data-state", /finished|failed/);
  });

  test("a script goes on in another workspace and can be cancelled on return", async ({ page }) => {
    test.skip(!NMRPIPE, "needs NMRPipe (SPEX_NMRPIPE=1)");
    // It prints a line when told to, so the test decides what happens while the workspace is away.
    writeFileSync(
      path.join(scratch, "nmrproc.com"),
      `#!/bin/csh\necho begun\nwhile (! -e go)\n  sleep 0.1\nend\necho meanwhile\ntouch said\nsleep 60\n${pipeTo("late.fid")}`,
    );
    await openWorkspace(page, `${SCRATCH}/2d_hypercomplex.fid`);
    const log = page.getByTestId("spex-job-log");
    const bar = page.getByTestId("spex-job-status");
    const show = (workspace: string) => page.locator(`[data-workspace="${workspace}"]`).click();
    await procMenu(page, /Execute script/);
    await expect(log).toContainText("begun", { timeout: 30_000 });

    await show("overlay");
    await expect(log).toHaveCount(0);
    writeFileSync(path.join(scratch, "go"), "");
    await expect.poll(() => existsSync(path.join(scratch, "said")), { timeout: 10_000 }).toBe(true);
    await show("nmrDraw");
    await expect(log).toHaveText("[started]\nbegun\nmeanwhile\n");
    await expect(bar).toHaveAttribute("data-state", "running");
    // Nothing counts, so the bar only says that it runs.
    await expect(page.getByTestId("spex-job-badge")).toHaveAttribute("data-state", "running");
    await expect(page.getByTestId("spex-job-progress")).toHaveAttribute("data-unknown", "");
    await expect(bar).toHaveAttribute("title", `${SCRATCH}/nmrproc.com: running`);

    // It is not started a second time beside itself.
    await procMenu(page, /Execute script/);
    await expect(page.getByTestId("spex-message")).toContainText("still running");
    await expect(log).toHaveText("[started]\nbegun\nmeanwhile\n");

    await procMenu(page, /Cancel job/);
    await expect(bar).toHaveAttribute("data-state", "cancelled", { timeout: 10_000 });
    await expect(log).toContainText("[cancelled]");
    await page.getByRole("menuitem", { name: "Proc" }).click();
    await expect(page.getByRole("menuitem", { name: /Cancel job/ })).toHaveAttribute("aria-disabled", "true");
    expect(existsSync(path.join(scratch, "late.fid"))).toBe(false);
  });

  test("the processing panel says how a script ended while another workspace was shown", async ({ page }) => {
    test.skip(!NMRPIPE, "needs NMRPipe (SPEX_NMRPIPE=1)");
    writeFileSync(path.join(scratch, "nmrproc.com"), `#!/bin/csh\necho begun\nwhile (! -e go)\n  sleep 0.1\nend\n${pipeTo("away.fid")}`);
    await openWorkspace(page, `${SCRATCH}/2d_hypercomplex.fid`);
    const bar = page.getByTestId("spex-job-status");
    const show = (workspace: string) => page.locator(`[data-workspace="${workspace}"]`).click();
    const run = async () => {
      await page.getByRole("button", { name: "Execute Script", exact: true }).click();
      await expect(page.getByTestId("spex-job-log")).toContainText("begun", { timeout: 30_000 });
      await show("overlay");
    };
    const finished = page.locator('[data-testid="spex-proc-pill"][data-kind="upToDate"]');

    // It ends while the workspace is away.
    await run();
    writeFileSync(path.join(scratch, "go"), "");
    await expect.poll(() => existsSync(path.join(scratch, "away.fid")), { timeout: 30_000 }).toBe(true);
    await show("nmrDraw");
    await expect(finished).toBeVisible();
    await expect(bar).toHaveAttribute("data-state", "finished");

    // It ends after the return; the next run's start takes the old message away.
    rmSync(path.join(scratch, "go"));
    await run();
    await show("nmrDraw");
    await expect(bar).toHaveAttribute("data-state", "running");
    await expect(finished).toHaveCount(0);
    writeFileSync(path.join(scratch, "go"), "");
    await expect(finished).toBeVisible({ timeout: 30_000 });
  });

  test("a narrow window keeps the cursor readout and the Keys selector in the status bar", async ({ page }) => {
    await page.setViewportSize({ width: 900, height: 700 });
    await openWorkspace(page, `${SCRATCH}/2d_hypercomplex.fid`);
    const inside = (id: ReturnType<Page["getByTestId"]>) =>
      id.evaluate((el) => {
        const own = el.getBoundingClientRect();
        const bar = el.closest("footer")!.getBoundingClientRect();
        return own.width > 0 && own.left >= bar.left && own.right <= bar.right && bar.right <= window.innerWidth;
      });
    expect(await inside(page.getByLabel("Keymap mode"))).toBe(true);
    expect(await inside(page.getByTestId("spex-cursor-readout"))).toBe(true);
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
