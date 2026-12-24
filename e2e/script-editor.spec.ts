// The script editor as nmrDraw's Macro Edit (docs/specs/SCRIPT_EDITOR.md):
// its window over the plot and its place in the dock, NMRPipe's templates,
// the Macro Header, the help texts, Execute and Kill.
//
// Works on a scratch copy of 2d_hypercomplex.fid. The template menus are made
// up here, so that they are the same with and without NMRPipe; the last tests
// use the real ones (SPEX_NMRPIPE=1).
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";

import { expect, type Page, test } from "@playwright/test";

type W = { spexNmrDraw: { comText(): string | null } };

const NMRPIPE = process.env.SPEX_NMRPIPE === "1";
const golden = path.join(__dirname, "../fixtures/golden");
const SCRATCH = "e2e-script-editor";
const scratch = path.join(golden, SCRATCH);

const entry = (label: string, text: string, help: string[] = [], unavailable: string | null = null) => ({ label, text, help, unavailable });
const TEMPLATES = {
  menus: [
    {
      label: "Files",
      entries: [
        entry("Read it", "nmrPipe -in 2d_hypercomplex.fid \\\n", ["nmrPipe"]),
        entry("Write it", "| nmrPipe -out new.dat -ov\n", ["nmrPipe"]),
      ],
    },
    {
      label: "Functions",
      entries: [
        entry("Double", "| nmrPipe  -fn MULT -c 2 \\\n", ["nmrPipe.MULT"]),
        entry("Wish", "nmrWish x\n", [], "It runs nmrWish, which spex does not run"),
      ],
    },
  ],
  help: [
    { name: "nmrPipe", text: "general help\n" },
    { name: "nmrPipe.MULT", text: "help of MULT\n" },
  ],
};

async function open(page: Page, templates: object | null = TEMPLATES): Promise<void> {
  if (templates) {
    await page.route("**/api/v1/processing/templates", (route) => route.fulfill({ json: templates }));
  }
  await page.goto(`/?file=${SCRATCH}/2d_hypercomplex.fid`);
  await expect(page.getByTestId("spex-plane-canvas")).toHaveAttribute("data-state", "ready", { timeout: 30_000 });
  await page.waitForFunction(() => !!(window as unknown as Partial<W>).spexNmrDraw);
  // The form names the script the editor shows.
  await expect.poll(() => page.evaluate(() => !!document.querySelector('[data-testid="spex-proc-panel"]'))).toBe(true);
}

const text = (page: Page) => page.evaluate(() => (window as unknown as W).spexNmrDraw.comText());
const win = (page: Page) => page.getByTestId("spex-script-window");
const button = (page: Page, name: string) => win(page).getByRole("button", { name, exact: true });

/** Opens the editor on a script of its own, empty but for the `#!` line. */
async function emptyScript(page: Page, name = "mine.com"): Promise<void> {
  writeFileSync(path.join(scratch, name), "#!/bin/csh\n\n");
  await page.getByTestId("spex-viewer").press("m");
  await win(page).getByLabel("Script path").fill(`${SCRATCH}/${name}`);
  await button(page, "Load").click();
  await expect.poll(() => text(page)).toBe("#!/bin/csh\n\n");
}

