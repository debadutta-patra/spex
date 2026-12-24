// React bindings for the cold-state store.

import type { ThemeName } from "@spex/canvas";
import { createContext, createElement, type ReactNode, useCallback, useContext, useMemo, useState, useSyncExternalStore } from "react";
import { useStore } from "zustand";

import type { KeymapMode } from "../keymap/bindings";
import { canvasThemeOf, contourStyle, DEFAULT_PRESET, presetRamps } from "./canvas-theme";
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

/** The key map in use; Classic outside a provider. */
export function useKeymapMode(): KeymapMode {
  return useOptional((s) => s.keymapMode, "classic");
}

/** The theme of the interface, for components that draw on a canvas or in an editor. Dark outside a provider. */
export function useTheme(): ThemeName {
  return useOptional((s) => s.theme, "dark");
}

/** The theme spectra are drawn with: the interface's, or the canvas background the user chose. */
export function useCanvasTheme(): ThemeName {
  return useOptional(canvasThemeOf, "dark");
}

const DEFAULT_RAMPS = presetRamps(DEFAULT_PRESET, "dark");

/** How spectra's contours are drawn: in the colours chosen in 2D Colors, for the canvas background. */
export function useContourStyle(): ReturnType<typeof contourStyle> {
  const canvas = useCanvasTheme();
  const positiveRamp = useOptional((s) => s.contour.positiveRamp, DEFAULT_RAMPS.positiveRamp);
  const negativeRamp = useOptional((s) => s.contour.negativeRamp, DEFAULT_RAMPS.negativeRamp);
  return useMemo(() => contourStyle({ positiveRamp, negativeRamp }, canvas), [positiveRamp, negativeRamp, canvas]);
}

/** A value of the nearest store, or `none` outside a provider. */
function useOptional<T>(pick: (s: SpexState) => T, none: T): T {
  const store = useOptionalSpexStoreApi();
  const subscribe = useCallback((listener: () => void) => store?.subscribe(listener) ?? (() => undefined), [store]);
  return useSyncExternalStore(subscribe, () => (store ? pick(store.getState()) : none));
}
