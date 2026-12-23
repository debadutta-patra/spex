// Windows runs no NMRPipe jobs (docs/specs/CROSS_PLATFORM.md W-2). The page
// gets the answers spex-server gives there, on any system: the commands that
// start jobs are greyed out with the reason, and a button that still starts
// one shows the reason instead of a broken job.
import { cpSync, mkdirSync, rmSync } from "node:fs";
import path from "node:path";

import { expect, test } from "@playwright/test";

const WHY = "processing needs NMRPipe, which does not run on Windows";
const golden = path.join(__dirname, "../fixtures/golden");
const SCRATCH = "e2e-viewer-only";
const scratch = path.join(golden, SCRATCH);

test.beforeEach(async ({ page }) => {
  rmSync(scratch, { recursive: true, force: true });
  mkdirSync(scratch, { recursive: true });
  cpSync(path.join(golden, "2d_hypercomplex.fid"), path.join(scratch, "test.fid"));
  cpSync(path.join(golden, "nmrproc.com"), path.join(scratch, "nmrproc.com"));
  await page.route("**/api/v1/health", async (route) => {
    const response = await route.fetch();
    await route.fulfill({ response, json: { ...(await response.json()), jobsUnsupported: WHY } });
  });
  await page.route("**/api/v1/jobs", (route) =>
    route.request().method() === "POST" ? route.fulfill({ status: 503, json: { error: WHY } }) : route.continue(),
  );
  await page.goto(`/?file=${SCRATCH}/test.fid`);
  await expect(page.getByTestId("spex-plane-canvas")).toHaveAttribute("data-state", "ready", { timeout: 30_000 });
});

test.afterAll(() => rmSync(scratch, { recursive: true, force: true }));

test("the commands that run jobs are greyed out and say why", async ({ page }) => {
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

test("a script can be read and edited; running it says why it cannot", async ({ page }) => {
  await page.getByRole("button", { name: "Execute Script" }).click();
  await expect(page.getByText(WHY).first()).toBeVisible();
});
