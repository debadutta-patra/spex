// Strips as nmrDrawStrips.tcl draws them: the HN and the 15N strip of each
// peak side by side with their ppm below, for the peaks of the projection
// (`hn.proj.tab`), and opened by the processing panel's Strips button.
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";

import { expect, type Page, test } from "@playwright/test";

const golden = path.join(__dirname, "../fixtures/golden");
const script = path.join(__dirname, "../crates/spex-runner/tests/data/proc_script/hnco_default.com");

/** An experiment: `nmrproc.com` and its cube, in `ft/` as basicFT3.com has it or beside the script. */
function experiment(name: string, folder: "ft/" | ""): string {
  const dir = path.join(golden, name);
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(path.join(dir, folder), { recursive: true });
  for (const f of readdirSync(path.join(golden, "cube3d"))) {
    cpSync(path.join(golden, "cube3d", f), path.join(dir, folder, f));
  }
  writeFileSync(path.join(dir, "nmrproc.com"), readFileSync(script, "utf8").replace("-out ft/test%03d.ft3", `-out ${folder}test%03d.ft3`));
  return dir;
}

/** What the page writes on the strips, last drawn. */
async function recordText(page: Page): Promise<() => Promise<string[]>> {
  await page.addInitScript(() => {
    const w = window as unknown as { stripTexts: string[] };
    w.stripTexts = [];
    const proto = CanvasRenderingContext2D.prototype;
    const { clearRect, fillText } = proto;
    const ours = (ctx: CanvasRenderingContext2D) => ctx.canvas instanceof HTMLCanvasElement && ctx.canvas.dataset.testid === "spex-strip-hud";
    proto.clearRect = function (...args) {
      if (ours(this)) {
        w.stripTexts = [];
      }
      return clearRect.apply(this, args);
    };
    proto.fillText = function (this: CanvasRenderingContext2D, ...args: Parameters<typeof fillText>) {
      if (ours(this)) {
        w.stripTexts.push(args[0]);
      }
      return fillText.apply(this, args);
    };
  });
  return () => page.evaluate(() => (window as unknown as { stripTexts: string[] }).stripTexts);
}

const canvas = (page: Page) => page.getByTestId("spex-strip-canvas");
const load = (page: Page) => page.getByRole("button", { name: "Load Strips", exact: true }).click();

