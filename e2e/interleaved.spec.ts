// "Interleaved" on the conversion page (docs/specs/INTERLEAVED_2D.md), on a
// small synthetic Bruker 2D that holds two experiments:
//   - what the pulse program shows fills the section, which can be changed or
//     switched off; an unclear result must be answered; the choice is kept;
//   - with SPEX_NMRPIPE=1: converted, opened as a pseudo-3D series, processed
//     with one set of phases, and the peaks are right in both planes.
import { promises as fs } from "node:fs";
import path from "node:path";

import { expect, type Page, test } from "@playwright/test";

const golden = path.join(__dirname, "../fixtures/golden");
const NX = 256;
const NT = 32;
const SW = { x: 8000, y: 2000 };
/** Offsets from the carrier (Hz) in 1H and 15N, and the intensity in both experiments: in the region that basicFT keeps. */
const PEAKS = [
  { h: 1500, n: 437.5, a: [1.0, 0.8] },
  { h: 3000, n: -625, a: [1.0, 0.5] },
  { h: 2250, n: 156.25, a: [0.8, -0.24] },
] as const;

const STEP = "  1m iu0\n  lo to 3 times 2\n";
const PHASE_STEP = "  1m ip5*2\n  lo to 3 times 2\n";

/** Echo-antiecho data in the order A1 B1 A2 B2; `step` is the loop of the two experiments. */
async function writeData(name: string, step: string): Promise<string> {
  const dir = path.join(golden, name);
  await fs.rm(dir, { recursive: true, force: true });
  await fs.mkdir(dir);
  const ser = new Int32Array(4 * NT * 2 * NX);
  for (let row = 0; row < 4 * NT; row++) {
    const [k, q, t1] = [row % 2, (row >> 1) % 2, (row >> 2) / SW.y];
    for (let i = 0; i < NX; i++) {
      const t = i / SW.x;
      let [re, im] = [0, 0];
      for (const { h, n, a } of PEAKS) {
        const d = 1e5 * a[k]! * Math.exp(-15 * t1 - 60 * t);
        const angle = 2 * Math.PI * (h * t + (q === 0 ? -n : n) * t1) - Math.PI / 2;
        re += d * Math.cos(angle);
        im += d * Math.sin(angle);
      }
      ser[2 * (row * NX + i)] = Math.round(re);
      ser[2 * (row * NX + i) + 1] = Math.round(im);
    }
  }
  const axis = (td: number, sw: number, sfo: number, car: number, nucleus: string, rest: string) =>
    `##$TD= ${td}\n##$SW_h= ${sw}\n##$SFO1= ${sfo}\n##$O1= ${sfo * car}\n##$BF1= ${sfo}\n##$NUC1= <${nucleus}>\n${rest}##END=\n`;
  const x = "##$BYTORDA= 0\n##$DTYPA= 0\n##$DECIM= 1\n##$DSPFVS= 0\n##$NS= 1000\n##$NC= 0\n##$TE= 298\n##$NBL= 1\n";
  const loops = `${step}  1m igrad EA\n  lo to 4 times 2\n  1m id0\n  lo to 5 times ${NT}\n`;
  await fs.writeFile(path.join(dir, "ser"), Buffer.from(ser.buffer));
  await fs.writeFile(path.join(dir, "acqus"), axis(2 * NX, SW.x, 600.13, 4.7, "1H", x));
  await fs.writeFile(path.join(dir, "acqu2s"), axis(4 * NT, SW.y, 60.82, 118, "15N", "##$FnMODE= 6\n"));
  await fs.writeFile(path.join(dir, "pulseprogram"), `1 ze\n2 d1\n  go=2 ph31\n  d11 wr #0 if #0 zd\n${loops}exit\n`);
  return dir;
}

const preview = (page: Page) => page.getByTestId("spex-conv-preview");
const section = (page: Page) => page.getByTestId("spex-conv-interleave");
const execute = (page: Page) => page.getByRole("button", { name: "Execute Script" });

function watchProblems(page: Page): string[] {
  const problems: string[] = [];
  page.on("console", (msg) => {
    const missingScript = msg.text().includes("404") && /\/com\?path=[^&]*nmrproc\.com/.test(msg.location().url);
    const refusedPreview = msg.text().includes("status of 400 ") && /\/conversion\/emit$/.test(msg.location().url);
    if (msg.type() === "error" && !missingScript && !refusedPreview) {
      problems.push(`console: ${msg.text()}`);
    }
  });
  page.on("pageerror", (err) => problems.push(`pageerror: ${err.message}`));
  return problems;
}

