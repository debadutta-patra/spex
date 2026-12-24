// SpectrumTitle: the open file, in nmrDraw's form
// (`3D, Plane Series: ./fid/test001.fid (512x2)(22x2)(80x2) 13C=1`).
// It follows the store imperatively, so stepping planes never re-renders.

import { type CSSProperties, useEffect, useRef } from "react";

import { activeSpectrum, type SpexData, type SpexStore } from "../state/store";
import { PATH_TEXT } from "./path-text";
import { nmrDrawTitle } from "./title";

export interface SpectrumTitleProps {
  store: SpexStore;
  /** Shown when no spectrum is open. */
  fallback?: string;
}

export function SpectrumTitle({ store, fallback = "spex" }: SpectrumTitleProps) {
  const ref = useRef<HTMLSpanElement>(null);
  const headRef = useRef<HTMLSpanElement>(null);
  const tailRef = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    const write = (s: SpexData, prev: SpexData | null) => {
      if (prev && s.activeId === prev.activeId && s.spectra === prev.spectra && s.plane === prev.plane) {
        return;
      }
      const meta = activeSpectrum(s);
      if (ref.current && headRef.current && tailRef.current) {
        const text = meta ? nmrDrawTitle(meta, s.plane) : fallback;
        // Without room for all of it, the folders before the file's own go first.
        const at = meta ? text.lastIndexOf("/", text.lastIndexOf("/") - 1) : -1;
        headRef.current.textContent = text.slice(0, Math.max(0, at));
        tailRef.current.textContent = text.slice(Math.max(0, at));
        ref.current.title = meta ? `${text}\n${meta.path}` : "";
      }
    };
    write(store.getState(), null);
    return store.subscribe((s, prev) => write(s, prev));
  }, [store, fallback]);
  return (
    <span ref={ref} style={styles.title}>
      <span ref={headRef} style={PATH_TEXT.head} />
      <span ref={tailRef} style={PATH_TEXT.tail} />
    </span>
  );
}

const styles = {
  title: { display: "flex", minWidth: 0, whiteSpace: "pre" },
} satisfies Record<string, CSSProperties>;
