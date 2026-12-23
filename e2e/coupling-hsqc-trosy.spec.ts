// Couplings and RDCs from HSQC and TROSY spectra of two samples (made up,
// fixtures/golden/generate_p3_coupling.py), named by a peak table that is
// referenced 1 ppm off. V31 has a decoy beside its aligned TROSY peak.
import { readFileSync, rmSync } from "node:fs";
import path from "node:path";

import { expect, type Page, test } from "@playwright/test";

const TRUTH = { G12: [91.8, 11.2], A18: [93.1, -6.4], L24: [92.4, 8.9], V31: [93.6, 14.5], K40: [91.2, -9.1] } as const;

async function fill(page: Page, testId: string, value: string) {
  await page.getByTestId(testId).fill(value);
  await page.getByTestId(testId).press("Enter");
}
const number = async (page: Page, testId: string) => Number(await page.getByTestId(testId).textContent());

async function open(page: Page) {
  await page.goto("/?workspace=coupling");
  // The first tab is done with its start files; a production build has none.
  await expect(page.getByTestId("coupling-status")).toContainText(/Paired 5|Choose the sum and difference/, { timeout: 10_000 });
  await page.getByTestId("coupling-tab-hsqctrosy").click();
  await expect(page.getByTestId("hsqctrosy-view")).toBeVisible();
}

test("measures RDCs, flags a doubtful match, takes a partner by hand and exports", async ({ page }) => {
  const table = `ipap/_e2e_hsqctrosy_${process.pid}.tab`;
  const file = path.join(process.cwd(), "fixtures/golden", table);
  try {
    await open(page);
    await fill(page, "hsqctrosy-isoHsqc", "ipap/hsqc_iso.ft2");
    await fill(page, "hsqctrosy-isoTrosy", "ipap/trosy_iso.ft2");
    await fill(page, "hsqctrosy-alnHsqc", "ipap/hsqc_aln.ft2");
    await fill(page, "hsqctrosy-alnTrosy", "ipap/trosy_aln.ft2");
    await fill(page, "hsqctrosy-assigned", "ipap/hsqc_assigned.tab");
    await page.getByTestId("hsqctrosy-load").click();
    await expect(page.getByTestId("coupling-status")).toContainText("5 RDCs; 1 uncertain", { timeout: 10_000 });

    for (const [name, [j, d]] of Object.entries(TRUTH)) {
      expect(Math.abs((await number(page, `hsqctrosy-j-${name}`)) - j), `${name} J`).toBeLessThan(1);
      expect(await page.getByTestId(`hsqctrosy-row-${name}`).getAttribute("data-uncertain")).toBe(String(name === "V31"));
      if (name !== "V31") {
        expect(Math.abs((await number(page, `hsqctrosy-rdc-${name}`)) - d), `${name} RDC`).toBeLessThan(1.5);
      }
    }

    // The two candidates of V31 give two RDCs, one of them right.
    const partner = page.getByTestId("hsqctrosy-aligned-trosy-V31");
    const values = await partner.locator("option").evaluateAll((all) => all.map((o) => (o as HTMLOptionElement).value).filter(Boolean));
    expect(values.length).toBeGreaterThanOrEqual(2);
    const rdcs: number[] = [];
    for (const value of values) {
      await partner.selectOption(value);
      rdcs.push(await number(page, "hsqctrosy-rdc-V31"));
    }
    const best = rdcs.reduce((b, v, i) => (Math.abs(v - TRUTH.V31[1]) < Math.abs(rdcs[b]! - TRUTH.V31[1]) ? i : b), 0);
    expect(Math.abs(rdcs[best]! - TRUTH.V31[1])).toBeLessThan(2.5);
    await partner.selectOption(values[best]!);
    await expect(page.getByTestId("hsqctrosy-row-V31")).toHaveAttribute("data-uncertain", "false");

    // The picture shows both spectra, near one residue too.
    const coloured = () =>
      page.getByTestId("hsqctrosy-canvas").evaluate((el) => {
        const c = el as HTMLCanvasElement;
        const d = c.getContext("2d")!.getImageData(0, 0, c.width, c.height).data;
        let [red, blue] = [0, 0];
        for (let i = 0; i < d.length; i += 4) {
          if (d[i]! > 150 && d[i + 2]! < 120) red++;
          if (d[i + 2]! > 150 && d[i]! < 120) blue++;
        }
        return Math.min(red, blue);
      });
    const all = await coloured();
    expect(all).toBeGreaterThan(20);
    await page.getByTestId("hsqctrosy-shown").selectOption("aligned");
    await page.getByRole("button", { name: /^G12/ }).click();
    await expect.poll(coloured).toBeGreaterThan(all);

    // Another tab and back keeps the work.
    await page.getByTestId("coupling-tab-ipap").click();
    await expect(page.getByTestId("hsqctrosy-view")).toBeHidden();
    await page.getByTestId("coupling-tab-hsqctrosy").click();
    await fill(page, "hsqctrosy-export-path", table);
    await page.getByTestId("hsqctrosy-export").click();
    await expect(page.getByTestId("coupling-status")).toContainText("Exported 5 residues");
    const lines = readFileSync(file, "utf8").split("\n");
    const vars = lines.find((l) => l.startsWith("VARS"))!.trim().split(/\s+/).slice(1);
    const g12 = lines.find((l) => /\bG12\b/.test(l))!.trim().split(/\s+/);
    expect(Math.abs(Number(g12[vars.indexOf("RDC")]) - 11.2)).toBeLessThan(1.5);
  } finally {
    rmSync(file, { force: true });
  }
});

test("measures J alone, and says what is missing", async ({ page }) => {
  await open(page);
  await page.getByTestId("hsqctrosy-load").click();
  await expect(page.getByTestId("coupling-status")).toContainText("Error: Choose the HSQC and TROSY");
  await fill(page, "hsqctrosy-isoHsqc", "ipap/hsqc_iso.ft2");
  await fill(page, "hsqctrosy-isoTrosy", "ipap/trosy_iso.ft2");
  await fill(page, "hsqctrosy-alnHsqc", "ipap/hsqc_aln.ft2");
  await page.getByTestId("hsqctrosy-load").click();
  await expect(page.getByTestId("coupling-status")).toContainText("RDCs need both spectra");
  await fill(page, "hsqctrosy-alnHsqc", "");
  await page.getByTestId("hsqctrosy-load").click();
  await expect(page.getByTestId("coupling-status")).toContainText("5 couplings; median J 92", { timeout: 10_000 });
  await expect(page.getByTestId("hsqctrosy-table")).not.toContainText("RDC");
});
