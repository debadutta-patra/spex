// React bindings for the cold-state store.

import type { ThemeName } from "@spex/canvas";
import { createContext, createElement, type ReactNode, useCallback, useContext, useState, useSyncExternalStore } from "react";
import { useStore } from "zustand";

import { createSpexStore, type SpexData, type SpexState, type SpexStore } from "./store";

const SpexStoreContext = createContext<SpexStore | null>(null);

export interface SpexStoreProviderProps {
  /** An existing store to share; one is created when omitted. */
  store?: SpexStore;
  /** Initial values for a created store. */
  initial?: Partial<SpexData>;
  children?: ReactNode;
}

export function SpexStoreProvider({ store, initial, children }: SpexStoreProviderProps) {
  const [own] = useState(() => store ?? createSpexStore(initial));
  return createElement(SpexStoreContext.Provider, { value: store ?? own }, children);
}

/** The nearest store, or null outside a provider. */
export function useOptionalSpexStoreApi(): SpexStore | null {
  return useContext(SpexStoreContext);
}

export function useSpexStoreApi(): SpexStore {
  const store = useContext(SpexStoreContext);
  if (!store) {
    throw new Error("No SpexStoreProvider above this component");
  }
  return store;
}

/** Subscribes a component to one slice. Return primitives or stable objects from `selector`. */
export function useSpexStore<T>(selector: (state: SpexState) => T): T {
  return useStore(useSpexStoreApi(), selector);
}

/** The theme, for components that draw on a canvas. Dark outside a provider. */
export function useTheme(): ThemeName {
  const store = useOptionalSpexStoreApi();
  const subscribe = useCallback((listener: () => void) => store?.subscribe(listener) ?? (() => undefined), [store]);
  return useSyncExternalStore(subscribe, () => store?.getState().theme ?? "dark");
}
