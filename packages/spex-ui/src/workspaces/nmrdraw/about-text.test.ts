import { describe, expect, it } from "vitest";

import { aboutText } from "./about-text";

const web = { version: "1.0.0", commit: "", serverVersion: "1.0.0", system: null, browser: "Firefox/140", graphics: "Mesa" };
const system = { system: "Ubuntu 24.04, x86_64", webView: "2.48", appImage: false, nmrPipe: "nmrbin.linux239_64" };

describe("aboutText", () => {
  it("names the browser of the web app", () => {
    expect(aboutText(web)).toBe("spex 1.0.0, web app\nBrowser: Firefox/140\nGraphics: Mesa");
  });

  it("names the commit after the version, which the server's is compared without", () => {
    expect(aboutText({ ...web, commit: "a406a3c with changes" })).toBe(
      "spex 1.0.0 (a406a3c with changes), web app\nBrowser: Firefox/140\nGraphics: Mesa",
    );
  });

  it("names the computer of the desktop app, and how it was installed", () => {
    expect(aboutText({ ...web, system })).toBe(
      "spex 1.0.0, desktop app\nSystem: Ubuntu 24.04, x86_64\nWeb view: 2.48\nNMRPipe: nmrbin.linux239_64\nGraphics: Mesa",
    );
    expect(aboutText({ ...web, system: { ...system, appImage: true } })).toMatch(/^spex 1.0.0, desktop app \(AppImage\)\n/);
  });

  it("names the server only when it is another version or does not answer", () => {
    expect(aboutText({ ...web, serverVersion: "1.1.0" })).toContain("\nServer: spex 1.1.0\n");
    expect(aboutText({ ...web, serverVersion: null })).toContain("\nServer: no answer\n");
  });

  it("says why the computer is not known", () => {
    expect(aboutText({ ...web, system: { problem: "broken" } })).toBe(
      "spex 1.0.0, desktop app\nSystem: unknown (broken)\nBrowser: Firefox/140\nGraphics: Mesa",
    );
  });
});
