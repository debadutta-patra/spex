// Relaxation, IPAP and COSY on real spectra, against numbers measured with
// nmrDraw and NMRPipe's own tools (docs/specs/P3_REAL_DATA_TESTS.md). Needs
// SPEX_NMRPIPE=1 and the public NMRPipe demo data in SPEX_NMRPIPE_DEMO
// (default ~/Downloads/demo), which is only read.
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";

import { expect, type Page, test } from "@playwright/test";

const DEMO = process.env.SPEX_NMRPIPE_DEMO ?? path.join(homedir(), "Downloads/demo");
const HAS_DATA = process.env.SPEX_NMRPIPE === "1" && existsSync(path.join(DEMO, "relax/1/ser.Z")) && existsSync(path.join(DEMO, "acme/ser.Z"));
const REF = JSON.parse(readFileSync(path.join(process.cwd(), "e2e/real-data/reference.json"), "utf8")) as {
  relaxT2msAndError: Array<[number, number, number]>;
  cosyDiagonalAmplitude: number;
  cosyActiveJ: Array<{ x: number; y: number; ppm: [number, number]; jHeld: number; jFree: number }>;
  nmrDrawPicks: Record<"hsqc" | "ipapSum" | "ipapDif", { level: number; peaks: Array<[number, number]> }>;
};
const dir = `_e2e_real_${process.pid}`;
const out = path.join(process.cwd(), "fixtures/golden", dir);

type W = Window & {
  spexSeriesFit?: { cards(): Array<{ index: number; rate: number; rateErr: number }> };
  spexCoupling?: { pairs(): Array<{ jHz: number; xPpm: number; yMidPpm: number }>; acme(): { signal: { jActive: number; amp: number; xPos: number; yPos: number }; ampErr: number } | null };
};

test.describe.configure({ mode: "serial" });
test.skip(!HAS_DATA, "needs SPEX_NMRPIPE=1 and the NMRPipe demo data");

test.beforeAll(() => {
  test.setTimeout(120_000);
  mkdirSync(out);
  execFileSync("csh", ["-f", path.join(process.cwd(), "e2e/real-data/prepare.csh"), process.env.SPEX_NMRBASE!, DEMO, out], { stdio: "pipe" });
  execFileSync("cp", [path.join(DEMO, "relax/relax.master.tab"), out]);
});
test.afterAll(() => rmSync(out, { recursive: true, force: true }));

async function fill(page: Page, testId: string, value: string) {
  await page.getByTestId(testId).fill(value);
  await page.getByTestId(testId).press("Enter");
}
const median = (v: number[]) => [...v].sort((a, b) => a - b)[Math.floor(v.length / 2)]!;

for (const [method, worst, middle] of [["lineshapes", 0.001, 0.0002], ["heights", 0.06, 0.01]] as const) {
  test(`relaxation by ${method}: T2 as autoFit.tcl and modelExp.tcl`, async ({ page }) => {
    test.setTimeout(90_000);
    await page.goto("/?workspace=seriesFit");
    await expect(page.getByTestId("seriesfit-status")).toContainText("Fitted 12", { timeout: 30_000 });
    await page.getByTestId("seriesfit-toggle-run").click();
    await fill(page, "seriesfit-delays", "0.008 0.064 0.136 0.232 0.336 0.472 0.664 0.8");
    await fill(page, "seriesfit-planes", `${dir}/ft/test%03d.ft2`);
    await fill(page, "seriesfit-peaks", `${dir}/relax.master.tab`);
    await fill(page, "seriesfit-outdir", `${dir}/fit_${method}`);
    await page.getByTestId("seriesfit-method").selectOption(method);
    await page.getByTestId("seriesfit-run-series").click();
    await expect(page.getByTestId("seriesfit-status")).toContainText("Fitted 73 peaks (expDecay2p) by modelXY", { timeout: 60_000 });
    const cards = await page.evaluate(() => (window as unknown as W).spexSeriesFit!.cards());
    const byIndex = new Map(cards.map((c) => [c.index, c]));
    const off = REF.relaxT2msAndError.map(([i, t2]) => Math.abs(1000 / byIndex.get(i)!.rate / t2 - 1));
    expect(Math.max(...off)).toBeLessThan(worst);
    expect(median(off)).toBeLessThan(middle);
    if (method === "lineshapes") {
      const err = REF.relaxT2msAndError.map(([i, , e]) => (1000 * byIndex.get(i)!.rateErr) / byIndex.get(i)!.rate ** 2 / e);
      expect(median(err)).toBeGreaterThan(0.9);
      expect(median(err)).toBeLessThan(1.15);
    }
  });
}

test("IPAP: combined in the app, J = 93 Hz as ipap.tcl", async ({ page }) => {
  test.setTimeout(120_000);
  await page.goto("/?workspace=coupling");
  await expect(page.getByTestId("coupling-status")).toContainText("Paired 5", { timeout: 30_000 });
  await page.getByTestId("coupling-toggle-inputs").click();
  await fill(page, "coupling-in-phase", `${dir}/ipap/ip.ft2`);
  await fill(page, "coupling-anti-phase", `${dir}/ipap/ap.ft2`);
  await fill(page, "coupling-outdir", `${dir}/ipap`);
  await page.getByTestId("coupling-combine").click();
  await expect(page.getByTestId("coupling-sum")).toHaveValue(`${dir}/ipap/sum.ft2`, { timeout: 60_000 });
  await expect(page.getByTestId("coupling-status")).toContainText(/Paired \d{2,}/, { timeout: 90_000 });
  const pairs = await page.evaluate(() => (window as unknown as W).spexCoupling!.pairs());
  // The picker also finds weak truncation ripples, split by the same J.
  expect(pairs.length).toBeGreaterThan(70);
  expect(median(pairs.map((p) => p.jHz))).toBeCloseTo(93, 1);
  expect(pairs.filter((p) => Math.abs(p.jHz - 93) < 1).length / pairs.length).toBeGreaterThan(0.95);
  // Hundreds of rows once made each key take 2 s, so an export could go to a
  // half-typed path.
  const field = page.getByTestId("coupling-export-path");
  await field.fill("");
  const started = Date.now();
  await field.pressSequentially(`${dir}/ipap/rdc.tab`);
  expect(Date.now() - started).toBeLessThan(15_000);
  await page.getByTestId("coupling-export-btn").click();
  await expect(page.getByTestId("coupling-status")).toContainText(`Exported ${pairs.length} couplings`);
  expect(existsSync(path.join(out, "ipap/rdc.tab"))).toBe(true);
});