test("without a table the projection's peaks are picked, written, and found the next time", async ({ page }) => {
  const name = `_e2e_strip_auto_${Date.now()}`;
  const dir = experiment(name, "ft/");
  const file = path.join(dir, "hn.proj.tab");
  try {
    const texts = await recordText(page);
    await page.goto("/?workspace=strips");
    await page.getByLabel("Strip spectrum path").fill(`${name}/ft/test%03d.ft3`);
    await expect(page.getByLabel("Strip root table")).toHaveValue("");
    await load(page);

    const note = page.getByTestId("spex-strip-note");
    await expect(note).toHaveText(new RegExp(`^\\d+ peaks picked in the projection, written to ${name}/hn\\.proj\\.tab$`));
    await expect(page.getByLabel("Strip root table")).toHaveValue(`${name}/hn.proj.tab`);
    expect(existsSync(file)).toBe(true);
    const peaks = Number((await note.textContent())!.split(" ")[0]);
    await expect(canvas(page)).toHaveAttribute("data-strips", String(2 * peaks));

    // Under the strips of the first peak: its HN and 15N as in the table.
    const lines = readFileSync(file, "utf8").split("\n");
    const vars = lines.find((l) => l.startsWith("VARS"))!.trim().split(/\s+/).slice(1);
    const first = lines.find((l) => /^\s*1\s/.test(l))!.trim().split(/\s+/);
    const label = (axis: string) => lines.find((l) => l.startsWith(`DATA ${axis}_AXIS`))!.split(/\s+/)[2]!;
    const [x, y] = [Number(first[vars.indexOf("X_PPM")]), Number(first[vars.indexOf("Y_PPM")])];
    await expect.poll(texts).toEqual(expect.arrayContaining(["#1", x.toFixed(3), label("X"), y.toFixed(1), label("Y")]));

    // The user's names stay: the table is found, not made again.
    writeFileSync(file, readFileSync(file, "utf8").replace(/None\s*$/m, "G12"));
    await page.reload();
    await page.getByLabel("Strip spectrum path").fill(`${name}/ft/test%03d.ft3`);
    await load(page);
    await expect(note).toContainText("found with the spectrum");
    await expect.poll(texts).toContain("G12");

    // Pick Peaks asks before it replaces them.
    await page.getByRole("button", { name: "Pick Peaks" }).click();
    await page.getByRole("button", { name: "Keep it" }).click();
    expect(readFileSync(file, "utf8")).toContain("G12");
    await page.getByRole("button", { name: "Pick Peaks" }).click();
    await page.getByRole("button", { name: "Replace it" }).click();
    await expect(note).toContainText("picked in the projection");
    expect(readFileSync(file, "utf8")).not.toContain("G12");
    await expect.poll(texts).not.toContain("G12");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("the Strips button opens the script's 3D while a projection is shown, and a click goes to the plane", async ({ page }) => {
  const name = `_e2e_strip_button_${Date.now()}`;
  const dir = experiment(name, "");
  const cube = `${name}/test%03d.ft3`;
  try {
    // As after Execute Script: the projections beside the script.
    const written = await page.request.post("/api/v1/processing/projections", { data: { input: cube, outDir: `${name}/ftproj` } });
    expect(written.ok()).toBe(true);
    await page.goto(`/?file=${encodeURIComponent(cube)}`);
    const plane = page.getByTestId("spex-plane-canvas");
    await expect(plane).toHaveAttribute("data-state", "ready");
    const panel = page.getByTestId("spex-proc-panel");
    await panel.getByRole("button", { name: "Read script" }).click();
    const showXz = panel.getByRole("button", { name: "Show XZ" });
    await showXz.click();
    await expect(showXz).toHaveAttribute("aria-pressed", "true");

    await panel.getByRole("button", { name: "Strips", exact: true }).click();
    const spectrum = page.getByLabel("Strip spectrum path");
    await expect(spectrum).toHaveValue(cube);
    await expect(canvas(page)).toHaveAttribute("data-state", "ready");
    expect(existsSync(path.join(dir, "hn.proj.tab"))).toBe(true);

    // This cube's Z is its 15N, so its strips run along Y. A click goes to the peak's plane.
    const axes = page.getByLabel("Strip axes", { exact: true });
    await expect(axes).toHaveValue("XY+ZY");
    const lines = readFileSync(path.join(dir, "hn.proj.tab"), "utf8").split("\n");
    const vars = lines.find((l) => l.startsWith("VARS"))!.trim().split(/\s+/).slice(1);
    const nitrogen = Number(lines.find((l) => /^\s*1\s/.test(l))!.trim().split(/\s+/)[vars.indexOf("Y_AXIS")]);
    const hud = page.getByTestId("spex-strip-hud");
    await hud.click({ position: { x: 90, y: 200 } });
    await expect(plane).toHaveAttribute("data-plane", `${Math.round(nitrogen) - 1},0`);

    // The Strips tab, with a projection shown again: still the 3D.
    await panel.getByRole("button", { name: "Read script" }).click();
    await showXz.click();
    await expect(showXz).toHaveAttribute("aria-pressed", "true");
    await page.locator('[data-workspace="strips"]').click();
    await expect(spectrum).toHaveValue(cube);
    await expect(canvas(page)).toHaveAttribute("data-state", "ready");

    // Where Z runs up the strips and the table does not have it, the place clicked is the plane: the top is the last one.
    await axes.selectOption("XZ+YZ");
    await hud.click({ position: { x: 90, y: 36 } });
    await expect(plane).toHaveAttribute("data-plane", "7,0");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

/** How many pixels of the strips from `x0` to `x1` (CSS pixels) are green or pink: the first compared spectrum's colours. */
async function comparedPixels(page: Page, x0: number, x1: number): Promise<number> {
  const png = (await canvas(page).screenshot()).toString("base64");
  return page.evaluate(
    async ({ data, x0, x1 }) => {
      const image = await createImageBitmap(await (await fetch(`data:image/png;base64,${data}`)).blob());
      const ctx = new OffscreenCanvas(image.width, image.height).getContext("2d")!;
      ctx.drawImage(image, 0, 0);
      const { data: rgba } = ctx.getImageData(x0, 0, x1 - x0, image.height);
      let n = 0;
      for (let i = 0; i < rgba.length; i += 4) {
        const [r, g, b] = [rgba[i]!, rgba[i + 1]!, rgba[i + 2]!];
        n += g > b + 25 && g > r + 40 ? 1 : 0;
      }
      return n;
    },
    { data: png, x0, x1 },
  );
}

/** Where the first two peaks' strips lie, both views of each: 48 pixels a strip, and the gaps of STRIP_GAPS. */
const FT_1 = [73, 172] as const;
const SMILE_1 = [183, 282] as const;
const SMILE_2 = [422, 521] as const;

/** An experiment with a second version in `smile/`, whose planes have another scale: a hundredth, below every level of the first. */
function twoVersions(name: string): string {
  const dir = experiment(name, "ft/");
  mkdirSync(path.join(dir, "smile"));
  for (const f of readdirSync(path.join(dir, "ft"))) {
    const bytes = readFileSync(path.join(dir, "ft", f));
    for (let at = 2048; at < bytes.length; at += 4) {
      bytes.writeFloatLE(bytes.readFloatLE(at) / 100, at);
    }
    writeFileSync(path.join(dir, "smile", f), bytes);
  }
  return dir;
}

test("the wheel changes the first level of one peak in one spectrum, and each spectrum has levels of its own", async ({ page }) => {
  const name = `_e2e_strip_wheel_${Date.now()}`;
  const dir = twoVersions(name);
  try {
    const texts = await recordText(page);
    await page.goto("/?workspace=strips");
    await page.getByLabel("Strip spectrum path").fill(`${name}/ft/test%03d.ft3`);
    await load(page);
    await expect.poll(() => comparedPixels(page, ...SMILE_1)).toBeGreaterThan(20);
    const box = (await canvas(page).boundingBox())!;
    const wheel = async (x: number, y: number, deltaY: number, steps: number) => {
      await page.mouse.move(box.x + x, box.y + y);
      for (let i = 0; i < steps; i++) {
        await page.mouse.wheel(0, deltaY);
      }
    };
    /** The strips without the text and lines over them. */
    const shot = async ([x0, x1]: readonly [number, number]) => {
      const clip = { x: box.x + x0, y: box.y + 34, width: x1 - x0, height: box.height - 68 };
      await page.getByTestId("spex-strip-hud").evaluate((el) => (el.style.visibility = "hidden"));
      const png = await page.screenshot({ clip });
      await page.getByTestId("spex-strip-hud").evaluate((el) => (el.style.visibility = ""));
      return png;
    };
    const first = page.getByLabel("First contour", { exact: true });
    const ft = await first.inputValue();
    const before = { ft: await shot(FT_1), smile: await shot(SMILE_1), next: await shot(SMILE_2) };

    // Up is higher, by nmrDraw's 1.3 a step: three over smile's strip, two more over its axis below.
    await wheel(SMILE_1[0] + 20, 200, -120, 3);
    await expect.poll(texts).toContain("smile ×2.2");
    await wheel(SMILE_1[0] + 20, box.height - 15, -120, 2);
    await expect.poll(texts).toContain("smile ×3.7");
    expect((await shot(SMILE_1)).equals(before.smile)).toBe(false);
    expect((await shot(FT_1)).equals(before.ft)).toBe(true);
    expect((await shot(SMILE_2)).equals(before.next)).toBe(true);
    // Between two peaks it does nothing, and with Ctrl it zooms.
    await wheel(SMILE_1[1] + 15, 200, -120, 2);
    expect((await texts()).filter((t) => t.includes("×"))).toEqual(["smile ×3.7"]);
    await page.keyboard.down("Control");
    await wheel(FT_1[0] + 20, 200, -240, 2);
    await page.keyboard.up("Control");
    await expect.poll(async () => (await shot(FT_1)).equals(before.ft)).toBe(false);
    await page.getByRole("button", { name: "Full", exact: true }).click();
    await page.getByRole("button", { name: "Same levels" }).click();
    expect((await texts()).filter((t) => t.includes("×"))).toEqual([]);
    await expect.poll(async () => (await shot(SMILE_1)).equals(before.smile)).toBe(true);

    // The toolbar is for one spectrum, chosen in its list or by a click on the axis or the name.
    const of = page.getByLabel("Levels of", { exact: true });
    await page.getByTestId("spex-strip-hud").click({ position: { x: SMILE_1[0] + 20, y: box.height - 15 } });
    await expect(of.locator("option:checked")).toHaveText("smile");
    expect(Number(await first.inputValue()) / Number(ft)).toBeCloseTo(0.01, 3);
    await page.getByRole("button", { name: "(+)", exact: true }).click();
    await page.getByRole("button", { name: "(+)", exact: true }).click();
    await expect.poll(async () => (await shot(SMILE_1)).equals(before.smile)).toBe(false);
    expect((await shot(FT_1)).equals(before.ft)).toBe(true);
    await of.selectOption({ label: "ft" });
    await expect(first).toHaveValue(ft);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("the other processed versions of the experiment stand beside each peak's strips", async ({ page }) => {
  const name = `_e2e_strip_versions_${Date.now()}`;
  const dir = twoVersions(name);
  try {
    const texts = await recordText(page);
    await page.goto("/?workspace=strips");
    await page.getByLabel("Strip spectrum path").fill(`${name}/ft/test%03d.ft3`);
    await load(page);
    const smile = page.getByRole("checkbox", { name: "smile" });
    await expect(smile).toBeChecked();
    await expect(page.getByRole("checkbox", { name: "ft", exact: true })).toBeDisabled();
    const both = Number(await canvas(page).getAttribute("data-strips"));
    expect(both % 4).toBe(0);
    await expect.poll(texts).toEqual(expect.arrayContaining(["#1", "ft", "smile"]));

    // The third and fourth strips are the first peak's of smile/, in green and at levels of their own.
    await expect.poll(() => comparedPixels(page, ...SMILE_1)).toBeGreaterThan(20);
    expect(await comparedPixels(page, ...FT_1)).toBe(0);

    // Left out, and still so when the strips are loaded again.
    await smile.uncheck();
    await expect(canvas(page)).toHaveAttribute("data-strips", String(both / 2));
    await load(page);
    await expect(page.getByRole("button", { name: "Load Strips", exact: true })).toBeEnabled();
    await expect(smile).not.toBeChecked();
    await smile.check();
    await expect(canvas(page)).toHaveAttribute("data-strips", String(both));

    // Any other spectrum with the same axes can be added; another kind is refused with the reason.
    const other = page.getByLabel("Spectrum to compare", { exact: true });
    await other.fill("2d_real.ft2");
    await page.getByRole("button", { name: "Add", exact: true }).click();
    await expect(page.getByRole("alert")).toHaveText("2d_real.ft2 is not compared: it is 2D");
    await other.fill("cube3d/test%03d.ft3");
    await page.getByRole("button", { name: "Add", exact: true }).click();
    await expect(page.getByRole("checkbox", { name: "cube3d" })).toBeChecked();
    await expect(page.getByRole("alert")).toHaveCount(0);
    await expect(canvas(page)).toHaveAttribute("data-strips", String((both / 2) * 3));

    // A click opens the version that was clicked.
    await page.getByTestId("spex-strip-hud").click({ position: { x: SMILE_1[0] + 20, y: 200 } });
    await expect(page.getByTestId("spex-title")).toContainText(`${name}/smile/test`);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
