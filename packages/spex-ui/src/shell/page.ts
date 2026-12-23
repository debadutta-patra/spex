// What keeps spex and the page around it apart: the page may belong to
// another application (SpexViewer).

import { color, font } from "./tokens";

/**
 * Undoes what a host's style sheet does to plain elements: a CSS reset takes
 * the borders of buttons and makes fields unreadable on a dark background.
 * SVG and the script editor carry their own attributes and rules. The root's
 * rule weighs nothing, so that a host's `className` can place the viewer.
 */
export const PAGE_CSS = `
:where([data-spex-root]) { all: initial; display: flex; flex-direction: column; box-sizing: border-box; height: 100%; min-height: 0; outline: none; color: ${color.text}; background: ${color.bg}; font-family: ${font.ui}; }
[data-spex-root] *:not(svg, svg *, .cm-editor, .cm-editor *) { all: revert; }
`;

/**
 * Whether the keyboard is with something outside the viewer `own` is in. An
 * element around the viewer, such as a host's dialog, does not count.
 */
export function focusIsElsewhere(own: Element | null): boolean {
  const viewer = own?.closest("[data-spex-root]") ?? own;
  const active = viewer?.ownerDocument.activeElement;
  return !!viewer && !!active && !active.contains(viewer) && !viewer.contains(active);
}