test("interleaved experiments are found, and every setting can be changed", async ({ page }) => {
  const problems = watchProblems(page);
  const name = "e2e-interleaved";
  const dir = await writeData(name, STEP);
  try {
    await page.goto(`/?workspace=conversion&dir=${name}`);
    await expect(page.getByTestId("spex-conv-vendor")).toHaveText("bruker → bruk2pipe, 2D, 2 interleaved experiments");
    const s = section(page);
    await expect(s.getByTestId("spex-conv-interleave-evidence")).toContainText("128 = 2 x 2 x 32");
    await expect(s.getByLabel("Split into Experiments")).toBeChecked();
    await expect(s.getByTestId("spex-conv-interleave-rows")).toHaveText("Exp1 1Exp2 1Exp1 2Exp2 2| next t1 …");
    await expect(page.getByLabel("Output Template")).toHaveValue("./fid/test%03d.fid");
    await expect(preview(page)).toContainText("COADD -axis Y -cList 1 0 -time");
    await expect(execute(page)).toBeEnabled();

    // Names, order and output.
    await s.getByLabel("Name of Experiment 1").fill("NONOE");
    await s.getByLabel("Name of Experiment 2").fill("NOE");
    await expect(preview(page)).toContainText("-title 002-NOE");
    await s.getByLabel("FID Order").selectOption("middle");
    await expect(s.getByTestId("spex-conv-interleave-rows")).toHaveText("NONOE 1NONOE 2NOE 1NOE 2| next t1 …");
    await s.getByLabel("FID Order").selectOption("inner");
    await s.getByLabel("Sum and Difference").check();
    await expect(preview(page)).toContainText("-cList 1 -1 -time");
    await s.getByLabel("Custom", { exact: true }).check();
    await expect(s.getByLabel("Coefficients")).toHaveValue("1 1\n1 -1");
    await s.getByLabel("Coefficients").fill("1 1\n0 0");
    await expect(execute(page)).toBeDisabled();
    await s.getByLabel("Coefficients").fill("1 1\n0.5 -0.25");
    await expect(preview(page)).toContainText("-cList 0.5 -0.25 -time");

    // Values that do not fit stop the script.
    await s.getByLabel("Rows to Split").fill("126");
    await expect(page.getByTestId("spex-conv-messages")).toContainText("must be a multiple of 4");
    await expect(execute(page)).toBeDisabled();
    await s.getByLabel("Rows to Split").fill("128");
    await expect(execute(page)).toBeEnabled();

    // Off: the script of the same data without the loop.
    await s.getByLabel("Off (one 2D)").check();
    await expect(page.getByLabel("Output Template")).toHaveValue("./test.fid");
    await expect(preview(page)).not.toContainText("COADD");
    await expect(preview(page)).toHaveAttribute("data-state", "ready");
    const off = await preview(page).evaluate((el) => el.textContent);
    await fs.writeFile(path.join(dir, "pulseprogram"), "");
    const plain = (await (await page.request.post("/api/v1/conversion/inspect", { data: { dir: name } })).json()) as { interleaveFound?: unknown };
    expect(plain.interleaveFound ?? null).toBeNull();
    const emitted = await page.request.post("/api/v1/conversion/emit", { data: plain });
    expect(off).toBe(((await emitted.json()) as { text: string }).text);
    expect(problems).toEqual([]);
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test("an unclear result must be answered, and the answer is remembered by the loops", async ({ page }) => {
  const problems = watchProblems(page);
  const [first, second] = ["e2e-interleaved-a", "e2e-interleaved-b"];
  const dirs = [await writeData(first, PHASE_STEP), await writeData(second, PHASE_STEP)];
  try {
    await page.goto(`/?workspace=conversion&dir=${first}`);
    const s = section(page);
    const save = page.getByRole("button", { name: /^Save Script/ });
    await expect(s).toContainText("Does this 2D hold more than one experiment?");
    await expect(s.getByTestId("spex-conv-interleave-evidence")).toContainText("(IPAP)");
    await expect(s.getByRole("radio", { checked: true })).toHaveCount(0);
    await expect(execute(page)).toBeDisabled();
    await expect(save).toBeDisabled();
    await expect(s.getByLabel("Remember this choice")).toBeDisabled();

    await s.getByLabel("Split into Experiments").check();
    await expect(s).not.toContainText("Does this 2D hold");
    await expect(execute(page)).toBeEnabled();
    await s.getByLabel("Remember this choice").check();
    await s.getByLabel("Name of Experiment 1").fill("IP");
    await s.getByLabel("Name of Experiment 2").fill("AP");
    await expect(preview(page)).toContainText("-title 001-IP");

    // Other data with these loops, after a reload.
    await page.goto(`/?workspace=conversion&dir=${second}`);
    await expect(s.getByLabel("Split into Experiments")).toBeChecked();
    await expect(s.getByLabel("Remember this choice")).toBeChecked();
    await expect(s.getByLabel("Name of Experiment 2")).toHaveValue("AP");
    await expect(execute(page)).toBeEnabled();

    // A remembered choice is no change that could be lost.
    await expect(page.getByRole("button", { name: "Reset" })).toBeDisabled();

    // Forgotten: asked again.
    await s.getByLabel("Remember this choice").uncheck();
    await page.goto(`/?workspace=conversion&dir=${first}`);
    await expect(s).toContainText("Does this 2D hold more than one experiment?");
    await expect(execute(page)).toBeDisabled();
    expect(problems).toEqual([]);
  } finally {
    await Promise.all(dirs.map((d) => fs.rm(d, { recursive: true, force: true })));
  }
});

/** The largest value (with its sign) near an offset from the carriers, in an NMRPipe 2D spectrum. */
async function readPlane(file: string): Promise<(h: number, n: number) => number> {
  const bytes = await fs.readFile(file);
  const all = new Float32Array(new Uint8Array(bytes).buffer);
  const nx = all[99]!; // FDSIZE
  const data = all.subarray(512);
  const ny = data.length / nx;
  // Processing cuts the 1H region: FDF2ORIG, FDF2SW, FDF2CAR and FDF2OBS say where it is.
  const [orig, sw, carrier] = [all[101]!, all[100]!, all[66]! * all[119]!];
  return (h, n) => {
    const x = Math.round(nx - 1 - (h + carrier - orig) / (sw / nx));
    const y = Math.round(ny * (0.5 - n / SW.y));
    let best = 0;
    for (let j = y - 2; j <= y + 2; j++) {
      for (let i = x - 2; i <= x + 2; i++) {
        const v = data[j * nx + i] ?? 0;
        best = Math.abs(v) > Math.abs(best) ? v : best;
      }
    }
    return best;
  };
}

test("split, opened as a series, and processed with one set of phases", async ({ page }) => {
  test.skip(process.env.SPEX_NMRPIPE !== "1", "Needs NMRPipe: run with SPEX_NMRPIPE=1 and SPEX_NMRBASE set.");
  const problems = watchProblems(page);
  const name = "e2e-interleaved-run";
  const dir = await writeData(name, STEP);
  try {
    await page.goto(`/?workspace=conversion&dir=${name}`);
    // There is no folder `fid` yet: the job makes it.
    await execute(page).click();
    const status = page.getByTestId("spex-conv-status");
    await expect(status).toHaveAttribute("data-run-state", /finished|failed|cancelled/, { timeout: 60_000 });
    await expect(status).toHaveText(`Converted: ${name}/fid/test%03d.fid`);
    expect((await fs.readdir(path.join(dir, "fid"))).sort()).toEqual(["test001.fid", "test002.fid"]);
    // A plane left by an earlier, longer series is not part of this one.
    await fs.writeFile(path.join(dir, "fid/test003.fid"), "old");
    await page.getByRole("button", { name: "Open Result" }).click();
    await expect(page.getByTestId("spex-plane-canvas")).toHaveAttribute("data-state", "ready", { timeout: 30_000 });

    const p = page.getByTestId("spex-proc-panel");
    await expect(p.getByLabel("Pseudo-3D")).toBeChecked();
    // One set of phases: X and Y, and none for the experiments.
    await expect(p.getByLabel("Z P0", { exact: true })).toHaveCount(0);
    await p.getByLabel("Y P0", { exact: true }).fill("-90");
    await p.getByRole("button", { name: "Execute Script", exact: true }).click();
    await expect(p.getByTestId("spex-proc-pill")).toHaveAttribute("data-kind", "upToDate", { timeout: 60_000 });
    const output = await p.getByLabel("Output", { exact: true }).inputValue();
    const planes = await Promise.all([1, 2].map((k) => readPlane(path.join(dir, output.replace("%03d", `00${k}`)))));
    const strongest = planes[0]!(PEAKS[0].h, PEAKS[0].n);
    for (const { h, n, a } of PEAKS) {
      planes.forEach((plane, k) => {
        expect(plane(h, n) / strongest, `plane ${k + 1} at ${h}, ${n} Hz`).toBeCloseTo(a[k]!, 1);
        expect(Math.abs(plane(h, -n) / strongest), `mirror image in plane ${k + 1}`).toBeLessThan(0.05);
      });
    }
    await expect(fs.access(path.join(dir, output.replace("%03d", "003")))).rejects.toThrow();
    expect(problems).toEqual([]);
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});
