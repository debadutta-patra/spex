// What the Shortcuts window lists: every key of a key map that does something,
// under the menu its command is in.

import { type KeyAction, type KeymapMode, KEYMAPS } from "../keymap/bindings";
import { keyText, MENUS } from "./menu-table";

export interface Shortcut {
  action: KeyAction;
  /** As they are printed on the keys; several when more than one key does it. */
  keys: string[];
  label: string;
}

export interface ShortcutGroup {
  title: string;
  items: Shortcut[];
}

const OTHER = "Levels, planes and view";

/** The keys of `mode` whose command `works` here, by menu. */
export function shortcutGroups(mode: KeymapMode, works: (action: KeyAction) => boolean, mac = false): ShortcutGroup[] {
  const groups = new Map<string, Map<KeyAction, Shortcut>>([...MENUS.map((m) => m.label), OTHER].map((title) => [title, new Map()]));
  for (const { key, action, label } of KEYMAPS[mode]) {
    if (!works(action)) {
      continue;
    }
    const items = groups.get(MENUS.find((m) => m.items.some((i) => i.command === action))?.label ?? OTHER)!;
    const known = items.get(action);
    if (known) {
      known.keys.push(keyText(key, mac));
    } else {
      // Classic labels are nmrDraw's menu texts, which start with the key: "d) Contours".
      items.set(action, { action, keys: [keyText(key, mac)], label: label.startsWith(`${key}) `) ? label.slice(key.length + 2) : label });
    }
  }
  return [...groups].map(([title, items]) => ({ title, items: [...items.values()] })).filter((g) => g.items.length > 0);
}
