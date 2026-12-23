// See run.mjs, which builds what these tests need. Each worker starts a host
// and its spex-servers for itself, on ports the system chooses.
import { defineConfig } from "@playwright/test";

import { backend, WEBGL_FLAGS } from "../webgl";

export default defineConfig({
  testDir: ".",
  outputDir: "../../test-results/host",
  forbidOnly: !!process.env.CI,
  fullyParallel: true,
  workers: process.env.CI ? 2 : 4,
  timeout: 45_000,
  reporter: process.env.CI ? [["list"], ["html", { open: "never", outputFolder: "../../playwright-report/host" }]] : "list",
  use: {
    actionTimeout: 10_000,
    viewport: { width: 1400, height: 900 },
    deviceScaleFactor: 1,
    // The host's page is a light one.
    colorScheme: "light",
    trace: "retain-on-failure",
    launchOptions: { args: [...WEBGL_FLAGS[backend]] },
  },
});