test.describe("script editor", () => {
  test.describe.configure({ mode: "serial" });

  test.beforeEach(() => {
    rmSync(scratch, { recursive: true, force: true });
    mkdirSync(scratch, { recursive: true });
    cpSync(path.join(golden, "2d_hypercomplex.fid"), path.join(scratch, "2d_hypercomplex.fid"));
    cpSync(path.join(golden, "nmrproc.com"), path.join(scratch, "nmrproc.com"));
  });

  test.afterAll(() => rmSync(scratch, { recursive: true, force: true }));

  test("opens over the plot, moves to the dock and back, and keeps unsaved text", async ({ page }) => {
    await open(page);
    const viewer = page.getByTestId("spex-viewer");
    await viewer.press("m");
    await expect(win(page)).toBeVisible();
    await expect(page.getByTestId("spex-dock")).toHaveAttribute("data-open", "false");
    const [plot, frame] = [(await viewer.boundingBox())!, (await win(page).boundingBox())!];
    expect(frame.width).toBeGreaterThan(plot.width * 0.9);
    expect(frame.height).toBeGreaterThan(plot.height * 0.9);

    await expect.poll(() => text(page)).toContain("nmrPipe -in");
    const content = win(page).locator(".cm-content");
    await content.click();
    await page.keyboard.press("Control+Home");
    // Keys go to the text, not to the plot; Escape does not close the window.
    await page.keyboard.type("# mine ");
    await page.keyboard.press("Escape");
    await expect(win(page)).toBeVisible();
    await expect(page.getByTestId("spex-com-save")).toHaveText("Save *");

    await button(page, "Dock").click();
    await expect(win(page)).toHaveCount(0);
    await expect(page.getByRole("tab", { name: "Script" })).toHaveAttribute("aria-selected", "true");
    await expect.poll(() => text(page)).toMatch(/^# mine /);

    // The place is remembered.
    page.once("dialog", (d) => void d.accept());
    await page.reload();
    await expect(page.getByTestId("spex-plane-canvas")).toHaveAttribute("data-state", "ready", { timeout: 30_000 });
    await page.getByTestId("spex-dock").getByRole("button", { name: "Collapse dock" }).click();
    await viewer.press("m");
    const editor = page.getByTestId("spex-dock").getByTestId("spex-macro-editor");
    await expect(editor).toBeVisible();
    await editor.getByRole("button", { name: "Window", exact: true }).click();
    await expect(win(page)).toBeVisible();
    await expect(page.getByTestId("spex-dock")).toHaveAttribute("data-open", "false");

    // Done keeps the text and gives the keys back to the plot.
    await expect.poll(() => text(page)).toContain("nmrPipe -in");
    await win(page).locator(".cm-content").click();
    await page.keyboard.press("Control+Home");
    await page.keyboard.type("# again ");
    await button(page, "Close macro editor").click();
    await expect(win(page)).toHaveCount(0);
    await expect(viewer).toBeFocused();
    await viewer.press("m");
    await expect.poll(() => text(page)).toMatch(/^# again /);
    expect(readFileSync(path.join(scratch, "nmrproc.com"), "utf8")).not.toContain("# again");
  });

  test("templates build a script; search, refusals, help, Clear", async ({ page }) => {
    await open(page);
    await emptyScript(page);
    const pane = page.getByTestId("spex-script-templates");
    await button(page, "Help").click();
    const help = page.getByTestId("spex-script-help");

    await pane.getByRole("button", { name: "Files" }).click();
    await button(page, "Read it").click();
    await expect(help).toContainText("general help");
    await button(page, "Write it").click();
    // Into the middle of a line: the text is not cut, and the output stays last.
    await page.keyboard.press("Home");
    await pane.getByLabel("Search templates").fill("mult");
    await expect(button(page, "Read it")).toHaveCount(0);
    await button(page, "Double").click();
    await expect.poll(() => text(page)).toBe(
      "#!/bin/csh\n\nnmrPipe -in 2d_hypercomplex.fid \\\n| nmrPipe  -fn MULT -c 2 \\\n| nmrPipe -out new.dat -ov\n",
    );
    await expect(help).toContainText("help of MULT");
    await page.keyboard.press("ArrowUp");
    await expect(help).toContainText("general help");

    await pane.getByLabel("Search templates").fill("wish");
    await expect(button(page, "Wish")).toBeDisabled();
    await expect(button(page, "Wish")).toHaveAttribute("title", /does not run/);
    await pane.getByLabel("Search templates").fill("nothing like it");
    await expect(pane).toContainText("No template has");

    const built = await text(page);
    await button(page, "Clear").click();
    await expect.poll(() => text(page)).toBe("");
    await page.keyboard.press("Control+z");
    await expect.poll(() => text(page)).toBe(built);
    // Nothing is written before Save.
    expect(readFileSync(path.join(scratch, "mine.com"), "utf8")).toBe("#!/bin/csh\n\n");
  });

  test("the Macro Header has the form's phases and files, once", async ({ page }) => {
    await open(page);
    await emptyScript(page);
    await button(page, "Macro Header").click();
    await expect.poll(() => text(page)).toContain("set INNAME");
    const header = (await text(page))!;
    expect(header).toMatch(/^#!\/bin\/csh\n\nset XP0 = .+; set YP0 = .+; set ZP0 = .+; set AP0 = .+\nset XP1 = /);
    expect(header).toContain("set INNAME  = 2d_hypercomplex.fid\n");
    expect(header).not.toContain("set OUTNAME = 2d_hypercomplex.fid\n");
    await button(page, "Macro Header").click();
    await expect(button(page, "Macro Header")).toBeEnabled();
    expect((await text(page))!.match(/set INNAME/g)).toHaveLength(1);
  });

  test("without templates the editor says why and still works", async ({ page }) => {
    await page.route("**/api/v1/processing/templates", (route) =>
      route.fulfill({ status: 503, json: { error: "NMRPipe not configured: no folder" } }),
    );
    await open(page, null);
    await emptyScript(page);
    await expect(page.getByTestId("spex-script-templates-error")).toContainText("NMRPipe not configured");
    await win(page).locator(".cm-content").click();
    await page.keyboard.press("Control+End");
    await page.keyboard.type("# typed");
    await page.getByTestId("spex-com-save").click();
    await expect(page.getByTestId("spex-com-save")).toHaveText("Save");
    expect(readFileSync(path.join(scratch, "mine.com"), "utf8")).toContain("# typed");
  });

  test("a script made from NMRPipe's own templates runs", async ({ page }) => {
    test.skip(!NMRPIPE, "SPEX_NMRPIPE is not 1: NMRPipe jobs cannot run");
    await open(page, null);
    await emptyScript(page);
    await button(page, "Macro Header").click();
    await expect.poll(() => text(page)).toContain("set INNAME");
    const pane = page.getByTestId("spex-script-templates");
    await expect(pane.getByRole("button", { name: "4D Input/Output" })).toBeVisible();
    // Files by the header's names, the rest from the menus.
    await win(page).locator(".cm-content").click();
    await page.keyboard.press("Control+End");
    await page.keyboard.type("nmrPipe -in $INNAME \\");
    await pane.getByRole("button", { name: "Transforms" }).click();
    await button(page, "Fourier Transform").click();
    await page.keyboard.press("Enter");
    await page.keyboard.type("| nmrPipe -out $OUTNAME -ov");
    const output = /set OUTNAME = (\S+)/.exec((await text(page))!)![1]!;
    expect(existsSync(path.join(scratch, output))).toBe(false);
    await page.getByTestId("spex-com-run").click();
    await expect(page.getByTestId("spex-job-log-status")).toHaveAttribute("data-state", "finished", { timeout: 60_000 });
    expect(existsSync(path.join(scratch, output))).toBe(true);
    // Execute saved the text first.
    expect(readFileSync(path.join(scratch, "mine.com"), "utf8")).toBe(await text(page));
  });

  test("Kill stops the script", async ({ page }) => {
    test.skip(!NMRPIPE, "SPEX_NMRPIPE is not 1: NMRPipe jobs cannot run");
    writeFileSync(path.join(scratch, "nmrproc.com"), "#!/bin/csh\nsleep 60\nnmrPipe -in 2d_hypercomplex.fid -out late.dat -ov\n");
    await open(page);
    await page.getByTestId("spex-viewer").press("m");
    await expect.poll(() => text(page)).toContain("sleep 60");
    const kill = page.getByTestId("spex-com-kill");
    await expect(kill).toBeDisabled();
    await page.getByTestId("spex-com-run").click();
    await expect(kill).toBeEnabled();
    await expect(page.getByTestId("spex-com-run")).toBeDisabled();
    await kill.click();
    await expect(page.getByTestId("spex-job-log-status")).toHaveAttribute("data-state", "cancelled", { timeout: 20_000 });
    await expect(kill).toBeDisabled();
    expect(existsSync(path.join(scratch, "late.dat"))).toBe(false);
  });
});
