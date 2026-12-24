// KeymapEngine: table-driven key resolution (SYSTEM_ARCHITECTURE.md §5.1).
//
// The engine only maps a keystroke to a KeyAction for the current mode. It
// has no DOM listeners and no React state, so the workspace can call it from
// a native keydown handler without re-rendering anything.

import { type KeyAction, type KeyBinding, KEYMAPS, type KeymapMode } from "./bindings";

/** The parts of a KeyboardEvent that resolution looks at. */
export interface KeyStroke {
  key: string;
  ctrlKey?: boolean;
  altKey?: boolean;
  metaKey?: boolean;
  shiftKey?: boolean;
}

export interface ParsedKey {
  key: string;
  ctrl: boolean;
  alt: boolean;
  meta: boolean;
  /** Ctrl or Meta, whichever the platform uses. */
  mod: boolean;
  shift: boolean;
}

const MODIFIERS = new Set(["Ctrl", "Alt", "Meta", "Shift", "Mod"]);

/** Parses `"Mod+o"`, `"Alt+ArrowLeft"`, `"+"`, `"F"`. A lone `+` is the plus key. */
export function parseKeySpec(spec: string): ParsedKey {
  const parts = spec.split("+");
  const mods: string[] = [];
  // "+" splits into ["", ""], "Ctrl++" into ["Ctrl", "", ""].
  while (parts.length > 1 && MODIFIERS.has(parts[0]!)) {
    mods.push(parts.shift()!);
  }
  const key = parts.join("+");
  if (!key) {
    throw new Error(`Key binding "${spec}" names no key`);
  }
  return {
    key,
    ctrl: mods.includes("Ctrl"),
    alt: mods.includes("Alt"),
    meta: mods.includes("Meta"),
    mod: mods.includes("Mod"),
    shift: mods.includes("Shift"),
  };
}

/** Whether a key is a single printable character (whose `key` already encodes Shift). */
function isPrintable(key: string): boolean {
  return [...key].length === 1;
}

export function matchesKey(binding: ParsedKey, stroke: KeyStroke): boolean {
  if (binding.key !== stroke.key) {
    return false;
  }
  const ctrl = !!stroke.ctrlKey;
  const meta = !!stroke.metaKey;
  if (binding.mod) {
    // Exactly one of Ctrl / Meta.
    if (ctrl === meta) {
      return false;
    }
  } else if (ctrl !== binding.ctrl || meta !== binding.meta) {
    return false;
  }
  if (!!stroke.altKey !== binding.alt) {
    return false;
  }
  // Shift is part of a printable key's value; only named keys compare it.
  return isPrintable(stroke.key) || !!stroke.shiftKey === binding.shift;
}

interface CompiledBinding {
  binding: KeyBinding;
  parsed: ParsedKey;
}

function compile(bindings: readonly KeyBinding[]): CompiledBinding[] {
  return bindings.map((binding) => ({ binding, parsed: parseKeySpec(binding.key) }));
}

/** Keys bound twice in one table (to different actions); the tests keep this empty. */
export function conflictingKeys(bindings: readonly KeyBinding[]): string[] {
  const seen = new Map<string, KeyAction>();
  const conflicts: string[] = [];
  for (const b of bindings) {
    const prev = seen.get(b.key);
    if (prev !== undefined && prev !== b.action) {
      conflicts.push(b.key);
    }
    seen.set(b.key, b.action);
  }
  return conflicts;
}

export class KeymapEngine {
  private tables: Record<KeymapMode, CompiledBinding[]>;
  private current: KeymapMode;

  constructor(mode: KeymapMode = "classic", tables: Readonly<Record<KeymapMode, readonly KeyBinding[]>> = KEYMAPS) {
    this.tables = { classic: compile(tables.classic), modern: compile(tables.modern) };
    this.current = mode;
  }

  get mode(): KeymapMode {
    return this.current;
  }

  setMode(mode: KeymapMode): void {
    this.current = mode;
  }

  /** The binding for a keystroke in the current mode, or null. */
  resolveBinding(stroke: KeyStroke): KeyBinding | null {
    for (const { binding, parsed } of this.tables[this.current]) {
      if (matchesKey(parsed, stroke)) {
        return binding;
      }
    }
    return null;
  }

  /** The action for a keystroke in the current mode, or null. */
  resolve(stroke: KeyStroke): KeyAction | null {
    return this.resolveBinding(stroke)?.action ?? null;
  }

  /** Every binding of the current mode (for help listings). */
  bindings(mode: KeymapMode = this.current): KeyBinding[] {
    return this.tables[mode].map((c) => c.binding);
  }

  /** Keys bound to `action` in the current mode, in table order. */
  keysFor(action: KeyAction, mode: KeymapMode = this.current): string[] {
    return this.tables[mode].filter((c) => c.binding.action === action).map((c) => c.binding.key);
  }
}

/**
 * Whether a keydown target is a field that should keep the keystroke. A
 * checkbox is none: like a button it needs only Space, which no key map uses,
 * so the keys work on after a click on it.
 */
export function isEditableTarget(target: EventTarget | null): boolean {
  if (!target || typeof (target as HTMLElement).tagName !== "string") {
    return false;
  }
  const el = target as HTMLElement;
  const tag = el.tagName;
  if (tag === "INPUT" && (el as HTMLInputElement).type === "checkbox") {
    return false;
  }
  return tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || el.isContentEditable === true;
}
