# `<SpexViewer />`: spex inside another web application

Status (2026-12-23): **built as agreed (§7).** For developers of a host: [`EMBEDDING.md`](../EMBEDDING.md). What came out while building is in §8; where it differs from the sections before, §8 is right.

**Goal.** A React application with its own backend, login and users shows spex on one of its pages. It installs one package, renders one component and runs `spex-server` behind its own backend. Running spex as a website of its own is not a goal; `apps/web` stays as the development shell and the first user of the component.

Sections 1 to 6 were written before the work: "today" is the state without it. Statements marked *(tried)* were checked on 2026-12-23 with a throwaway build of that interface, packed as an npm package and installed in a separate npm project with React 19 and Vite 8.

---

## 1. The component

```tsx
import { SpexViewer } from "@spex/viewer";
import { HttpDataProvider } from "@spex/viewer/http";

const provider = new HttpDataProvider({ baseUrl: "/api/spex", headers: () => ({ Authorization: `Bearer ${token()}` }) });

<div style={{ height: "80vh" }}>
  <SpexViewer provider={provider} file="hsqc/test.ft2" workspaces={["nmrDraw", "overlay"]} />
</div>
```

`SpexViewer` replaces `SpexApp`, which already holds the workspaces, the switcher and the error screen. `apps/web` and `apps/desktop` use it too, so there is one shell.

| Prop | Meaning | Default |
| :--- | :--- | :--- |
| `provider` | A `SpectrumDataProvider`. The host creates it, so the host decides how requests reach the server. | required |
| `file` | The spectrum to show, inside the server's data roots. A new value opens that file. Today a later change of `initialPath` is ignored *(tried)*. | none |
| `initialWorkspace` | A `SpexWorkspaceId`: `nmrDraw`, `conversion`, `overlay`, `strips`, `plotTab`, `seriesFit`, `coupling`, `imageStack`. The second list of names (`SpexView`) goes away. | first of `workspaces` |
| `workspaces` | The workspaces that can be shown, in this order. With one, the switcher is hidden. Commands that lead to a missing one (Convert…, Strips) are hidden too. | all |
| `hiddenCommands` | Menu commands to leave out, with their keys. A menu with nothing left disappears. | none |
| `initialTable`, `initialConversionDir` | As `initialTabPath` and `initialConversionDir` today. | none |
| `store` | From `createSpexStore()`. Give one that outlives the component to keep unsaved work and running jobs while the user is on another page of the host (§2). It also sets first values, such as closed side panels. | one per mount |
| `onFileChange`, `onWorkspaceChange` | What is shown now, for the host's address bar or breadcrumbs. | |
| `onUnsavedChange` | The list `unsavedWork()` gives, each time it changes, for the host's own "leave this page?" question. | |
| `documentTitle` | Whether spex sets the page's title. | `false` |
| `confirmUnload` | Whether closing or reloading the page asks when work is unsaved. | `true` |
| `className`, `style` | On the root element. It fills its parent, so **the parent needs a height**. | |

A `ref` gives `openFile(path)`, `showWorkspace(id)`, `unsavedWork()` and `focus()`.

Hiding a workspace or a command only tidies the interface. What a user may do is decided on the server (§4).

---

## 2. What assumes that spex owns the page

| Today | In a host's page | Change |
| :--- | :--- | :--- |
| Buttons, fields and lists have the browser's own look; `index.html` sets `color-scheme: dark` and the font. | A CSS reset such as Tailwind's removes the borders of the buttons and makes the fields light grey on white, unreadable *(tried)*. A light host page gives light fields on the dark interface. | The root element sets its own font, colours and `color-scheme`, and one scoped rule (`all: revert`, without SVG and the script editor) undoes element styles of the host. This restores the normal look *(tried)*. Class rules the host aims at spex's elements still apply. |
| Five windows use `position: fixed`; `z-index` goes up to 100. | They cover the host's page and may lie over its menus. | `contain: layout` and `isolation: isolate` on the root keep them inside the viewer. Only the "lose unsaved work?" question covers the page. |
| Keys are handled on the workspace's root element. | Good: they work only while the focus is in spex. | None. |
| Moving the pointer over the plot gives it the focus, as in nmrDraw. Text fields keep it. | It also takes the focus from the host's buttons and menus *(tried)*. | Take it only when nothing outside the viewer has the focus. |
| The Series workspace listens for the arrow and page keys on `window`. | It turns its pages while the user scrolls the host's page. | Listen on the workspace's root. |
| The wheel over a plot belongs to the plot. | The page does not scroll there, as with maps. | None; say it in the guide. |
| `document.title` is set and never put back. | Wrong title. | `documentTitle`, off by default. |
| `beforeunload` asks about unsaved work. | Useful, but it does not fire when the host changes pages without a reload. | `confirmUnload` on by default, and `store` with `onUnsavedChange` for changes of page. |
| Zustand stores are made per viewer; unsaved work is kept per store (`state/drafts.ts`). | Good: nothing is global. | None. |
| `localStorage` is written only if the app calls `persistSpexStore`. | Recent files of one user would show for the next one on the same computer. | The host calls it, with a key per user (the third argument, exists). |
| Element ids are fixed (dock tabs, two suggestion lists, the 2D colour fields). | Two viewers share ids: labels and suggestions of one point at the other *(tried: dock tabs)*. | `useId`. |

