// CanvasToggle: the light canvas, on or off, in the view group of the toolbar
// of every workspace that draws contours (Draw ▸ Light canvas).

import { useCanvasTheme, useOptionalSpexStoreApi } from "../state/react";
import { ToolbarToggle } from "./ContourToolbar";

export function CanvasToggle() {
  const store = useOptionalSpexStoreApi();
  const canvas = useCanvasTheme();
  return (
    store && (
      <ToolbarToggle
        label="Light"
        name="Light canvas"
        title="Draw the spectrum on white, whatever the theme of the interface (Draw ▸ Light canvas)"
        on={canvas === "light"}
        onClick={() => store.getState().actions.toggleCanvas()}
      />
    )
  );
}
