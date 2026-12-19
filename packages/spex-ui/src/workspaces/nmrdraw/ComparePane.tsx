// The compare pane beside the main view (P1-30): NUS Resampling's Compare
// shows the full-data FT here while the view shows the reconstruction. It
// reads the spectrum through the provider without making it the active one,
// and follows the main view's ppm region (CompareView, outside React).

import type { SpectrumDataProvider } from "@spex/protocol";
import { type CSSProperties, useEffect, useRef, useState } from "react";

import { color, font, space } from "../../shell/tokens";
import { CompareView } from "./compare-view";
import { type PlaneController, PLOT_MARGINS as MARGINS } from "./plane-controller";
import { errorText } from "./tools";

export interface ComparePaneProps {
  path: string;
  provider: SpectrumDataProvider;
  controller(): PlaneController | null;
  /** True when the view has this spectrum open (it is then not closed here). */
  isOpen(id: string): boolean;
  onClose(): void;
}

export function ComparePane({ path, provider, controller, isOpen, onClose }: ComparePaneProps) {
  const boxRef = useRef<HTMLDivElement>(null);
  const glRef = useRef<HTMLCanvasElement>(null);
  const hudRef = useRef<HTMLCanvasElement>(null);
  const viewRef = useRef<CompareView | null>(null);
  const [follow, setFollow] = useState(true);
  const [state, setState] = useState<{ kind: "loading" | "ready" } | { kind: "error"; text: string }>({ kind: "loading" });

  useEffect(() => {
    const box = boxRef.current;
    const gl = glRef.current;
    const hud = hudRef.current;
    if (!box || !gl || !hud) {
      return;
    }
    let view: CompareView | null = null;
    let cancelled = false;
    let opened: string | null = null;
    void (async () => {
      try {
        view = new CompareView(box, gl, hud);
        viewRef.current = view;
        const meta = await provider.openSpectrum(path);
        opened = meta.id;
        const frame = await provider.fetchPlane(meta.id);
        if (cancelled) {
          return;
        }
        view.setPlane(meta, frame);
        setState({ kind: "ready" });
      } catch (e) {
        if (!cancelled) {
          setState({ kind: "error", text: errorText(e) });
        }
      }
    })();
    return () => {
      cancelled = true;
      view?.dispose();
      viewRef.current = null;
      if (opened && !isOpen(opened)) {
        void provider.closeSpectrum(opened).catch(() => undefined);
      }
    };
  }, [path, provider, isOpen]);

  useEffect(() => {
    if (state.kind === "ready") {
      viewRef.current?.follow(follow ? (controller()?.camera ?? null) : null);
    }
  }, [follow, state.kind, controller]);

  return (
    <div style={styles.root} data-testid="spex-compare" data-path={path}>
      <div style={styles.bar}>
        <span style={styles.title} title={path}>
          Beside: {path}
        </span>
        <label style={styles.check} title="Show the same ppm region as the main view">
          <input type="checkbox" aria-label="Follow view" checked={follow} onChange={(e) => setFollow(e.target.checked)} />
          Follow view
        </label>
        <button type="button" aria-label="Close compare" title="Close the compare pane" onClick={onClose}>
          ✕
        </button>
      </div>
      <div ref={boxRef} style={styles.box}>
        <canvas ref={glRef} data-testid="spex-compare-canvas" data-state={state.kind} style={styles.gl} />
        <canvas ref={hudRef} style={styles.hud} />
        {state.kind === "error" && (
          <p role="alert" style={styles.error}>
            {state.text}
          </p>
        )}
      </div>
    </div>
  );
}

const styles = {
  root: { display: "flex", flexDirection: "column", flex: 1, minWidth: 0, borderLeft: `1px solid ${color.border}` },
  bar: { display: "flex", alignItems: "center", gap: space.md, padding: `${space.xs}px ${space.sm}px`, fontSize: font.size.sm },
  title: { flex: 1, minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap", color: color.textMuted },
  check: { display: "inline-flex", alignItems: "center", gap: 2 },
  box: { position: "relative", flex: 1, minHeight: 200 },
  gl: {
    position: "absolute",
    left: MARGINS.left,
    top: MARGINS.top,
    width: `calc(100% - ${MARGINS.left + MARGINS.right}px)`,
    height: `calc(100% - ${MARGINS.top + MARGINS.bottom}px)`,
  },
  hud: { position: "absolute", inset: 0, width: "100%", height: "100%" },
  error: { position: "absolute", left: space.md, top: space.md, margin: 0, color: color.danger, fontSize: font.size.sm },
} satisfies Record<string, CSSProperties>;
