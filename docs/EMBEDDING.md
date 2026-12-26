# Embedding spex in a web application

A React application with a backend of its own can show spex on one of its pages. It needs three things:

1. the package **`@spex/viewer`**, which has the interface as one component, `<SpexViewer />`;
2. the program **`spex-server`** of the same version, one for each user, which reads the spectra;
3. a route of its own backend that checks the user's login and passes requests on to that user's server.

A complete small example is in [`e2e/host/`](../e2e/host): a page, a login and the backend in between. It is built from the package alone and tested on every change. Why things are as they are is in [`specs/EMBED_VIEWER.md`](specs/EMBED_VIEWER.md).

---

## 1. Install

The package is not in the npm registry. Each [release](https://github.com/debadutta-patra/spex/releases) has it as a file, from 0.1.0 on:

```bash
npm install https://github.com/debadutta-patra/spex/releases/download/v<version>/spex-viewer-<version>.tgz
```

For a newer state than the last release, build it from a checkout. That needs Rust, pnpm and `wasm-bindgen-cli`, and writes `packages/spex-viewer/dist/spex-viewer-<version>.tgz`:

```bash
pnpm install && pnpm build:wasm && pnpm build:viewer
```

`react` and `react-dom` 19 come from your application. A host's build grows by about 0.3 MB of JavaScript and 0.3 MB of WebAssembly (compressed).

There are no ready-made downloads of `spex-server`. Build it from the tag of the same version:

```bash
cargo build --release --locked -p spex-server -p spex-conv   # target/release/spex-server and spex-nus
```

Keep the two programs in one folder: jobs use `spex-nus`.

---

## 2. The component

```tsx
// Spectrum.tsx
import { createSpexStore, SpexViewer } from "@spex/viewer";
import { HttpDataProvider } from "@spex/viewer/http";

const provider = new HttpDataProvider({
  baseUrl: "/api/spex",
  headers: () => ({ Authorization: `Bearer ${currentLogin()}` }),
  webSocketUrl: async (url) => `${url}?ticket=${await fetchTicket()}`,
});
const store = createSpexStore();

export default function Spectrum({ file }: { file: string }) {
  return (
    <div style={{ height: "80vh" }}>
      <SpexViewer provider={provider} store={store} file={file} workspaces={["nmrDraw", "overlay", "strips"]} />
    </div>
  );
}
```

```tsx
// Loaded when a page first shows it.
const Spectrum = lazy(() => import("./Spectrum"));
```

**The element around it needs a height.** The viewer fills it.

| Prop | Meaning | Default |
| :--- | :--- | :--- |
| `provider` | How spex reaches its server (below). Create it once, outside the component. | required |
| `file` | The spectrum to show, relative to the server's first data root. A new value opens that file. | none |
| `workspaces` | What the user can reach, in this order: `nmrDraw`, `overlay`, `strips`, `plotTab`, `seriesFit`, `coupling`, `imageStack`, `conversion`. With one there is no switcher. | all |
| `initialWorkspace` | The first one shown. | first of `workspaces` |
| `hiddenCommands` | Menu commands to leave out, with their keys. | none |
| `initialTable`, `initialConversionDir` | What the Table and Series workspaces, and the conversion, open first. | none |
| `store` | From `createSpexStore()`; see "Unsaved work". | one per mount |
| `onFileChange`, `onWorkspaceChange` | What is shown now, for your address bar or breadcrumbs. | |
| `onUnsavedChange` | What closing the viewer would lose, in words, each time that changes. | |
| `confirmUnload` | Whether closing or reloading the page asks while work is unsaved. | `true` |
| `documentTitle`, `appName` | Whether spex sets the page's title, and the name it uses there and in questions. | `false`, `"spex"` |
| `theme` | `"dark"`, `"light"`, or `"auto"` for the system's setting. Without it spex starts dark and has a menu item, Draw ▸ Light theme. Spectra are drawn on the same background until the user changes that (Draw ▸ Light canvas). | the user's choice |
| `className`, `style` | For the root element. | |

A `ref` gives `openFile(path)`, `showWorkspace(id)`, `unsavedWork()` and `focus()`.

`workspaces` and `hiddenCommands` only tidy the interface. What a user may do is decided by the server (§3).

**`HttpDataProvider`** takes:

| Option | Meaning |
| :--- | :--- |
| `baseUrl` | Where your backend answers for spex, such as `/api/spex`. `/api/v1/…` is added. |
| `headers` | Sent with every request. A function, which may be `async`, is asked each time, so a renewed login is used. |
| `webSocketUrl` | Gives the address of the event stream before each connection. A browser sends no extra headers with a WebSocket: add a short-lived ticket here. Not needed if your login is a cookie. |
| `fetch`, `webSocket` | Your own functions instead of the browser's. |

**Unsaved work.** Peaks, scripts and tables that are not saved, and running jobs, belong to the store. Without a `store` they are gone when the component goes. Create one outside the component to keep them while the user is on another page, and use `onUnsavedChange` for your own "leave this page?" question. `persistSpexStore(store, localStorage, key)` also remembers recent files, panel sizes, the theme, the canvas background, the contour colours and the key map between visits; put the user into `key`.

**One login, one store and one provider.** They hold file names, open spectra and unsaved work. Load the page again, or create new ones, when another user logs in.

**On your page.** The viewer brings its own look, dark or light (`theme`), and undoes what a CSS reset does to plain elements inside it; class rules of yours that match its elements still apply. Its windows stay inside its element. It takes keys only while it has the focus, and pointing at the plot gives it the focus only when nothing else on the page has it. The wheel over a plot belongs to the plot, as on a map. Several viewers can share a page and a provider, each with its own store; a browser allows about 16 plots at a time.

### The WebAssembly file

The package loads `spex_dsp_bg.wasm` from beside its JavaScript.

| Your bundler | What to do |
| :--- | :--- |
| Vite 8 | nothing |
| Vite 6 | the lines below; without them its development server answers with a web page instead of the file |
| Others, or the file elsewhere | Serve `@spex/viewer/spex_dsp_bg.wasm` yourself and call `setWasmUrl(url)` once, before the first viewer |

```ts
import { setWasmUrl } from "@spex/viewer";
import wasmUrl from "@spex/viewer/spex_dsp_bg.wasm?url"; // Vite: the address of the file

setWasmUrl(wasmUrl);
```

### Content security policy

```text
script-src 'self' 'wasm-unsafe-eval'; connect-src 'self'; img-src 'self' data: blob:; style-src 'self' 'unsafe-inline'
```

`'unsafe-inline'` is for styles only: spex and its script editor add small `<style>` elements. Add your API's origin to `connect-src`, for `https:` and `wss:`, if it is not the page's own.

---

## 3. The server

**`spex-server` does not know your users.** Whoever may send it a request can read, and depending on its settings write and run, everything it can. Your backend has to decide who that is.

```text
browser ── your login ──► your backend ── adds SPEX_TOKEN, drops Origin ──► spex-server of this user ──► this user's folders
           /api/spex/*                                                      127.0.0.1:port or container
```

### One server for each user

All clients of one server share its files, its jobs and its event stream. Start one per user (or per project whose members may see everything of each other's), when it is first needed:

| Variable | Set it to |
| :--- | :--- |
| `SPEX_DATA_ROOT` | the user's folders, separated like `PATH`. No request reaches a file outside them, links included. |
| `SPEX_ADDR` | `127.0.0.1:0`. The system chooses a port; the server prints `listening on http://127.0.0.1:<port>`. |
| `SPEX_TOKEN` | a new random secret, 16 characters or more. Every request except `GET /api/v1/health` then needs `Authorization: Bearer <secret>`. |
| `SPEX_ACCESS` | how far the user may go; see below. |
| `SPEX_NMRBASE` | the NMRPipe folder, for `full` only. |

Give it only the environment it needs, not your backend's own secrets. Every job adds its output to `spex-jobs.log` in the folder it works in. Stop the server with `SIGTERM`, which also ends its jobs; `GET /api/v1/jobs` shows whether any are running.

| `SPEX_ACCESS` | The user can | What separates users |
| :--- | :--- | :--- |
| `view` | open and look at spectra, tables and scripts; pick peaks and fit without saving | the data roots |
| `edit` | also save tables, scripts, calibrations, extracted planes and projections | the data roots |
| `full` (default) | also convert, process and run scripts | **only the operating system** |

> **`full` lets a user run any program.** A processing script is a C shell script, and spex does not confine it: it runs with the rights of the server's account and can read whatever that account can, outside the data roots too, and reach every port on the machine. Offer `full` only if each server has a container or an account of its own that sees this user's folders, NMRPipe read-only, and no other user's server. The token is not in a script's environment, but a script with the server's rights could still find it, so it must not protect anything else.

Start with `edit` unless you can provide that. The interface greys out what a server does not allow and says why.

### Data files are untrusted input

A data set may come from anyone, and its parameter files are text that anyone can edit. When spex writes `fid.com` from them, it treats that text as hostile, whether it comes from a file, from the form or from the API:

- axis labels, the digital filter values and the output name may hold only what such a value needs; anything else is refused with status 400 and a message that names the field and the value;
- the input name may be any file name, and is quoted.

So converting somebody's data runs no command of theirs. Two things remain yours to decide:

- **A script that came with the data is a program.** A `fid.com` or `.com` file in a folder does whatever its author wrote, and spex runs it when the user says so. A `fid.com` that spex itself wrote before 2026-12-24 had no such checks: write it again before you run it.
- **Messages and notes quote the data.** They are plain text. If you show them outside the viewer, escape them as you would any user's text.

### What your backend must do

The example's [`backend.ts`](../e2e/host/backend.ts) does all of this with Node's own modules.

1. **Check the login** on every request under your route, `/health` and the WebSocket included.
2. **Check `Origin`** on requests that carry one, as for any route of yours, then **remove it**. `spex-server` refuses pages of other origins, and from its side yours is one. (Listing your origin in `SPEX_ALLOWED_ORIGINS` works too. Do not list origins you do not control.)
3. **Choose the server by the logged-in user**, never by something in the request.
4. **Replace `Authorization`** with `Bearer <SPEX_TOKEN>` and drop your cookies. The token never goes to the browser.
5. **Set `Host`** to the address you connect to. `spex-server` accepts `localhost`, IP addresses and the hosts in `SPEX_ALLOWED_ORIGINS`; a container's name is none of these, so either send an IP address or list `http://<name>`.
6. **Pass the WebSocket on** (`/api/v1/ws`), after checking a ticket that is good for one connection and a few seconds, or your cookie together with `Origin`. Keep tickets out of your access logs.
7. **Do not buffer** responses, and allow request bodies up to 64 MB.

### Versions

The package and the server must come from the same release. The viewer shows a notice when they do not.

### Not covered

spex limits neither processor time, memory nor disk space per user. It reads NMRPipe files on the server's disk: uploading and downloading files is your application's part.
