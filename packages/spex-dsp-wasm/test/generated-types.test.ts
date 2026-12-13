import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { describe, expect, it } from "vitest";

const pkgDir = fileURLToPath(new URL("..", import.meta.url));
const checkFile = fileURLToPath(new URL("generated-types.check.ts", import.meta.url));

function diagnostics(): string[] {
  const configPath = fileURLToPath(new URL("../tsconfig.json", import.meta.url));
  const config = ts.readConfigFile(configPath, (p) => ts.sys.readFile(p));
  const { options } = ts.parseJsonConfigFileContent(config.config, ts.sys, pkgDir);
  const program = ts.createProgram([checkFile], { ...options, noEmit: true });
  return ts
    .getPreEmitDiagnostics(program)
    .map((d) => ts.flattenDiagnosticMessageText(d.messageText, "\n"));
}

describe("hand-written Dsp types", () => {
  it("match the generated pkg/spex_dsp.d.ts", () => {
    expect(existsSync(new URL("../pkg/spex_dsp.d.ts", import.meta.url)), "run `pnpm build:wasm` first").toBe(true);
    expect(diagnostics()).toEqual([]);
  }, 60_000);
});
