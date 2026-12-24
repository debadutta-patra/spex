// The keys that tooltips name: read from the key map in use, so that a
// tooltip never names a key that does something else in the other map.

import { useCallback } from "react";

import type { KeymapMode } from "../keymap/bindings";
import { useKeymapMode } from "../state/react";
import { keyText, type MenuCommand, menuKey } from "./menu-table";

export const isMac = typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.platform);

/** `text (k)` with the key of `command` in `mode`; `text` when it has none. */
export function withKey(text: string, command: MenuCommand, mode: KeymapMode, mac = isMac): string {
  const key = menuKey(command, mode);
  return key ? `${text} (${keyText(key, mac)})` : text;
}

export type KeyHint = (text: string, command: MenuCommand) => string;

/** {@link withKey} for the key map in use; the component renders again when that changes. */
export function useKeyHint(): KeyHint {
  const mode = useKeymapMode();
  return useCallback((text, command) => withKey(text, command, mode), [mode]);
}