// Region centre in points of the 4096 × 2048 spectrum, as Hz and as ppm.
const cosyHz = (i: number, n: number, orig: number) => orig + (8992.806 / n) * (n - 1 - i);
const xHz = (i: number) => cosyHz(i, 4096, -767.2019);
const yHz = (i: number) => cosyHz(i, 2048, -765.0061);
const ppm = (hz: number) => (hz / 800.13).toFixed(5);

/** Fits the region around (x, y) and returns the settled result for it. */
async function fitCosy(page: Page, x: number, y: number, half: [number, number], held: boolean) {
  await fill(page, "coupling-acme-x", `${ppm(xHz(x - half[0]))} ${ppm(xHz(x + half[0]))}`);
  await fill(page, "coupling-acme-y", `${ppm(yHz(y - half[1]))} ${ppm(yHz(y + half[1] + 1))}`);
  const read = () => page.evaluate(() => (window as unknown as W).spexCoupling!.acme());
  let last = "";
  await expect
    .poll(
      async () => {
        const r = await read();
        const now = r && r.ampErr === 0 === held && Math.abs(r.signal.xPos - xHz(x)) < 45 && Math.abs(r.signal.yPos - yHz(y)) < 65 ? JSON.stringify(r.signal) : "";
        const settled = now !== "" && now === last;
        last = now;
        return settled;
      },
      { intervals: [600], timeout: 30_000 },
    )
    .toBe(true);
  return (await read())!.signal;
}

async function openCosy(page: Page, file: string) {
  await page.goto("/?workspace=coupling");
  await expect(page.getByTestId("coupling-status")).toContainText("Paired 5", { timeout: 30_000 });
  await page.getByTestId("coupling-tab-acme").click();
  await expect(page.getByTestId("coupling-status")).toContainText("J_active = 8.4", { timeout: 30_000 });
  await fill(page, "coupling-acme-spec", `${dir}/${file}`);
  await expect(page.getByTestId("coupling-status")).toContainText("choose X and Y");
}

test("COSY: the diagonal gives ACME's amplitude", async ({ page }) => {
  test.setTimeout(60_000);
  await openCosy(page, "diag.ft2");
  await page.getByTestId("coupling-acme-diagonal").check();
  for (const at of [9.18, 8.639]) {
    const point = (n: number, orig: number) => Math.round(n - 1 - ((at * 800.13 - orig) * n) / 8992.806);
    const { amp } = await fitCosy(page, point(4096, -767.2019), point(2048, -765.0061), [22.4, 13.4], false);
    expect(Math.abs(amp / REF.cosyDiagonalAmplitude - 1)).toBeLessThan(0.02);
  }
  await page.getByTestId("coupling-acme-use-amp").click();
  await expect(page.getByTestId("coupling-acme-diagonal")).not.toBeChecked();
  expect(Math.abs(Number(await page.getByTestId("coupling-acme-amp").inputValue()) / REF.cosyDiagonalAmplitude - 1)).toBeLessThan(0.02);
});

for (const held of [true, false]) {
  test(`COSY: active couplings of acme2D.com, amplitude ${held ? "held" : "fitted"}`, async ({ page }) => {
    test.setTimeout(120_000);
    await openCosy(page, "cosy.ft2");
    if (held) await fill(page, "coupling-acme-amp", String(REF.cosyDiagonalAmplitude));
    const off: Array<[string, number]> = [];
    for (const ref of REF.cosyActiveJ) {
      const s = await fitCosy(page, ref.x, ref.y, [20.4, 14.4], held);
      off.push([ref.ppm.join("/"), s.jActive - (held ? ref.jHeld : ref.jFree)]);
    }
    expect(off.filter(([, d]) => Math.abs(d) > (held ? 0.03 : 0.1))).toEqual([]);
  });
}

test("peak picking: the same peaks as nmrDraw", async ({ page }) => {
  await page.goto("/");
  for (const [name, file] of [["hsqc", "ft/test001.ft2"], ["ipapSum", "ipap/sum.ft2"], ["ipapDif", "ipap/dif.ft2"]] as const) {
    const ref = REF.nmrDrawPicks[name];
    const open = await page.request.post("/api/v1/spectra/open", { data: { path: `${dir}/${file}` } });
    const { id } = (await open.json()) as { id: string };
    const pick = await page.request.post(`/api/v1/spectra/${id}/peaks/pick`, { data: { hi: ref.level, pickNegative: false } });
    const table = (await pick.json()) as { vars: string[]; rows: number[][] };
    const [cx, cy] = [table.vars.indexOf("X_AXIS"), table.vars.indexOf("Y_AXIS")];
    expect(table.rows).toHaveLength(ref.peaks.length);
    for (const [px, py] of ref.peaks) {
      expect(table.rows.some((r) => Math.abs(r[cx]! - px) < 0.05 && Math.abs(r[cy]! - py) < 0.05), `${name} ${px} ${py}`).toBe(true);
    }
  }
});
