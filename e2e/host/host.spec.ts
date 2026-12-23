// <SpexViewer /> inside another application (docs/specs/EMBED_VIEWER.md §5):
// what the application gets, what its page keeps, and what separates its users.
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { expect, type Locator, type Page, test } from "@playwright/test";

import { startHost, type User } from "./backend";

const here = import.meta.dirname;
const root = path.join(here, "../..");
const golden = path.join(root, "fixtures/golden");
const exe = process.platform === "win32" ? ".exe" : "";
const program = path.join(process.env.CARGO_TARGET_DIR ?? path.join(root, "target"), "debug", `spex-server${exe}`);
const nmrbase = process.env.SPEX_NMRPIPE === "1" ? process.env.SPEX_NMRBASE : undefined;

const folders = mkdtempSync(path.join(tmpdir(), "spex-host-"));
/** One user for each level a server can have. */
const users: Record<string, User> = Object.fromEntries(
  (["view", "edit", "full"] as const).map((access) => {
    const folder = path.join(folders, access);
    mkdirSync(folder);
    for (const [from, to] of [
      ["2d_real.ft2", "hsqc.ft2"],
      ["2d_overlay_shift.ft2", "shifted.ft2"],
      ["2d_hypercomplex.fid", "raw.fid"],
      ["peaks.tab", `only-${access}.tab`],
    ] as const) {
      copyFileSync(path.join(golden, from), path.join(folder, to));
    }
    writeFileSync(path.join(folder, "nmrproc.com"), readFileSync(path.join(golden, "nmrproc.com"), "utf8").replace("2d_hypercomplex.fid", "raw.fid"));
    return [access, { password: `password of ${access}`, folder, access, ...(nmrbase ? { nmrbase } : {}) }];
  }),
);

let host: Awaited<ReturnType<typeof startHost>>;

test.beforeAll(async () => {
  host = await startHost({ program, pages: path.join(here, "dist"), users });
});
test.afterAll(async () => {
  await host?.stop();
  rmSync(folders, { recursive: true, force: true });
});

/** What the browser complained about: errors, and what the page's policy blocked. */
let complaints: string[];
test.beforeEach(({ page }) => {
  complaints = [];
  page.on("console", (m) => m.type() === "error" && complaints.push(m.text()));
  page.on("pageerror", (e) => complaints.push(String(e)));
});

async function open(page: Page, user: string, at = "/") {
  await page.goto(host.url + at);
  await page.getByLabel("User").fill(user);
  await page.getByLabel("Password").fill(users[user]!.password);
  await page.getByRole("button", { name: "Log in" }).click();
  await ready(page.getByTestId("left"));
}

const canvas = (viewer: Locator) => viewer.getByTestId("spex-plane-canvas");
/** What lies on top of the canvas and takes the pointer. */
const plot = (viewer: Locator) => viewer.getByTestId("spex-hud-canvas");
const ready = (viewer: Locator) => expect(canvas(viewer)).toHaveAttribute("data-state", "ready", { timeout: 30_000 });

/** Counts the pixels of a screenshot that have a colour, or that differ from those of a second one. */
function pixels(page: Page, png: Buffer, other?: Buffer): Promise<number> {
  return page.evaluate(
    async (files) => {
      const [a, b] = await Promise.all(
        files.map(async (data) => {
          const bytes = Uint8Array.from(atob(data), (c) => c.charCodeAt(0));
          const image = await createImageBitmap(new Blob([bytes], { type: "image/png" }));
          const ctx = new OffscreenCanvas(image.width, image.height).getContext("2d")!;
          ctx.drawImage(image, 0, 0);
          return ctx.getImageData(0, 0, image.width, image.height);
        }),
      );
      if (b && (a!.width !== b.width || a!.height !== b.height)) {
        return Infinity;
      }
      let n = 0;
      for (let i = 0; i < a!.data.length; i += 4) {
        const [red, green, blue] = a!.data.subarray(i, i + 3);
        if (b) {
          // Renderers round differently from one drawing to the next, by a step or two of 255.
          n += [red!, green!, blue!].some((v, k) => Math.abs(v - b.data[i + k]!) > 4) ? 1 : 0;
        } else {
          n += Math.max(red!, green!, blue!) - Math.min(red!, green!, blue!) > 100 ? 1 : 0;
        }
      }
      return n;
    },
    [png, ...(other ? [other] : [])].map((file) => file.toString("base64")),
  );
}

async function menu(viewer: Locator, name: string, item: RegExp) {
  await viewer.getByRole("menubar", { name: "Menu bar" }).getByRole("menuitem", { name, exact: true }).click();
  return viewer.getByRole("menu", { name }).locator("[role^=menuitem]").filter({ hasText: item });
}

