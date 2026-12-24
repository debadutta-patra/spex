// SpectrumTitle: the open file, in nmrDraw's form
// (`3D, Plane Series: ./fid/test001.fid (512x2)(22x2)(80x2) 13C=1`).
// It follows the store imperatively, so stepping planes never re-renders.

import { useEffect, useRef } from "react";

import { activeSpectrum, type SpexData, type SpexStore } from "../state/store";
import { nmrDrawTitle } from "./title";

export interface SpectrumTitleProps {
  store: SpexStore;
  /** Shown when no spectrum is open. */
  fallback?: string;
}

export function SpectrumTitle({ store, fallback = "spex" }: SpectrumTitleProps) {
  const ref = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    const write = (s: SpexData, prev: SpexData | null) => {
      if (prev && s.activeId === prev.activeId && s.spectra === prev.spectra && s.plane === prev.plane) {
        return;
      }
      const meta = activeSpectrum(s);
      if (ref.current) {
        const text = meta ? nmrDrawTitle(meta, s.plane) : fallback;
        ref.current.textContent = text;
        // In a narrow window the end of the title is cut off.
        ref.current.title = meta ? `${text}\n${meta.path}` : "";
      }
    };
    write(store.getState(), null);
    return store.subscribe((s, prev) => write(s, prev));
  }, [store, fallback]);
  return <span ref={ref} />;
}
