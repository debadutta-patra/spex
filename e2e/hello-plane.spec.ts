// Hello Plane smoke test: apps/web renders fixtures/golden/2d_real.ft2 through
// spex-server with WebGL2 and no WebGL or console errors.
import { expect, test } from "@playwright/test";

import manifest from "../fixtures/golden/manifest.json" with { type: "json" };

const fixture = manifest.fixtures["2d_real"];
const [ny, nx] = fixture.shape as [number, number];

test("renders the 2D golden plane with WebGL2", async ({ page }, testInfo) => {
  const problems: string[] = [];
  page.on("console", (msg) => {
    if (msg.type() === "error") {
      problems.push(`console: ${msg.text()}`);
    }
  });
  page.on("pageerror", (err) => problems.push(`pageerror: ${err.message}`));

  await page.goto("/");

  const canvas = page.getByTestId("spex-plane-canvas");
  await expect(canvas, "plane view finished loading").toHaveAttribute("data-state", /ready|error/, {
    timeout: 30_000,
  });
  const status = (await page.getByRole("status").textContent()) ?? "";
  expect(await canvas.getAttribute("data-state"), status).toBe("ready");
  await expect(canvas).toHaveAttribute("data-gl-errors", "0");
  await expect(page.getByRole("status")).toHaveText(`2d_real.ft2: HN ${nx} × N15 ${ny}`);

  const renderer = await page.evaluate(() => {
    const gl = document.createElement("canvas").getContext("webgl2");
    const ext = gl?.getExtension("WEBGL_debug_renderer_info");
    return ext && gl ? String(gl.getParameter(ext.UNMASKED_RENDERER_WEBGL)) : "unknown";
  });
  testInfo.annotations.push({ type: "webgl-renderer", description: renderer });

  // Hover the strongest peak (G12 at point x=32, y=16). Point 0 is the left of
  // X and the bottom of Y (high ppm), so the readout must show ~10.45 / ~126.7 ppm.
  const box = await canvas.boundingBox();
  if (!box) {
    throw new Error("canvas has no layout box");
  }
  await page.mouse.move(box.x + box.width * ((32 + 0.5) / nx), box.y + box.height * (1 - (16 + 0.5) / ny));
  await expect(page.getByTestId("spex-cursor-readout")).toHaveText(/^HN: 10\.4\d\d ppm \| N15: 126\.\d\d ppm \| Int: \d\.\d\de\+\d$/);
  await page.mouse.move(0, 0);

  await expect(canvas).toHaveScreenshot("hello-plane.png");
  expect(problems).toEqual([]);
});
