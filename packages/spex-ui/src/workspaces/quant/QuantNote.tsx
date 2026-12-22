// What a workspace's NMRPipe task is doing, with Cancel, or why it failed.
// Shown whatever tab or form of the workspace is open.

import { color, space } from "../../shell/tokens";
import type { QuantRunner } from "./quant-job";

export function QuantNote({ quant }: { quant: QuantRunner }) {
  if (quant.note === null) {
    return null;
  }
  return (
    <span role="status" data-testid="quant-note" style={{ display: "inline-flex", alignItems: "center", gap: space.sm }}>
      <span style={{ color: quant.busy ? color.accent : color.danger }}>{quant.note}</span>
      <button type="button" onClick={quant.busy ? quant.cancel : quant.dismiss}>
        {quant.busy ? "Cancel" : "Dismiss"}
      </button>
    </span>
  );
}
