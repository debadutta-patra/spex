/** Of this interface. The server has the same one (`GET /health`); `version.test.ts` keeps them in step. */
export const SPEX_VERSION = "0.1.0";

declare const __SPEX_COMMIT__: string | undefined;
/** The commit this interface was built from (`scripts/build-commit.mjs`); `""` when it is not known, as in unit tests. */
export const SPEX_COMMIT = typeof __SPEX_COMMIT__ === "string" ? __SPEX_COMMIT__ : "";