**Two viewers on one page** then work, each with its own store. They may share a provider: `HttpDataProvider` opens a spectrum again when the other viewer closed it. Each needs a WebGL2 context, of which browsers allow about 16. Two viewers on one store are not supported.

**Appearance.** Dark, or light since 2026-12-23. Inline styles use CSS variables that the root element sets for the theme (`spex-ui/src/shell/tokens.ts`); canvases read the colours themselves (`PALETTE[theme]`, and `CANVAS_THEMES` in `@spex/canvas`). The host decides with the `theme` prop (`dark`, `light`, or `auto` for the system's setting); without it the user does, in Draw ▸ Light theme.

**Why not Shadow DOM or an iframe.** Shadow DOM would keep out all host CSS, but focus handling (`document.activeElement`) and the styles of the script editor would need rework. An iframe needs no change to the interface at all, but it is a second page to serve, and files, unsaved work and login would have to be passed between the two pages. Both stay possible later behind the same props.

---

## 3. The package

The workspace packages are TypeScript sources (`main` is `./src/index.ts`), refer to each other with `workspace:*`, and `@spex/dsp-wasm` needs Rust and `wasm-bindgen`. A host can use none of that, so it gets **one built package**:

- **`packages/spex-viewer`** (`@spex/viewer`): only re-exports and a build. `.` has the component, the store functions and the types; `./http` has `HttpDataProvider`; `./spex_dsp_bg.wasm` is the WASM file.
- **Inside:** `@spex/ui`, `canvas`, `protocol` and `dsp-wasm` as ES modules, one bundled set of `.d.ts` files (this needs one new development dependency), both licence files, and the version of `spex-server` it belongs to.
- **Not inside:** `react` and `react-dom` 19 are peer dependencies; `zustand` and CodeMirror are normal ones, so a host that uses them too gets one copy.
- **Size:** the packed file is 0.5 MB. A host's build grows by about 0.3 MB of JavaScript (compressed, React included) and 0.3 MB of WASM, loaded only when needed. The guide shows `React.lazy`.

**The WASM file.** Vite's library mode puts it into the JavaScript as a `data:` address *(tried)*, and a policy with `connect-src 'self'` blocks fetching that. The build must keep `new URL("./spex_dsp_bg.wasm", import.meta.url)` and ship the file beside it. Then:

| Host | Works |
| :--- | :--- |
| Vite 8, development and production | yes, with nothing to configure *(tried)* |
| Vite 6, development | no: the pre-bundled copy looks in the wrong folder and gets a web page instead *(tried)*. Needs `optimizeDeps: { exclude: ["@spex/viewer"] }` or the next line. |
| Other bundlers, or a file on a CDN | with a new function `setWasmUrl(url)`, called once before the first viewer |

**Content security policy** a host needs: `script-src 'self' 'wasm-unsafe-eval'`, `connect-src` with the API's origin (WebSocket included), `img-src 'self' data: blob:`, and `style-src 'self' 'unsafe-inline'`. The last one is for two small `<style>` elements of spex *(tried: without it they are blocked and the rest works)* and for CodeMirror, which adds its styles the same way. No `unsafe-eval`, no worker, no font.

---

## 4. The server behind a host

### What works today

- `baseUrl` with a path prefix, extra headers, and own `fetch` and `WebSocket` functions in `HttpDataProvider`.
- `SPEX_DATA_ROOT` limits every path in a request to the given folders, links included *(tried: a path outside is refused)*.
- `origin.rs` accepts requests from the host's own page if the host's backend sends its requests to `127.0.0.1` and either removes the `Origin` header, after checking it itself, or is listed in `SPEX_ALLOWED_ORIGINS`. Otherwise the answer is 403 *(tried)*. **These checks stay as they are.**

### What does not

1. **A job script is not limited to the data roots.** spex refuses `nmrDraw`, `nmrWish` and some NMRPipe scripts by name; anything else a C shell can start runs with the rights of the server's account. A script sent to a server with user A's folder as its only root read a file of user B and wrote another beside it *(tried)*. For a user who may run jobs, separate data roots are therefore **no** separation. Only the operating system can give one.
2. **One server is one user.** Every WebSocket client gets the job logs and file paths of everybody; `GET /jobs` lists all jobs, and anyone can cancel them.
3. **Anything on the same machine can call the port**, including the job scripts of other users.
4. **All or nothing.** There is no way to offer viewing without writing, or writing without jobs.
5. With `SPEX_ADDR=127.0.0.1:0` the server prints port 0, not the port it got, so a host cannot let the system choose.
6. In the browser, a WebSocket cannot carry an `Authorization` header.

### The arrangement

```text
browser ── host's login ──► host's backend ── adds SPEX_TOKEN, drops Origin ──► spex-server of this user ──► this user's folders
           /api/spex/*      (or its web server, after asking the backend)       127.0.0.1:port or container
```

- The host starts **one `spex-server` per user** (or per project), with that user's folders as roots, when it is first needed, and stops it with `SIGTERM`, which also ends its jobs. `GET /jobs` tells whether any are running.
- **`SPEX_TOKEN`** (new): when set, every route but `/health` needs it as a bearer token, the WebSocket too. The host's backend adds it; it never reaches the browser. Scripts do not get it in their environment. It comes on top of the checks in `origin.rs`.
- **`SPEX_ACCESS`** (new): `view` reads only; `edit` also writes tables, scripts, calibrations and extracted or projected data; `full`, the default, also runs jobs. `/health` reports it, and the interface greys out what is not allowed, with the reason, as it does for jobs on Windows.

| `SPEX_ACCESS` | Separation between users |
| :--- | :--- |
| `view`, `edit` | The data roots are the limit. One process per user under one account is enough, as far as spex's own path checks go. |
| `full` | Each server needs an account or a container of its own that sees only this user's folders, NMRPipe read-only, and no other server's port. The host provides this; spex cannot. |

**In the browser** `HttpDataProvider` gets: `headers` as a function, so a renewed login is used; `webSocketUrl`, a function that may fetch a short-lived ticket first; and a full `ws(s)://` address when `baseUrl` is only a path, which older browsers need. The host checks the ticket (or its cookie) and forwards the connection.

**Versions.** The package and the server must come from the same release. The viewer compares `/health` with its own version and says so when they differ.

**Not covered:** limits on processor time, memory or disk per user, and ready-made `spex-server` downloads. For now a host builds `spex-server` and `spex-nus` from the same tag with Cargo.

---

## 5. Test host

`e2e/host/`, a small npm project outside the pnpm workspace, installs the packed `.tgz` and nothing else from this repository. Its page has a light theme, a CSS reset, a scrolling layout, buttons of its own and the policy of §3. A small Node program plays the host's backend: a login, one user for each level of `SPEX_ACCESS`, one `spex-server` each.

It checks that: a spectrum is drawn; `file` changes it; WASM loads; buttons and fields look as in `apps/web` (screenshot); keys, focus and title of the host's page stay its own; two viewers work side by side; unsaved peaks survive a change of page; user A cannot open user B's file or use B's server; without the token, or with `view` or `edit`, the server refuses what it must; and, with NMRPipe, a job runs and its log arrives.

---

## 6. Tickets

| Ticket | Work | Packages | After |
| :--- | :--- | :--- | :--- |
| `EV-1` | `SpexViewer` with the props and handle of §1; `apps/web` and `apps/desktop` use it; `SpexApp` and `SpexView` go | `spex-ui`, `apps` | |
| `EV-2` | The changes of §2: own styles, containment, focus, keys, ids | `spex-ui` | `EV-1` |
| `EV-3` | `HttpDataProvider`: headers function, WebSocket address and ticket; version notice | `spex-protocol`, `spex-ui` | |
| `EV-4` | `SPEX_TOKEN`, `SPEX_ACCESS`, the real port in the start message; `/health` and codegen; greyed-out commands | `spex-service`, `spex-server`, `spex-ui` | |
| `EV-5` | `packages/spex-viewer`: build, types, WASM file, `setWasmUrl`, `.tgz`; CI builds it | new, `spex-dsp-wasm` | `EV-1` |
| `EV-6` | The test host of §5, in CI | `e2e` | `EV-2` to `EV-5` |
| `EV-7` | `docs/EMBEDDING.md` for host developers; `AGENTS.md` §2, §3 and §5, `SYSTEM_ARCHITECTURE.md` §5.3 | docs | `EV-6` |

`EV-4` touches the server's security, so it gets a security review before it is merged.

---

## 7. Decisions for the maintainer

| | Question | Recommendation |
| :--- | :--- | :--- |
| `D1` | **How does a host get the package?** (a) a `.tgz` attached to each GitHub release, which `npm install <address>` accepts; (b) the npm registry; (c) sources as a Git submodule. | **(a)**, and (b) later without changes for hosts except the address. (b) needs an account and the `@spex` name, which was not checked. (c) makes every host install Rust. |
| `D2` | **What may embedded users do at first?** (a) `view`; (b) `edit`; (c) `full`. This decides what the host has to build, not what spex can do: all three are in `EV-4`. | **(b)**: viewing, peaks, overlays, strips and fits in the browser need no container per user. Turn on `full` when the host can start one container or account per user. |
| `D3` | **Token and access levels in `spex-server`?** They are new security code in the server. Without them, a host must keep the port private by other means, and jobs cannot be turned off. | **Yes.** |
| `D4` | **Keep host CSS out with scoped styles, or Shadow DOM?** | **Scoped styles**: about ten lines, tried against the most common reset. |
| `D5` | **Dark only for now?** | **Yes**, at first. The light theme followed on 2026-12-23. |
| `D6` | **May `AGENTS.md` get a row for `packages/spex-viewer`?** Allowed: `@spex/ui`, `@spex/protocol` with `/http`, `@spex/dsp-wasm` (for `setWasmUrl`), `react`. Forbidden: `@tauri-apps/api`, direct `fetch`. | **Yes.** |

---

## 8. What came out while building

**The interface**
- The Overlay, Strips, Table, Series, Coupling and Stack workspaces opened example files of this repository by themselves, which a host (and the packaged desktop app) does not have. They now start empty with a prompt. The examples are the start files only with `debugHandle`, in development and tests.
- Without the spectrum workspace, `file` opens in the overlay or the strips.
- `persistSpexStore` is exported too, for recent files and panel sizes per user.
- **Vite 6, development:** `optimizeDeps.exclude`, the advice in §3, is not enough for a host without Vite's React plugin: `react/jsx-runtime` then needs `optimizeDeps.include`. The guide shows `setWasmUrl` with Vite's `?url` import instead, which needs no configuration and works with Vite 6 and 8 *(tried with the package itself)*.
- `e2e/host` compares the viewer on its page with the viewer on a page without any style sheet, pixel by pixel, in every workspace. Without the rule in `shell/page.ts` all of them differ.

**The server**
- `proc1d` and `quant` look like planning, but write the input files of a job, so they need `full`. `nus/resample` writes files and needs `edit`. The level of every route is in `crates/spex-server/src/access.rs`; one that is missing there needs `full`.
- `spex.toml` in the first data root can choose the NMRPipe installation. It is read only with `full`, because with `edit` a user could write it.
- A token needs 16 characters or more. An invalid or empty `SPEX_TOKEN` or `SPEX_ACCESS` stops the server at the start instead of leaving it open.
- `Host` must be an IP address, `localhost` or the host of an allowed origin. A container reached by its name needs that name in `SPEX_ALLOWED_ORIGINS`, or the host sends the IP address.
- `SPEX_TOKEN` is taken out of the environment of every job. A script of a `full` user runs with the server's rights all the same and could find it in the server's process, so the token protects nothing against that user. It keeps out everybody else.

**Also corrected:** the draft release collected its files in `packages/`, which holds sources of the checkout. It now uses a folder of its own.
