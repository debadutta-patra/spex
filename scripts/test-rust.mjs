#!/usr/bin/env node
// Runs `cargo test --workspace` and says which tests skipped themselves.
//
// Tests that need NMRPipe, a C shell or reference data print `skipped: <why>`
// and return, which the Rust test runner counts as passed. This script reads
// that output back (`--show-output`), lists the tests under their reasons, and
// gives the count of those that really ran. In GitHub Actions the list also
// goes to the job's summary page.
//
// A test may skip only its last part (reference data for one more check), so
// "skipped" means all or part of it.
//
// Usage: node scripts/test-rust.mjs [arguments for cargo test, not after `--`]

import { spawn } from "node:child_process";
import { appendFileSync } from "node:fs";
import path from "node:path";
import readline from "node:readline";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const args = process.argv.slice(2);
const cargoArgs = ["test", ...(args.length > 0 ? args : ["--workspace"]), "--", "--show-output"];
const child = spawn("cargo", cargoArgs, { cwd: root, stdio: ["inherit", "pipe", "inherit"] });

const totals = { passed: 0, failed: 0, ignored: 0 };
/** Reason → names of the tests that gave it. */
const skipped = new Map();
/** The test whose captured output is being read, and whether it passed. */
let test = null;
/** Inside a binary's `successes:` part, which cargo prints only for this script. */
let successes = false;

for await (const line of readline.createInterface({ input: child.stdout })) {
  const header = /^---- (\S+) stdout ----$/.exec(line);
  const result = /^test result: .*?(\d+) passed; (\d+) failed; (\d+) ignored/.exec(line);
  if (line === "successes:") {
    successes = true;
    test = null;
  } else if (line === "failures:" || result) {
    successes = false;
    test = null;
  } else if (successes && header) {
    test = header[1];
  }
  const why = successes && test ? /^skipped: (.+)$|^(.+): skipped$/.exec(line) : null;
  if (why) {
    const reason = why[1] ?? why[2];
    skipped.set(reason, (skipped.get(reason) ?? new Set()).add(test));
  }
  if (result) {
    totals.passed += Number(result[1]);
    totals.failed += Number(result[2]);
    totals.ignored += Number(result[3]);
  }
  if (!successes) {
    console.log(line);
  }
}
const code = await new Promise((resolve) => (child.exitCode === null ? child.on("close", (c) => resolve(c ?? 1)) : resolve(child.exitCode)));

if (code !== 0 && totals.passed + totals.failed === 0) {
  process.exit(code); // it did not compile: cargo has said why
}

const names = new Set([...skipped.values()].flatMap((s) => [...s]));
const head = `Rust tests: ${totals.passed - names.size} passed, ${names.size} skipped, ${totals.failed} failed${totals.ignored ? `, ${totals.ignored} ignored` : ""}`;
const groups = [...skipped].sort((a, b) => b[1].size - a[1].size);
console.log(`\n${head}`);
for (const [reason, tests] of groups) {
  console.log(`  skipped (${tests.size}): ${reason}\n${[...tests].map((t) => `    ${t}`).join("\n")}`);
}

if (process.env.GITHUB_STEP_SUMMARY) {
  const rows = groups.map(([reason, tests]) => `<details><summary>${tests.size} skipped: ${reason}</summary>\n\n${[...tests].map((t) => `- \`${t}\``).join("\n")}\n</details>`);
  appendFileSync(process.env.GITHUB_STEP_SUMMARY, `### ${head}\n\n${rows.join("\n")}\n`);
  if (names.size > 0) {
    console.log(`::notice title=Rust tests::${head}. NMRPipe tests run only on a machine that has it.`);
  }
}
process.exitCode = code;
