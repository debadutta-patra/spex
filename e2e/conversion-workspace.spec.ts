// ConversionWorkspace (P1-07c) on fixtures/golden/bruker_2d, through apps/web
// and spex-server:
//   - scan, edit one field, and the preview equals the service's emitter
//     output for the same edit;
//   - a pseudo-3D series (NMRPipe's demo `t1`) is recognised, and its loop
//     order and tau list can be changed;
//   - with SPEX_NMRPIPE=1 (and SPEX_NMRBASE for the server): write and run
//     the script, open the result in nmrDraw, and check its header against
//     what bruk2pipe writes for those parameters.
import { promises as fs } from "node:fs";
import path from "node:path";

import { expect, type Page, test } from "@playwright/test";

const DATA_DIR = "bruker_2d";
const DATA_DIR_ON_DISK = path.join(__dirname, "../fixtures/golden", DATA_DIR);
const FIXTURE_FILES = ["acqu2s", "acqus", "ser"];
/** The output of every job run in a folder (`spex-service::joblog`). */
const JOBS_LOG = "spex-jobs.log";

/** The parts of spex-service's ConversionSpec this spec reads or edits. */
interface Dim {
  n: number;
  t: number;
  mode: string;
  swHz: number;
  obsMhz: number;
  carPpm: number;
  label: string;
}
interface Spec {
  output: string;
  dims: Dim[];
  [key: string]: unknown;
}

