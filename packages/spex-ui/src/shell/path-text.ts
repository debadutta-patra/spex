// A path in two spans of a flex row (`splitPath`): without room for all of it,
// the folders before the last one are cut first, and the last folder and the
// file name only once those are gone.

import type { CSSProperties } from "react";

const cut = { minWidth: 0, overflow: "hidden", textOverflow: "ellipsis" } satisfies CSSProperties;

export const PATH_TEXT = {
  // So much more willing to shrink that the tail loses no part of a pixel, which would give it an ellipsis too.
  head: { ...cut, flex: "0 1000000 auto" },
  tail: { ...cut, flex: "0 1 auto" },
} satisfies Record<string, CSSProperties>;
