// Generates src/generated/openapi.ts from the committed spex-server OpenAPI spec.
//
//   node scripts/codegen-openapi.mjs          write the file
//   node scripts/codegen-openapi.mjs --check  fail if the committed file is stale
//
// The spec itself comes from `pnpm openapi:export` (spex-server), whose own test
// fails when the committed spec drifts from the Rust routes.
import { readFile, writeFile, mkdir } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import openapiTS, { astToString } from "openapi-typescript";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const specPath = resolve(root, "openapi/spex-server.openapi.json");
const outPath = resolve(root, "src/generated/openapi.ts");

const HEADER =
  "// This file is generated from openapi/spex-server.openapi.json by\n" +
  "// scripts/codegen-openapi.mjs. Do not edit it by hand; run\n" +
  "// `pnpm --filter @spex/protocol codegen`.\n\n";

const spec = JSON.parse(await readFile(specPath, "utf8"));
const generated = HEADER + astToString(await openapiTS(spec));

if (process.argv.includes("--check")) {
  const committed = await readFile(outPath, "utf8").catch(() => "");
  if (committed !== generated) {
    console.error(`${outPath} is stale. Run \`pnpm --filter @spex/protocol codegen\`.`);
    process.exit(1);
  }
  console.log("openapi.ts is up to date");
} else {
  await mkdir(dirname(outPath), { recursive: true });
  await writeFile(outPath, generated);
  console.log(`wrote ${outPath}`);
}
