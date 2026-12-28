// Builds the package other applications install:
//
//   node scripts/package.mjs     (after `pnpm build:wasm`)
//
//   dist/package/                its content
//   dist/spex-viewer-<version>.tgz
//
// The packages of this workspace are TypeScript sources that need Rust and
// each other. The built one is plain ES modules with one file of types per
// entry and the WASM file beside them; react is the host's, zustand and
// CodeMirror are ordinary dependencies.
import { execFileSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { generateDtsBundle } from "dts-bundle-generator";
import { build } from "vite";

import { commitDefine } from "../../../scripts/build-commit.mjs";
import { writeNotices } from "../../../scripts/third-party-notices.mjs";

const here = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const root = path.resolve(here, "../..");
const dist = path.join(here, "dist");
const out = path.join(dist, "package");
const json = (file) => JSON.parse(readFileSync(file, "utf8"));

const WASM = "spex_dsp_bg.wasm";
const wasm = path.join(root, "packages/spex-dsp-wasm/pkg", WASM);
if (!existsSync(wasm)) {
  throw new Error("run `pnpm build:wasm` first");
}

const ui = json(path.join(root, "packages/spex-ui/package.json"));
const own = json(path.join(here, "package.json"));
const isReact = (name) => name === "react" || name === "react-dom";
const outside = Object.entries(ui.dependencies).filter(([name]) => !name.startsWith("@spex/"));
const names = outside.map(([name]) => name);
const external = (id) => names.some((name) => id === name || id.startsWith(`${name}/`));

const ENTRIES = { index: "src/index.ts", http: "src/http.ts" };

/**
 * Leaves the address of the WASM file to the host's bundler. Vite would put
 * the whole file into the JavaScript as a `data:` address, which a content
 * security policy blocks.
 */
const keepWasmUrl = {
  name: "keep-wasm-url",
  enforce: "pre",
  transform(code, id) {
    if (!id.endsWith("/spex_dsp.js")) {
      return null;
    }
    const url = `new URL('${WASM}', import.meta.url)`;
    if (code.split(url).length !== 2) {
      throw new Error(`expected one \`${url}\` in ${id}: wasm-bindgen's output changed`);
    }
    return code.replace(url, "__SPEX_WASM_URL__");
  },
  renderChunk: (code) => code.replace("__SPEX_WASM_URL__", `new URL("./${WASM}", import.meta.url)`),
};

rmSync(dist, { recursive: true, force: true });
mkdirSync(out, { recursive: true });
await build({
  configFile: false,
  root: here,
  logLevel: "warn",
  plugins: [keepWasmUrl],
  define: commitDefine(),
  esbuild: { jsx: "automatic" },
  build: {
    target: "es2022",
    outDir: out,
    // The host's build makes it small; until then it stays readable.
    minify: false,
    lib: { entry: ENTRIES, formats: ["es"], fileName: (_format, name) => `${name}.js` },
    rollupOptions: { external, output: { chunkFileNames: "[name]-[hash].js" } },
  },
});

const types = generateDtsBundle(
  Object.values(ENTRIES).map((filePath) => ({
    filePath: path.join(here, filePath),
    libraries: { importedLibraries: names, allowedTypesLibraries: [] },
    output: { noBanner: true, exportReferencedTypes: false },
  })),
  { preferredConfigPath: path.join(here, "tsconfig.types.json") },
);
Object.keys(ENTRIES).forEach((name, i) => writeFileSync(path.join(out, `${name}.d.ts`), types[i]));

copyFileSync(wasm, path.join(out, WASM));
copyFileSync(path.join(here, "README.md"), path.join(out, "README.md"));
// The licences of spex, and of the crates in the WASM file.
writeNotices(out, { viewer: true });
writeFileSync(
  path.join(out, "package.json"),
  `${JSON.stringify(
    {
      name: own.name,
      version: own.version,
      description: "Viewer and processing interface for NMRPipe spectra, as a React component",
      license: own.license,
      repository: { type: "git", url: "git+https://github.com/debadutta-patra/spex.git", directory: "packages/spex-viewer" },
      type: "module",
      sideEffects: false,
      exports: {
        ".": { types: "./index.d.ts", default: "./index.js" },
        "./http": { types: "./http.d.ts", default: "./http.js" },
        [`./${WASM}`]: `./${WASM}`,
      },
      peerDependencies: Object.fromEntries(outside.filter(([name]) => isReact(name))),
      dependencies: Object.fromEntries(outside.filter(([name]) => !isReact(name))),
    },
    null,
    2,
  )}\n`,
);

// What must not be in it: names of this workspace's packages, the desktop
// app's adapter, or the path of the machine it was built on.
for (const file of readdirSync(out).filter((name) => /\.(js|d\.ts)$/.test(name))) {
  const text = readFileSync(path.join(out, file), "utf8");
  for (const wrong of [/from "@spex\//, /import\("@spex\//, /@tauri-apps/, /data:application\/wasm/, root]) {
    if (typeof wrong === "string" ? text.includes(wrong) : wrong.test(text)) {
      throw new Error(`${file} holds ${wrong}`);
    }
  }
}

const npm = process.platform === "win32" ? "npm.cmd" : "npm";
execFileSync(npm, ["pack", "./package", "--silent"], { cwd: dist, stdio: ["ignore", "ignore", "inherit"], shell: process.platform === "win32" });
const [tgz] = readdirSync(dist).filter((name) => name.endsWith(".tgz"));
console.log(path.relative(process.cwd(), path.join(dist, tgz)));