test.describe("the component", () => {
  test("draws a spectrum, and another one when `file` changes", async ({ page }) => {
    await open(page, "edit");
    const viewer = page.getByTestId("left");
    await expect(viewer.getByRole("status")).toHaveText("hsqc.ft2: HN 128 × N15 64");
    // The contours; the frame around them is grey.
    expect(await pixels(page, await canvas(viewer).screenshot())).toBeGreaterThan(200);

    const before = await canvas(viewer).screenshot();
    await page.getByLabel("Spectrum", { exact: true }).selectOption("shifted.ft2");
    await expect(viewer.getByRole("status")).toHaveText(/^shifted\.ft2/);
    await expect.poll(async () => (await canvas(viewer).screenshot()).equals(before)).toBe(false);
    expect(complaints).toEqual([]);
  });

  test("loads its WebAssembly under the host's content security policy", async ({ page }) => {
    await open(page, "edit");
    const wasm = page.waitForResponse((r) => new URL(r.url()).pathname.endsWith(".wasm"));
    const viewer = page.getByTestId("left");
    await (await menu(viewer, "Proc", /Phasing row/)).click();
    expect((await wasm).status()).toBe(200);
    // Its search needs the module.
    await viewer.getByRole("button", { name: "Auto", exact: true }).click();
    await expect(viewer.getByTestId("spex-autophase-result")).toBeVisible();
    expect(complaints).toEqual([]);
  });

  test("looks the same as on a page without any style sheet", async ({ page }) => {
    /** Every workspace, on one page. */
    const shots = async (at: string) => {
      const taken = new Map<string, Buffer>();
      await open(page, "edit", at);
      const viewer = page.getByTestId("left");
      const shoot = async (name: string) => {
        await page.mouse.move(0, 0);
        await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
        // Two frames: the canvases follow the layout.
        await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));
        await page.waitForTimeout(150);
        taken.set(name, await viewer.screenshot({ path: test.info().outputPath(`${name}${at.replace("/", "-")}.png`) }));
      };
      await (await menu(viewer, "File", /Open…/)).click();
      await expect(viewer.getByRole("dialog")).toBeVisible();
      await shoot("open");
      await page.keyboard.press("Escape");
      await (await menu(viewer, "Proc", /Phasing row/)).click();
      await (await menu(viewer, "Peak", /Peak detection/)).click();
      await expect(viewer.getByTestId("spex-peaks-panel")).toBeVisible();
      await expect(viewer.getByRole("button", { name: "Auto", exact: true })).toBeEnabled();
      await shoot("nmrDraw");
      for (const workspace of ["overlay", "strips", "plotTab", "seriesFit", "coupling", "imageStack"]) {
        await viewer.locator(`[data-workspace=${workspace}]`).click();
        await expect(viewer.locator(`[data-workspace=${workspace}]`)).toHaveAttribute("aria-pressed", "true");
        await shoot(workspace);
      }
      return taken;
    };
    const plain = await shots("/plain.html");
    const host = await shots("/");
    for (const [name, shot] of host) {
      expect.soft(await pixels(page, shot, plain.get(name)), name).toBe(0);
    }
  });

  test("leaves the title, the focus and the keys of the page to the host", async ({ page }) => {
    await open(page, "edit");
    const viewer = page.getByTestId("left");
    await expect(page).toHaveTitle("Lab notebook");

    // The pointer is over the plot while the user types in the host's field.
    await page.getByLabel("Search").click();
    await plot(viewer).hover();
    await page.keyboard.type("hvd+2");
    await expect(page.getByLabel("Search")).toHaveValue("hvd+2");
    await expect(viewer.locator("[data-last-command]")).toHaveCount(0);
    await expect(page.getByLabel("Search")).toBeFocused();

    // Once the viewer has the keyboard, the same key is its own.
    await page.getByRole("button", { name: "To the spectrum" }).click();
    await plot(viewer).hover();
    await page.keyboard.press("h");
    await expect(viewer.locator("[data-last-command]")).toHaveCount(1);
    await expect(page.getByLabel("Search")).toHaveValue("hvd+2");

    // Nothing of the page's own look has changed.
    const button = page.getByRole("button", { name: "Notes" });
    await expect(button).toHaveCSS("text-transform", "uppercase");
    await expect(button).toHaveCSS("font-family", /Georgia/);
    await expect(page.locator("body")).toHaveCSS("background-color", "rgb(255, 255, 255)");
  });

  test("two of them work side by side", async ({ page }) => {
    await open(page, "edit");
    await page.getByRole("button", { name: "Two spectra" }).click();
    const [left, right] = [page.getByTestId("left"), page.getByTestId("right")];
    await Promise.all([ready(left), ready(right)]);
    await expect(left.getByRole("status")).toHaveText(/^hsqc\.ft2/);
    await expect(right.getByRole("status")).toHaveText(/^shifted\.ft2/);
    // The right one offers only the spectrum workspace, so it has no switcher.
    await expect(left.getByTestId("spex-workspace-nav")).toBeVisible();
    await expect(right.getByTestId("spex-workspace-nav")).toHaveCount(0);

    await plot(right).click();
    await page.keyboard.press("h");
    await expect(right.locator("[data-last-command]")).toHaveCount(1);
    await expect(left.locator("[data-last-command]")).toHaveCount(0);
    expect(complaints).toEqual([]);
  });

  test("follows the system's theme where the host asks for it, and the user's elsewhere", async ({ page }) => {
    await page.emulateMedia({ colorScheme: "light" });
    await open(page, "edit");
    await page.getByRole("button", { name: "Two spectra" }).click();
    const [left, right] = [page.getByTestId("left"), page.getByTestId("right")];
    await ready(right);
    const theme = (viewer: Locator) => viewer.locator("[data-spex-root]");
    await expect(theme(left)).toHaveAttribute("data-theme", "dark");
    await expect(theme(right)).toHaveAttribute("data-theme", "light");
    await expect(theme(right)).toHaveCSS("background-color", "rgb(255, 255, 255)");
    // The host decided, so its viewer has no menu item for it.
    await expect(await menu(right, "Draw", /Contours/)).toBeVisible();
    await expect(right.getByText("Light theme")).toHaveCount(0);
    await page.keyboard.press("Escape");

    const light = await canvas(right).screenshot();
    await page.emulateMedia({ colorScheme: "dark" });
    await expect(theme(right)).toHaveAttribute("data-theme", "dark");
    await expect.poll(async () => (await canvas(right).screenshot()).equals(light)).toBe(false);

    await (await menu(left, "Draw", /Light theme/)).click();
    await expect(theme(left)).toHaveAttribute("data-theme", "light");
    await expect(theme(right)).toHaveAttribute("data-theme", "dark");
    expect(complaints).toEqual([]);
  });

  test("keeps unsaved peaks while the host shows another page", async ({ page }) => {
    await open(page, "edit");
    const viewer = page.getByTestId("left");
    await (await menu(viewer, "Peak", /Peak detection/)).click();
    const panel = viewer.getByTestId("spex-peaks-panel");
    await panel.getByRole("button", { name: "Pick", exact: true }).click();
    await expect(panel.locator("[data-peak-row]")).toHaveCount(3);
    await expect(page.getByLabel("Unsaved work")).toHaveText(/peak/i);

    await page.getByRole("button", { name: "Notes" }).click();
    await expect(viewer).toHaveCount(0);
    await page.getByRole("button", { name: "Spectra", exact: true }).click();
    await ready(viewer);
    if (!(await panel.isVisible())) {
      await (await menu(viewer, "Peak", /Peak detection/)).click();
    }
    await expect(panel.locator("[data-peak-row]")).toHaveCount(3);
  });

  test("keeps the zoom while the host shows another page", async ({ page }) => {
    await open(page, "edit");
    const viewer = page.getByTestId("left");
    const full = await canvas(viewer).screenshot();
    await plot(viewer).hover({ position: { x: 300, y: 200 } });
    await page.keyboard.down("Control");
    await page.mouse.wheel(0, -400);
    await page.keyboard.up("Control");
    // Away from the plot: no cursor in the pictures.
    await page.getByLabel("Search").hover();
    await expect.poll(async () => pixels(page, await canvas(viewer).screenshot(), full)).toBeGreaterThan(200);
    const zoomed = await canvas(viewer).screenshot();

    await page.getByRole("button", { name: "Notes" }).click();
    await expect(viewer).toHaveCount(0);
    await page.getByRole("button", { name: "Spectra", exact: true }).click();
    await ready(viewer);
    await page.getByLabel("Search").hover();
    await expect.poll(async () => pixels(page, await canvas(viewer).screenshot(), zoomed)).toBe(0);
    expect(complaints).toEqual([]);
  });
});

