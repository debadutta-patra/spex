// Compiled by generated-types.test.ts once `pnpm build:wasm` has written
// pkg/: the hand-written `Dsp` type must match the generated bindings.
import type * as Generated from "../pkg/spex_dsp.js";
import type { Dsp } from "../src/index";

type Gen = typeof Generated;
type Equal<A, B> = (<T>() => T extends A ? 1 : 2) extends <T>() => T extends B ? 1 : 2 ? true : false;
type Assert<T extends true> = T;

/** Exported functions, without the wasm-bindgen loaders. */
type GeneratedFunctions = Exclude<keyof Gen, "default" | "initSync">;
type Fn<K extends keyof Dsp> = Gen[K] extends (...args: never[]) => unknown ? Gen[K] : never;

export type SameFunctions = Assert<Equal<keyof Dsp, GeneratedFunctions>>;
export type SameArity = Assert<
  { [K in keyof Dsp]: Equal<Parameters<Dsp[K]>["length"], Parameters<Fn<K>>["length"]> }[keyof Dsp]
>;
// Everything `Dsp` lets a caller pass, the generated function accepts.
export type ArgumentsAccepted = Assert<
  { [K in keyof Dsp]: Parameters<Dsp[K]> extends Parameters<Fn<K>> ? true : false }[keyof Dsp]
>;
export type SameReturns = Assert<
  { [K in keyof Dsp]: Equal<ReturnType<Dsp[K]>, ReturnType<Fn<K>>> }[keyof Dsp]
>;
