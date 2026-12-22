// Unsaved peaks, scripts, processing forms and table edits survive showing
// another workspace, and the page asks before it is closed with them.
import { cpSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";

import { expect, type Page, test } from "@playwright/test";

type W = Window & {
  spexNmrDraw?: {
    peaks(): { count: number; dirty: boolean; labels: string[] };
    comText(): string | null;
  };
};

const SCRATCH = "e2e-unsaved";
const scratch = path.join(process.cwd(), "fixtures/golden", SCRATCH);

async function open(page: Page, file: string): Promise<void> {
  await page.goto(`/?file=${encodeURIComponent(`${SCRATCH}/${file}`)}`);
  await spectrumReady(page);
}

async function spectrumReady(page: Page): Promise<void> {
  await expect(page.getByTestId("spex-plane-canvas")).toHaveAttribute("data-state", "ready", { timeout: 30_000 });
  await page.waitForFunction(() => !!(window as unknown as W).spexNmrDraw);
}

const show = (page: Page, workspace: string) => page.locator(`[data-workspace="${workspace}"]`).click();
const peaks = (page: Page) => page.evaluate(() => (window as unknown as W).spexNmrDraw!.peaks());
const comText = (page: Page) => page.evaluate(() => (window as unknown as W).spexNmrDraw!.comText());
/** Whether closing the page would ask first. */
const asks = (page: Page) =>
  page.evaluate(() => !window.dispatchEvent(new Event("beforeunload", { cancelable: true })));

test.describe("unsaved work", () => {
  test.beforeEach(() => {
    rmSync(scratch, { recursive: true, force: true });
    mkdirSync(scratch, { recursive: true });
    for (const f of ["2d_real.ft2", "2d_hypercomplex.fid", "relaxation.tab"]) {
      cpSync(path.join(process.cwd(), "fixtures/golden", f), path.join(scratch, f));
    }
    writeFileSync(path.join(scratch, "nmrproc.com"), "#!/bin/csh\n# one\n");
  });
  test.afterAll(() => rmSync(scratch, { recursive: true, force: true }));

  test("picked peaks come back with their undo history", async ({ page }) => {
    await open(page, "2d_real.ft2");
    expect(await asks(page)).toBe(false);
    await page.getByRole("menubar", { name: "Menu bar" }).getByRole("menuitem", { name: "Peak", exact: true }).click();
    await page.getByRole("menu", { name: "Peak" }).getByRole("menuitem", { name: /Peak detection/ }).click();
    const panel = page.getByTestId("spex-peaks-panel");
    await panel.getByRole("button", { name: "Pick", exact: true }).click();
    await expect.poll(async () => (await peaks(page)).count).toBe(3);
    await panel.locator('[data-peak-row="0"]').click();
    await panel.getByLabel("Peak label").fill("G12");
    await panel.getByRole("button", { name: "Set", exact: true }).click();

    await show(page, "overlay");
    await expect(page.getByTestId("spex-overlay-view")).toBeVisible();
    expect(await asks(page)).toBe(true);
    await show(page, "spectrum");
    await spectrumReady(page);
    await expect.poll(() => peaks(page)).toMatchObject({ count: 3, dirty: true });
    expect((await peaks(page)).labels[0]).toBe("G12");
    // The panel is open again: the unsaved table is in sight.
    await expect(panel).toBeVisible();
    await panel.getByRole("button", { name: "Undo", exact: true }).click();
    await expect.poll(async () => (await peaks(page)).labels[0]).toBe("");

    await panel.getByRole("button", { name: "Save", exact: true }).click();
    await expect.poll(async () => (await peaks(page)).dirty).toBe(false);
    expect(await asks(page)).toBe(false);
  });

  test("script edits come back, also over a file that changed meanwhile", async ({ page }) => {
    await open(page, "2d_real.ft2");
    const editor = page.getByTestId("spex-macro-editor");
    const type = async (text: string) => {
      await editor.locator(".cm-content").click();
      await page.keyboard.press("Control+End");
      await page.keyboard.type(text);
    };
    await page.getByRole("tab", { name: "Script" }).click();
    await expect.poll(() => comText(page)).toBe("#!/bin/csh\n# one\n");
    await type("# two");
    await show(page, "plotTab");
    await expect(page.getByTestId("spex-plottab-view")).toBeVisible();
    await show(page, "spectrum");
    await spectrumReady(page);
    await expect.poll(() => comText(page)).toBe("#!/bin/csh\n# one\n# two");
    await expect(page.getByTestId("spex-com-save")).toHaveText("Save *");
    await expect(page.getByTestId("spex-com-notes")).toHaveCount(0);

    // Closing the tab keeps them too, and the script does not run without them.
    await editor.getByRole("button", { name: "Close macro editor" }).click();
    await expect(editor).toHaveCount(0);
    await page.getByRole("menubar", { name: "Menu bar" }).getByRole("menuitem", { name: "Proc", exact: true }).click();
    await page.getByRole("menuitem", { name: /Execute script/i }).click();
    await expect.poll(() => comText(page)).toBe("#!/bin/csh\n# one\n# two");

    await show(page, "overlay");
    writeFileSync(path.join(scratch, "nmrproc.com"), "#!/bin/csh\n# other\n");
    await show(page, "spectrum");
    await spectrumReady(page);
    await expect.poll(() => comText(page)).toBe("#!/bin/csh\n# one\n# two");
    await expect(page.getByTestId("spex-com-notes")).toContainText("changed on disk");
    // Load shows the file and gives the edits up.
    await editor.getByRole("button", { name: "Load", exact: true }).click();
    await expect.poll(() => comText(page)).toBe("#!/bin/csh\n# other\n");
    await expect(page.getByTestId("spex-com-save")).toHaveText("Save");
    expect(await asks(page)).toBe(false);
  });

  test("the processing form keeps values not written to its script", async ({ page }) => {
    await open(page, "2d_hypercomplex.fid");
    const form = page.getByTestId("spex-proc-panel");
    await expect(form.getByLabel("X pow")).toHaveValue(/\d/);
    await form.getByLabel("X pow").fill("1");
    await form.getByLabel("X pow").press("Tab");
    await show(page, "overlay");
    await show(page, "spectrum");
    await spectrumReady(page);
    await expect(form.getByLabel("X pow")).toHaveValue("1");
    await expect(form).toHaveAttribute("data-dirty", "true");
  });

  test("table edits come back until they are saved", async ({ page }) => {
    await page.goto(`/?workspace=plotTab&tab=${SCRATCH}/relaxation.tab`);
    const ws = page.getByTestId("spex-plottab-workspace");
    const cell = page.getByTestId("spex-gdb-grid").locator('tr[data-source-row="0"] td[data-col="NOTE"]');
    await cell.dblclick();
    const input = page.getByTestId("spex-gdb-grid").getByLabel("Edit NOTE row 1");
    await input.fill("mine");
    await input.press("Enter");
    await expect(cell).toHaveText("mine");

    await show(page, "coupling");
    await expect(page.getByTestId("spex-coupling-view")).toBeVisible();
    await show(page, "plotTab");
    await expect(cell).toHaveText("mine");
    await expect(ws.getByLabel("Table path")).toHaveValue(`${SCRATCH}/relaxation.tab`);
    await expect(ws.getByLabel("X column")).toHaveValue("DELAY_MS");
    expect(await asks(page)).toBe(true);
    await ws.getByRole("button", { name: /^Save/ }).click();
    await expect(ws.getByRole("status")).toContainText("Saved");
    expect(await asks(page)).toBe(false);
    expect(readFileSync(path.join(scratch, "relaxation.tab"), "utf8")).toContain("mine");
  });

  test("loading over an unsaved table asks first", async ({ page }) => {
    await page.goto(`/?workspace=plotTab&tab=${SCRATCH}/relaxation.tab`);
    const ws = page.getByTestId("spex-plottab-workspace");
    const grid = page.getByTestId("spex-gdb-grid");
    const cell = grid.locator('tr[data-source-row="0"] td[data-col="NOTE"]');
    const load = ws.getByRole("button", { name: "Load", exact: true });
    const question = page.getByTestId("spex-confirm");
    const before = await cell.innerText();
    // Nothing to lose: no question.
    await load.click();
    await expect(ws.getByRole("status")).toContainText("Loaded");
    await expect(question).toHaveCount(0);

    await cell.dblclick();
    await grid.getByLabel("Edit NOTE row 1").fill("mine");
    await grid.getByLabel("Edit NOTE row 1").press("Enter");
    await load.click();
    await expect(question).toContainText(`table ${SCRATCH}/relaxation.tab`);
    // The safe answer has the focus, and Escape gives it too.
    await expect(question.getByRole("button", { name: "Keep editing" })).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(question).toHaveCount(0);
    await load.click();
    await page.keyboard.press("Escape");
    await expect(question).toHaveCount(0);
    await expect(cell).toHaveText("mine");
    await load.click();
    await question.getByRole("button", { name: "Load and lose edits" }).click();
    await expect(cell).toHaveText(before);
    expect(await asks(page)).toBe(false);
  });

  test("loading over unsaved peaks asks first; picking again can be undone", async ({ page }) => {
    cpSync(path.join(process.cwd(), "fixtures/golden/peaks.tab"), path.join(scratch, "other.tab"));
    await open(page, "2d_real.ft2");
    await page.getByRole("menubar", { name: "Menu bar" }).getByRole("menuitem", { name: "Peak", exact: true }).click();
    await page.getByRole("menu", { name: "Peak" }).getByRole("menuitem", { name: /Peak detection/ }).click();
    const panel = page.getByTestId("spex-peaks-panel");
    await panel.getByRole("button", { name: "Pick", exact: true }).click();
    await expect.poll(async () => (await peaks(page)).count).toBe(3);
    await panel.locator('[data-peak-row="0"]').click();
    await panel.getByLabel("Peak label").fill("G12");
    await panel.getByRole("button", { name: "Set", exact: true }).click();

    await panel.getByLabel("Peak table path").fill(`${SCRATCH}/other.tab`);
    await panel.getByRole("button", { name: "Load", exact: true }).click();
    const question = page.getByTestId("spex-confirm");
    await expect(question).toContainText("peak table");
    await question.getByRole("button", { name: "Keep editing" }).click();
    expect((await peaks(page)).labels[0]).toBe("G12");

    await panel.getByRole("button", { name: "Pick", exact: true }).click();
    await expect.poll(async () => (await peaks(page)).labels[0]).not.toBe("G12");
    await panel.getByRole("button", { name: "Undo", exact: true }).click();
    await expect.poll(async () => (await peaks(page)).labels[0]).toBe("G12");

    await panel.getByRole("button", { name: "Load", exact: true }).click();
    await question.getByRole("button", { name: "Load and lose edits" }).click();
    await expect.poll(() => peaks(page)).toMatchObject({ dirty: false });
  });

  test("a workspace that fails to render leaves the others and unsaved work alone", async ({ page }) => {
    await open(page, "2d_real.ft2");
    const editor = page.getByTestId("spex-macro-editor");
    await page.getByRole("tab", { name: "Script" }).click();
    await expect.poll(() => comText(page)).toBe("#!/bin/csh\n# one\n");
    await editor.locator(".cm-content").click();
    await page.keyboard.press("Control+End");
    await page.keyboard.type("# two");

    // An answer no table view can show.
    await page.route("**/api/v1/files/tab*", (route) => route.fulfill({ json: { vars: ["X"], formats: null, remarks: [], data: [], rows: null } }));
    await show(page, "plotTab");
    const screen = page.getByTestId("spex-error-screen");
    await expect(screen).toContainText("This workspace stopped working");
    await show(page, "spectrum");
    await spectrumReady(page);
    await expect.poll(() => comText(page)).toBe("#!/bin/csh\n# one\n# two");

    await show(page, "plotTab");
    await expect(screen).toBeVisible();
    await page.unroute("**/api/v1/files/tab*");
    await screen.getByRole("button", { name: "Try again" }).click();
    await expect(page.getByTestId("spex-gdb-grid").locator('tr[data-source-row="0"]')).toBeVisible();
  });
});