function watchProblems(page: Page): string[] {
  const problems: string[] = [];
  page.on("console", (msg) => {
    // The processing panel (P1-17) looks for nmrproc.com beside an opened FID; a missing one is a 404 it expects.
    const missingScript = msg.text().includes("404") && /\/com\?path=[^&]*nmrproc\.com/.test(msg.location().url);
    // The live preview of an entry the emitter refuses is a 400. It is sent only when the entry stands for
    // longer than the preview's delay, which on a busy machine it does even if the test replaces it at once.
    const refusedPreview = msg.text().includes("status of 400 ") && /^[^?#]*\/api\/v1\/conversion\/emit$/.test(msg.location().url);
    if (msg.type() === "error" && !missingScript && !refusedPreview) {
      problems.push(`console: ${msg.text()}`);
    }
  });
  page.on("pageerror", (err) => problems.push(`pageerror: ${err.message}`));
  return problems;
}

async function scan(page: Page): Promise<void> {
  await page.goto("/?workspace=conversion");
  await page.getByLabel("Spectrometer directory").fill(DATA_DIR);
  await page.getByRole("button", { name: "Read Parameters" }).click();
  await expect(page.getByTestId("spex-conv-vendor")).toHaveText("bruker → bruk2pipe, 2D");
  await expect(page.getByTestId("spex-conv-preview")).toHaveAttribute("data-state", "ready");
}

async function serviceSpec(page: Page): Promise<Spec> {
  const res = await page.request.post("/api/v1/conversion/inspect", { data: { dir: DATA_DIR } });
  expect(res.ok(), await res.text()).toBe(true);
  return (await res.json()) as Spec;
}

async function serviceEmit(page: Page, spec: Spec): Promise<string> {
  const res = await page.request.post("/api/v1/conversion/emit", { data: spec });
  expect(res.ok(), await res.text()).toBe(true);
  return ((await res.json()) as { text: string }).text;
}

test("Browse selects an experiment directory in the web app and scans it", async ({ page }) => {
  const problems = watchProblems(page);
  await page.goto("/?workspace=conversion");

  await page.getByRole("button", { name: "Browse…" }).click();
  const dialog = page.getByRole("dialog", { name: "Choose spectrometer directory" });
  await expect(dialog.getByTestId("spex-file-browser-dir")).toHaveText("/");

  await dialog.getByRole("option", { name: `${DATA_DIR}/` }).click();
  await expect(dialog.getByTestId("spex-file-browser-dir")).toHaveText(`/${DATA_DIR}`);
  await expect(dialog.getByRole("option", { name: "acqus" })).toHaveAttribute("aria-disabled", "true");

  await dialog.getByRole("button", { name: "Choose" }).click();
  await expect(dialog).toHaveCount(0);
  await expect(page.getByLabel("Spectrometer directory")).toHaveValue(DATA_DIR);
  await expect(page.getByTestId("spex-conv-vendor")).toHaveText("bruker → bruk2pipe, 2D");
  await expect(page.getByTestId("spex-conv-preview")).toHaveAttribute("data-state", "ready");
  expect(problems).toEqual([]);
});

test("scan, edit one field, preview equals the service emitter", async ({ page }) => {
  const problems = watchProblems(page);
  await scan(page);

  const preview = page.getByTestId("spex-conv-preview");
  const unedited = await serviceEmit(page, await serviceSpec(page));
  await expect(preview).toHaveText(unedited, { useInnerText: true });
  await expect(page.getByTestId("spex-conv-messages")).toHaveText(/^acqus has no sample temperature/);

  // Edit the 15N carrier.
  await page.getByLabel("Y CAR", { exact: true }).fill("120.5");
  await expect(preview).toContainText("-yCAR         120.500");
  await expect(preview).toHaveAttribute("data-state", "ready");

  const edited = await serviceSpec(page);
  edited.dims[1]!.carPpm = 120.5;
  const expected = await serviceEmit(page, edited);
  expect(expected).not.toBe(unedited);
  expect(await preview.evaluate((el) => el.textContent)).toBe(expected);

  // No script on disk yet: the diff says so (reading it is a 404, which the
  // browser logs once). Reset restores the scanned values.
  await page.getByLabel("Compare with disk").check();
  await expect(page.getByTestId("spex-conv-diff-summary")).toHaveText("No fid.com on disk yet");
  expect(problems.splice(0)).toEqual([
    "console: Failed to load resource: the server responded with a status of 404 (Not Found)",
  ]);
  await page.getByLabel("Compare with disk").uncheck();
  await page.getByRole("button", { name: "Reset" }).click();
  await expect(preview).toHaveAttribute("data-state", "ready");
  await expect.poll(() => preview.evaluate((el) => el.textContent)).toBe(unedited);

  // An invalid value blocks running.
  await page.getByLabel("X LAB", { exact: true }).fill("");
  await expect(page.getByTestId("spex-conv-messages")).toContainText("X Axis Label is empty.");
  await expect(page.getByRole("button", { name: "Execute Script" })).toBeDisabled();

  expect(problems).toEqual([]);
});

test("an entry that is not valid is marked, explained and stops the script", async ({ page }) => {
  const problems = watchProblems(page);
  await scan(page);
  const run = page.getByRole("button", { name: "Execute Script" });
  const save = page.getByRole("button", { name: "Save Script" });
  const messages = page.getByTestId("spex-conv-messages");
  const preview = page.getByTestId("spex-conv-preview");
  // This data has no recorded temperature; with one entered there is nothing left to say.
  await page.getByLabel("Temperature (K)", { exact: true }).fill("298");
  await expect(messages).toHaveCount(0);
  await expect(preview).toHaveAttribute("data-state", "ready");
  const before = await preview.textContent();
  await expect(run).toBeEnabled();

  // Text that is no number stays as typed: it does not turn back into the last value.
  const sw = page.getByLabel("X SW", { exact: true });
  await sw.fill("7500.abc");
  await sw.blur();
  await expect(sw).toHaveValue("7500.abc");
  await expect(sw).toHaveAttribute("aria-invalid", "true");
  await expect(messages).toContainText("1 invalid entry: the script cannot run");
  await expect(messages).toContainText('X Spectral Width: "7500.abc" is not a number.');
  await expect(run).toBeDisabled();
  await expect(save).toBeDisabled();
  await expect(run).toHaveAttribute("title", "Correct the invalid entries first");
  expect(await preview.textContent()).toBe(before);

  // The message leads to its entry.
  await messages.getByRole("button", { name: /Spectral Width/ }).click();
  await expect(sw).toBeFocused();

  // It is there after a look at another view, and a second one is counted.
  await show(page, "overlay");
  await showConversion(page);
  await expect(sw).toHaveValue("7500.abc");
  await page.getByLabel("X CAR", { exact: true }).fill("H2O");
  await expect(messages).toContainText("2 invalid entries");
  await sw.fill("7500");
  await page.getByLabel("X CAR", { exact: true }).fill("4.7");
  await expect(messages).toHaveCount(0);
  await expect(run).toBeEnabled();
  await expect(preview).toContainText("-xSW         7500.000");

  // More points than the file has would make the converter wait for ever.
  await page.getByLabel("Y N", { exact: true }).fill("64");
  await expect(messages).toContainText("but ./ser has only 32,768. With the other sizes as they are, 32 would fit.");
  await expect(run).toBeDisabled();
  await page.getByLabel("Y N values").selectOption({ label: "32 (as read)" });
  await expect(page.getByLabel("Y T", { exact: true })).toHaveValue("16");
  await expect(messages).toHaveCount(0);

  // Names: neither the data nor a file elsewhere is replaced, and the input must be there.
  for (const [entry, bad, text] of [
    ["Output Template", "./ser", "would replace the recorded data"],
    ["Output Script", "../fid.com", "must be a file name"],
    ["Spectrometer Input", "./nothing", "there is no file ./nothing"],
  ] as const) {
    const field = page.getByLabel(entry, { exact: true });
    const good = await field.inputValue();
    await field.fill(bad);
    await expect(messages).toContainText(text);
    await expect(run).toBeDisabled();
    await field.fill(good);
    await expect(run).toBeEnabled();
  }

  // Unusual values are only a warning.
  await page.getByLabel("Y CAR", { exact: true }).fill("1180");
  await expect(messages).toContainText("1180 ppm is unusual for 15N");
  await expect(run).toBeEnabled();
  expect(problems).toEqual([]);
});

test("the value menus come from the data's parameter files", async ({ page }) => {
  const problems = watchProblems(page);
  await scan(page);
  const menu = (name: string) => page.getByLabel(`${name} values`);
  const labels = async (name: string) =>
    (await menu(name).locator("option").allTextContents()).slice(1).map((l) => l.replaceAll("\u00a0", " ").trim());
  const water = (kelvin: number) => (-0.009552 * (kelvin - 273) + 5.011718).toFixed(3);

  // As in the menus of bruker's window: the value, then the parameter it is from.
  await page.getByLabel("Temperature (K)", { exact: true }).fill("298");
  await expect.poll(() => labels("Y CAR")).toContain(`${water(298)} (H2O)`);
  const centers = await labels("Y CAR");
  expect(centers.some((l) => /^\d+\.\d{3} \(SFO1\/acqu2s\) 15N from 1H \d\.\d{3}ppm$/.test(l)), centers.join("\n")).toBe(true);
  expect(await labels("X CAR")).toEqual(centers);
  expect(await labels("X SW")).toEqual(["11160.714 acqus(SW_h)", "2432.794 acqu2s(SW_h)"]);

  // The centers follow the temperature.
  await page.getByLabel("Temperature (K)", { exact: true }).fill("310");
  await expect.poll(() => labels("Y CAR")).toContain(`${water(310)} (H2O)`);

  // A frequency brings its nucleus and its center.
  const [freq, center] = [(await labels("X OBS")).findIndex((l) => l.includes("acqu2s")), (await labels("X CAR")).findIndex((l) => l.includes("SFO1/acqu2s"))];
  await page.getByLabel("X CAR", { exact: true }).fill("4.7x");
  await menu("X OBS").selectOption({ index: freq + 1 });
  await expect(page.getByLabel("X LAB", { exact: true })).toHaveValue("15N");
  const car = page.getByLabel("X CAR", { exact: true });
  expect(Number(await car.inputValue()).toFixed(3)).toBe((await labels("X CAR"))[center]!.split(" ")[0]);
  await expect(page.getByTestId("spex-conv-preview")).toContainText("-xOBS         81.086");
  expect(problems).toEqual([]);
});

test("the choices of bruker change the script", async ({ page }) => {
  const problems = watchProblems(page);
  await scan(page);
  const preview = page.getByTestId("spex-conv-preview");
  const unedited = await preview.textContent();
  await expect(preview).toContainText("-AMX");
  await page.getByLabel("During Conversion").check();
  await expect(preview).toContainText("-DMX");
  await page.getByLabel("During Processing").check();

  // The temperature moves water, and with it every center; other edits stay.
  const car = page.getByLabel("X CAR", { exact: true });
  const recorded = Number(await car.inputValue());
  const kelvin = page.getByLabel("Temperature (K)", { exact: true });
  const asRecorded = await kelvin.inputValue();
  await page.getByLabel("Y SW", { exact: true }).fill("2000");
  await kelvin.fill(String(Number(asRecorded) + 20));
  await expect.poll(async () => recorded - Number(await car.inputValue())).toBeCloseTo(0.191, 2);
  await expect(page.getByLabel("Y SW", { exact: true })).toHaveValue("2000");
  await page.getByLabel("From O1/BF1").check();
  await expect(kelvin).toHaveCount(0);
  await page.getByLabel("From H2O and Temperature").check();
  await expect(kelvin).toHaveValue(asRecorded);
  await expect(car).toHaveValue(String(recorded));
  await page.getByRole("button", { name: "Reset" }).click();
  await expect.poll(() => preview.textContent()).toBe(unedited);

  await expect(page.getByRole("button", { name: "Swap YZ" })).toBeDisabled();
  await page.getByLabel("Dimension Count").selectOption("3");
  await expect(page.getByLabel("Output Template")).toHaveValue("./fid/test%03d.fid");
  await page.getByRole("button", { name: "Swap YZ" }).click();
  await expect(page.getByLabel("Z LAB", { exact: true })).toHaveValue("15N");
  await page.getByRole("button", { name: "Reset" }).click();
  await expect.poll(() => preview.textContent()).toBe(unedited);
  await expect(page.getByRole("button", { name: "Reset" })).toBeDisabled();
  expect(problems).toEqual([]);
});

test("Save Script writes the script and asks before it replaces another one", async ({ page }) => {
  const problems = watchProblems(page);
  const copy = "e2e-conv-save";
  const onDisk = path.join(DATA_DIR_ON_DISK, "..", copy);
  await fs.rm(onDisk, { recursive: true, force: true });
  await fs.cp(DATA_DIR_ON_DISK, onDisk, { recursive: true });
  try {
    await page.goto(`/?workspace=conversion&dir=${copy}`);
    const preview = page.getByTestId("spex-conv-preview");
    await expect(preview).toHaveAttribute("data-state", "ready");
    const script = () => fs.readFile(path.join(onDisk, "fid.com"), "utf8");
    const save = page.getByRole("button", { name: "Save Script" });
    const note = page.getByTestId("spex-conv-note");
    await save.click();
    await expect(note).toHaveText(`Saved: ${copy}/fid.com`);
    expect(await script()).toBe(await preview.textContent());

    // Its own script is replaced without a question ...
    await page.getByLabel("Y CAR", { exact: true }).fill("119.5");
    await expect(preview).toContainText("119.500");
    await save.click();
    await expect.poll(script).toContain("119.500");
    // ... but not one that somebody edited.
    await fs.writeFile(path.join(onDisk, "fid.com"), "#!/bin/csh\n# mine\n");
    await save.click();
    const question = page.getByTestId("spex-confirm");
    await expect(question).toContainText("Replace fid.com?");
    await question.getByRole("button", { name: "Keep it" }).click();
    expect(await script()).toContain("# mine");
    await save.click();
    await question.getByRole("button", { name: "Replace" }).click();
    await expect.poll(script).toContain("119.500");
    expect(problems).toEqual([]);
  } finally {
    await fs.rm(onDisk, { recursive: true, force: true });
  }
});

const show = (page: Page, workspace: string) => page.locator(`[data-workspace="${workspace}"]`).click();
/** The Convert view as the Proc menu opens it. */
async function showConversion(page: Page): Promise<void> {
  await show(page, "nmrDraw");
  await page.getByRole("menuitem", { name: "File", exact: true }).click();
  await page.getByRole("menuitem", { name: /Convert/ }).click();
}

test("edits, the scanned folder and a run's outcome are there on return", async ({ page }) => {
  // The script goes to a folder of its own: a scratch copy of the data.
  const copy = "e2e-conv-return";
  const onDisk = path.join(DATA_DIR_ON_DISK, "..", copy);
  await fs.rm(onDisk, { recursive: true, force: true });
  await fs.cp(DATA_DIR_ON_DISK, onDisk, { recursive: true });
  try {
    await page.goto(`/?workspace=conversion&dir=${copy}`);
    await expect(page.getByTestId("spex-conv-vendor")).toHaveText("bruker → bruk2pipe, 2D");
    await page.getByLabel("Y CAR", { exact: true }).fill("119.5");
    const status = page.getByTestId("spex-conv-status");
    const log = page.getByTestId("spex-conv-log");
    // Held back until the view is gone, so the run starts and ends without it.
    let release!: () => void;
    const held = new Promise<void>((resolve) => (release = resolve));
    await page.route("**/api/v1/jobs", async (route) => {
      await held;
      await route.continue();
    });
    await page.getByRole("button", { name: "Execute Script" }).click();
    await expect(status).toHaveText("Running…");
    // A folder typed but not scanned is not where the script goes.
    await page.getByLabel("Spectrometer directory").fill("bruker_2d");

    await showConversion(page);
    await expect(status).toHaveText("Running…");
    await expect(page.getByRole("button", { name: "Execute Script" })).toBeDisabled();
    await expect(page.getByRole("button", { name: "Cancel", exact: true })).toBeEnabled();
    await expect(page.getByLabel("Y CAR", { exact: true })).toHaveValue("119.5");
    await expect(page.getByLabel("Spectrometer directory")).toHaveValue("bruker_2d");
    await expect(page.getByRole("button", { name: "Execute Script" })).toHaveAttribute("title", new RegExp(`in ${copy}$`));

    await show(page, "overlay");
    const answered = page.waitForResponse("**/api/v1/jobs");
    release();
    await answered;
    if (process.env.SPEX_NMRPIPE === "1") {
      await expect.poll(() => fs.access(path.join(onDisk, "test.fid")).then(() => true, () => false), { timeout: 30_000 }).toBe(true);
      await showConversion(page);
      await expect(status).toHaveText(`Converted: ${copy}/test.fid`);
      await expect(log).toContainText("[exit 0]");
      await page.getByRole("button", { name: "Open Result" }).click();
      await expect(page.getByTestId("spex-plane-canvas")).toHaveAttribute("data-state", "ready", { timeout: 30_000 });
      await expect(page.getByRole("status")).toContainText(`${copy}/test.fid`);
    } else {
      // Without NMRPipe the job does not start: why is still shown.
      await showConversion(page);
      await expect(status).toHaveAttribute("data-run-state", "failed");
      await expect(status).not.toHaveText("");
    }
  } finally {
    await fs.rm(onDisk, { recursive: true, force: true });
  }
});

/** A scratch copy of the cut pseudo-3D set in the server's data folder. */
async function copySeries(name: string): Promise<string> {
  const src = path.join(__dirname, "../crates/spex-conv/tests/data/bruker_t1_pseudo3d");
  const dir = path.join(DATA_DIR_ON_DISK, "..", name);
  await fs.rm(dir, { recursive: true, force: true });
  await fs.mkdir(dir);
  for (const f of ["acqus", "acqu3s", "vdlist", "pulseprogram", "ser"]) {
    await fs.copyFile(path.join(src, f), path.join(dir, f));
  }
  // The cut keeps 4 of the 128 records.
  const acqu2s = await fs.readFile(path.join(src, "acqu2s"), "latin1");
  await fs.writeFile(path.join(dir, "acqu2s"), acqu2s.replace("##$TD= 128", "##$TD= 4"), "latin1");
  return dir;
}

test("a pseudo-3D series is recognised, and its loop and tau list can be changed", async ({ page }) => {
  const problems = watchProblems(page);
  const name = "e2e-conv-series";
  const dir = await copySeries(name);
  try {
    await page.goto(`/?workspace=conversion&dir=${name}`);
    await expect(page.getByTestId("spex-conv-vendor")).toHaveText("bruker → bruk2pipe, pseudo-3D");
    const preview = page.getByTestId("spex-conv-preview");
    await expect(preview).toContainText("set tauList = (20.0 60.0 100.0 200.0 600.0 800.0 1200.0 20.0 60.0 600.0)");
    await expect(preview).toContainText("| nmrPipe -fn ZTP -exch -noord");
    await expect(page.getByText("10 planes", { exact: true })).toBeVisible();
    await expect(page.getByLabel("Y LAB", { exact: true })).toHaveValue("Tau");

    // The outer loop: Y and Z change places, and no axis exchange is needed.
    const loop = page.getByRole("radiogroup", { name: "Pseudo-3D Loop" });
    await expect(loop.getByLabel("Inner (Y)")).toBeChecked();
    await loop.getByLabel("Outer (Z)").check();
    await expect(page.getByLabel("Z LAB", { exact: true })).toHaveValue("Tau");
    await expect(preview).not.toContainText("ZTP");
    await expect(preview).toContainText("set tauList");
    await loop.getByLabel("Inner (Y)").check();
    await expect(preview).toContainText("ZTP");

    // Every plane needs a value; an emptied list numbers them.
    const run = page.getByRole("button", { name: "Execute Script" });
    const tau = page.getByLabel("Tau Values");
    await tau.fill("1 2 3");
    await expect(page.getByText("the list has 3 values for 10 planes")).toBeVisible();
    await expect(run).toBeDisabled();
    await tau.fill("");
    await tau.blur();
    await expect(tau).toHaveValue("1 2 3 4 5 6 7 8 9 10");
    await expect(preview).toContainText("set tauList = (1.0 2.0 3.0 4.0 5.0 6.0 7.0 8.0 9.0 10.0)");

    await loop.getByLabel("None").check();
    await expect(page.getByTestId("spex-conv-vendor")).toHaveText("bruker → bruk2pipe, 3D");
    await expect(preview).not.toContainText("tauList");
    expect(problems).toEqual([]);
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test.describe("with NMRPipe", () => {
  const SCRIPT = "e2e_fid.com";
  const OUTPUT = "e2e_conv.fid";

  // Skipped with an explicit "skip" annotation when NMRPipe is not available (hosted CI).
  test.skip(
    process.env.SPEX_NMRPIPE !== "1",
    "Needs NMRPipe: run with SPEX_NMRPIPE=1 and SPEX_NMRBASE set, so spex-server can run bruk2pipe.",
  );

  test.afterEach(async () => {
    await fs.rm(path.join(DATA_DIR_ON_DISK, SCRIPT), { force: true });
    await fs.rm(path.join(DATA_DIR_ON_DISK, OUTPUT), { force: true });
    await fs.rm(path.join(DATA_DIR_ON_DISK, JOBS_LOG), { force: true });
  });

  test("a converted pseudo-3D series opens ready to be processed as one", async ({ page }) => {
    const problems = watchProblems(page);
    const name = "e2e-conv-series-run";
    const dir = await copySeries(name);
    try {
      await page.goto(`/?workspace=conversion&dir=${name}`);
      await expect(page.getByTestId("spex-conv-vendor")).toHaveText("bruker → bruk2pipe, pseudo-3D");
      await page.getByRole("button", { name: "Execute Script" }).click();
      const status = page.getByTestId("spex-conv-status");
      await expect(status).toHaveAttribute("data-run-state", /finished|failed|cancelled/, { timeout: 60_000 });
      await expect(status).toHaveText(`Converted: ${name}/fid/test%03d.fid`);
      expect(await fs.readdir(path.join(dir, "fid"))).toHaveLength(10);
      await page.getByRole("button", { name: "Open Result" }).click();
      const canvas = page.getByTestId("spex-plane-canvas");
      await expect(canvas).toHaveAttribute("data-state", "ready", { timeout: 30_000 });
      await expect(page.getByLabel("Pseudo-3D")).toBeChecked();
      expect(problems).toEqual([]);
    } finally {
      await fs.rm(dir, { recursive: true, force: true });
    }
  });

  test("a digital filter corrected during the conversion, and the result opened in process mode", async ({ page }) => {
    const problems = watchProblems(page);
    await scan(page);
    await page.getByLabel("Output Template").fill(`./${OUTPUT}`);
    await page.getByLabel("Output Script").fill(SCRIPT);
    await page.getByLabel("During Conversion").check();
    await page.getByLabel("Open in Process Mode").check();
    await expect(page.getByTestId("spex-conv-preview")).toContainText("-DMX");
    await page.getByRole("button", { name: "Execute Script" }).click();
    await expect(page.getByTestId("spex-plane-canvas")).toHaveAttribute("data-state", "ready", { timeout: 60_000 });
    await expect(page.getByRole("status")).toContainText(`${DATA_DIR}/${OUTPUT}`);
    await expect(page.getByTestId("spex-proc-panel")).toBeVisible();
    expect(problems).toEqual([]);
  });

  test("write and run, open the result, header matches bruk2pipe", async ({ page }) => {
    const problems = watchProblems(page);
    await scan(page);

    await page.getByLabel("Output Template").fill(`./${OUTPUT}`);
    await page.getByLabel("Output Script").fill(SCRIPT);
    await page.getByLabel("Y CAR", { exact: true }).fill("119.5");
    const preview = page.getByTestId("spex-conv-preview");
    await expect(preview).toContainText(`-out ./${OUTPUT} -ov`);
    await expect(preview).toContainText("-yCAR         119.500");
    await expect(preview).toHaveAttribute("data-state", "ready");

    await page.getByRole("button", { name: "Execute Script" }).click();
    const status = page.getByTestId("spex-conv-status");
    await expect(status).toHaveAttribute("data-run-state", /finished|failed|cancelled/, { timeout: 60_000 });
    expect(await status.getAttribute("data-run-state"), (await status.textContent()) ?? "").toBe("finished");
    await expect(status).toHaveText(`Converted: ${DATA_DIR}/${OUTPUT}`);

    const log = await fs.readFile(path.join(DATA_DIR_ON_DISK, JOBS_LOG), "utf8");
    expect(log).toMatch(new RegExp(`^=== .*${SCRIPT}\\n[^]*--- finished after `));
    // The written script is what the preview showed; nothing else was left behind.
    await page.getByLabel("Compare with disk").check();
    await expect(page.getByTestId("spex-conv-diff-summary")).toHaveText("Identical to disk");
    expect((await fs.readdir(DATA_DIR_ON_DISK)).sort()).toEqual([...FIXTURE_FILES, OUTPUT, SCRIPT, JOBS_LOG].sort());

    // Open result: nmrDraw shows the converted (time-domain) plane.
    await page.getByRole("button", { name: "Open Result" }).click();
    const canvas = page.getByTestId("spex-plane-canvas");
    await expect(canvas).toHaveAttribute("data-state", /ready|error/, { timeout: 30_000 });
    expect(await canvas.getAttribute("data-state"), (await page.getByRole("status").textContent()) ?? "").toBe("ready");
    await expect(page.getByRole("status")).toHaveText(`${DATA_DIR}/${OUTPUT}: HN 128 × 15N 16`);

    // Header vs. bruk2pipe: complex X holds N/2 points, Y shows every stored
    // row (`interleaved`: the two of each complex point in turn), SW/OBS/LAB as
    // given, and the carrier sits at point N/2 (ORIG = CAR·OBS − SW/2 + SW/size).
    const spec = await serviceSpec(page);
    spec.dims[1]!.carPpm = 119.5;
    const res = await page.request.post("/api/v1/spectra/open", { data: { path: `${DATA_DIR}/${OUTPUT}` } });
    expect(res.ok(), await res.text()).toBe(true);
    const meta = (await res.json()) as {
      dims: number;
      axes: { label: string; size: number; swHz: number; origHz: number; obsMhz: number; complex: boolean; interleaved?: boolean; domain: string }[];
    };
    expect(meta.dims).toBe(2);
    spec.dims.forEach((d, i) => {
      const axis = meta.axes[i]!;
      const r3 = (v: number) => Number(v.toFixed(3)); // fid.com carries 3 decimals
      const size = d.n / 2;
      expect(axis.label).toBe(d.label);
      expect(axis.size).toBe(i === 0 ? size : d.n);
      expect(axis.complex).toBe(i === 0);
      expect(axis.interleaved ?? false).toBe(i === 1);
      expect(axis.domain).toBe("time");
      expect(axis.swHz).toBeCloseTo(r3(d.swHz), 2);
      expect(axis.obsMhz).toBeCloseTo(r3(d.obsMhz), 3);
      const orig = r3(d.carPpm) * r3(d.obsMhz) - r3(d.swHz) / 2 + r3(d.swHz) / size;
      expect(Math.abs(axis.origHz - orig), `axis ${i} origin`).toBeLessThan(0.05);
    });

    expect(problems).toEqual([]);
  });
});