test.describe("the users", () => {
  /** A call to spex as the page of `user` makes it. */
  async function as(user: string) {
    const login = await fetch(`${host.url}/login`, { method: "POST", body: JSON.stringify({ user, password: users[user]!.password }) });
    const { session } = (await login.json()) as { session: string };
    const headers = { Authorization: `Bearer ${session}`, "Content-Type": "application/json" };
    return {
      headers,
      call: async (method: string, route: string, body?: unknown) =>
        (await fetch(`${host.url}/api/spex/api/v1${route}`, { method, headers, ...(body ? { body: JSON.stringify(body) } : {}) })).status,
    };
  }
  const table = { path: "new.tab", table: { columns: [], rows: [] } };

  test("without a login there is nothing", async () => {
    for (const route of ["/api/spex/api/v1/health", "/api/spex/api/v1/jobs", "/ticket"]) {
      expect((await fetch(host.url + route, { method: route === "/ticket" ? "POST" : "GET" })).status, route).toBe(401);
    }
    const { headers } = await as("edit");
    const foreign = await fetch(`${host.url}/api/spex/api/v1/jobs`, { headers: { ...headers, Origin: "https://example.org" } });
    expect(foreign.status).toBe(403);
  });

  test("nobody reaches another user's files", async () => {
    const { call } = await as("edit");
    const theirs = path.join(folders, "view", "only-view.tab");
    expect(existsSync(theirs)).toBe(true);
    const read = (file: string) => call("GET", `/files/tab?path=${encodeURIComponent(file)}`);
    expect(await read("only-edit.tab")).toBe(200);
    for (const file of [theirs, "../view/only-view.tab", "only-view.tab"]) {
      expect([403, 404], file).toContain(await read(file));
    }
    expect([403, 404]).toContain(await call("POST", "/spectra/open", { path: "../view/hsqc.ft2" }));
    expect(await call("POST", "/spectra/open", { path: "hsqc.ft2" })).toBe(200);
  });

  test("a user's server answers only to the host", async () => {
    const [mine, theirs] = [await host.spexOf("edit"), await host.spexOf("view")];
    const ask = async (headers: Record<string, string>) => (await fetch(`${theirs.url}/api/v1/jobs`, { headers })).status;
    expect(await ask({})).toBe(401);
    expect(await ask({ Authorization: `Bearer ${mine.token}` })).toBe(401);
    expect(await ask({ Authorization: `Bearer ${theirs.token}` })).toBe(200);
  });

  test("the event stream needs a ticket, good for one connection", async ({ page }) => {
    await page.goto(host.url);
    const { headers } = await as("edit");
    const { ticket } = (await (await fetch(`${host.url}/ticket`, { method: "POST", headers })).json()) as { ticket: string };
    const connect = (query: string) =>
      page.evaluate(
        (url) =>
          new Promise<string>((resolve) => {
            const ws = new WebSocket(url);
            ws.onopen = () => resolve("open");
            ws.onerror = () => resolve("refused");
          }),
        `${host.url.replace("http", "ws")}/api/spex/api/v1/ws${query}`,
      );
    expect(await connect("")).toBe("refused");
    expect(await connect("?ticket=guess")).toBe("refused");
    expect(await connect(`?ticket=${ticket}`)).toBe("open");
    expect(await connect(`?ticket=${ticket}`)).toBe("refused");
  });

  test("the level of a server decides what is possible", async () => {
    const job = { text: "#!/bin/csh\necho hello\n" };
    const [view, edit] = [await as("view"), await as("edit")];
    expect(await view.call("POST", "/spectra/open", { path: "hsqc.ft2" })).toBe(200);
    expect(await view.call("PUT", "/files/tab", table)).toBe(403);
    expect(await view.call("POST", "/jobs", job)).toBe(403);
    expect(await edit.call("POST", "/jobs", job)).toBe(403);
    expect(existsSync(path.join(users.view!.folder, "new.tab"))).toBe(false);
  });

  test("the viewer greys out what the server refuses, and says why", async ({ page }) => {
    await open(page, "view");
    const viewer = page.getByTestId("left");
    const write = await menu(viewer, "File", /Write/);
    await expect(write).toBeDisabled();
    await expect(write).toHaveAttribute("title", /for viewing/);
    await page.keyboard.press("Escape");
    const run = await menu(viewer, "Proc", /Execute script/);
    await expect(run).toBeDisabled();
    await expect(run).toHaveAttribute("title", /runs no processing jobs/);
  });

  test("a job runs, its log arrives, and it does not see the token", async ({ page }) => {
    test.skip(!nmrbase, "needs SPEX_NMRPIPE=1");
    const script = readFileSync(path.join(users.full!.folder, "nmrproc.com"), "utf8");
    writeFileSync(path.join(users.full!.folder, "nmrproc.com"), `${script}\necho "token: $?SPEX_TOKEN"\n`);
    await open(page, "full");
    await page.getByLabel("Spectrum", { exact: true }).selectOption("raw.fid");
    const viewer = page.getByTestId("left");
    await expect(viewer.getByRole("button", { name: "Execute Script" })).toBeEnabled();
    await viewer.getByRole("button", { name: "Execute Script" }).click();
    await expect(viewer.getByText(/token: 0/).first()).toBeAttached({ timeout: 30_000 });
    await expect.poll(() => existsSync(path.join(users.full!.folder, "2d_processed.ft2"))).toBe(true);
  });
});
