// What a server does not do is greyed out with the reason, in menus and
// panels: jobs on Windows (docs/specs/CROSS_PLATFORM.md W-2), and what
// SPEX_ACCESS leaves out (docs/EMBEDDING.md). The page gets the `/health` such
// a server gives. What the server itself refuses is tested in
// crates/spex-server/tests/access.rs and e2e/host.
import { cpSync, mkdirSync, rmSync } from "node:fs";
import path from "node:path";

import { expect, type Page, test } from "@playwright/test";

const WHY = "processing needs NMRPipe, which does not run on Windows";
const golden = path.join(__dirname, "../fixtures/golden");
const SCRATCH = "e2e-viewer-only";
const scratch = path.join(golden, SCRATCH);

test.beforeEach(() => {
  rmSync(scratch, { recursive: true, force: true });
  mkdirSync(scratch, { recursive: true });
  cpSync(path.join(golden, "2d_hypercomplex.fid"), path.join(scratch, "test.fid"));
  cpSync(path.join(golden, "nmrproc.com"), path.join(scratch, "nmrproc.com"));
});

/** Opens `test.fid` on a server whose `/health` also says `health`. */
async function open(page: Page, health: Record<string, unknown>) {
  await page.route("**/api/v1/health", async (route) => {
    const response = await route.fetch();
    await route.fulfill({ response, json: { ...(await response.json()), ...health } });
  });
  await page.goto(`/?file=${SCRATCH}/test.fid`);
  await expect(page.getByTestId("spex-plane-canvas")).toHaveAttribute("data-state", "ready", { timeout: 30_000 });
}

test.afterAll(() => rmSync(scratch, { recursive: true, force: true }));

test("the commands that run jobs are greyed out and say why", async ({ page }) => {
  await open(page, { jobsUnsupported: WHY });
  await page.getByRole("menubar", { name: "Menu bar" }).getByRole("menuitem", { name: "Proc", exact: true }).click();
  const menu = page.getByRole("menu", { name: "Proc" });
  const item = menu.getByRole("menuitem", { name: /NMRPipe Command/ });
  await expect(item).toBeDisabled();
  await expect(item).toHaveAttribute("title", WHY);
  await page.keyboard.press("Escape");

  // The same command on its key.
  const box = (await page.getByTestId("spex-plane-canvas").boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.keyboard.press("N");
  await expect(page.getByTestId("spex-message")).toHaveText(WHY);
});

test("a script can be read and edited; the button to run it says why it cannot", async ({ page }) => {
  await open(page, { jobsUnsupported: WHY });
  await expect(page.getByRole("button", { name: "Edit Script" })).toBeEnabled();
  await expect(page.getByRole("button", { name: /^Update Script/ })).toBeEnabled();
  const run = page.getByRole("button", { name: "Execute Script" });
  await expect(run).toBeDisabled();
  await expect(run).toHaveAttribute("title", WHY);
});

test("without job rights a script is written but not run", async ({ page }) => {
  await open(page, { access: "edit" });
  await expect(page.getByRole("button", { name: /^Update Script/ })).toBeEnabled();
  await expect(page.getByRole("button", { name: "Execute Script" })).toHaveAttribute("title", "This server runs no processing jobs");
});

test("on a server for viewing nothing that writes can be pressed, in any workspace", async ({ page }) => {
  await open(page, { access: "view" });
  const why = "This server is for viewing: nothing can be saved here";
  await expect(page.getByRole("button", { name: /^Update Script/ })).toHaveAttribute("title", why);

  // The key of a greyed-out command says why.
  const box = (await page.getByTestId("spex-plane-canvas").boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.keyboard.press("w");
  await expect(page.getByTestId("spex-message")).toHaveText(why);

  const nav = page.getByTestId("spex-workspace-nav");
  await nav.locator("[data-workspace=plotTab]").click();
  await expect(page.getByRole("button", { name: /^Save/ })).toHaveAttribute("title", why);
  await nav.locator("[data-workspace=coupling]").click();
  await expect(page.getByTestId("coupling-export-btn")).toHaveAttribute("title", why);
});

test("a server of another version is named, and the notice can be hidden", async ({ page }) => {
  await open(page, { version: "9.9.9" });
  const notice = page.getByTestId("spex-version-notice");
  await expect(notice).toContainText("The server is spex 9.9.9");
  await notice.getByRole("button", { name: "Hide" }).click();
  await expect(notice).toHaveCount(0);
});
