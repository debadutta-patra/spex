// State that outlives the component showing it, kept per store. A workspace
// unmounts when another one is shown, and the script editor when its tab is
// closed; peaks, script text and table edits that no file holds yet must come
// back with them, and a job started there must have somewhere to put its
// results meanwhile.
//
// `useKeptState` is `useState` on such a value. `keepDraft` / `keptDraft` are
// for components that hold the live value themselves and only record it here.

import { type Dispatch, type SetStateAction, useState, useSyncExternalStore } from "react";

import type { SpexStore } from "./store";

/** What of `value` no file holds, in words for the user ("table peaks.tab"); null when nothing. */
export type DescribeUnsaved<T> = (value: T) => string | null;

class Kept<T> {
  private readonly listeners = new Set<() => void>();

  constructor(
    private value: T,
    private readonly describe: DescribeUnsaved<T>,
    private readonly changed: () => void = () => undefined,
  ) {}

  get unsaved(): string | null {
    return this.describe(this.value);
  }

  readonly get = (): T => this.value;

  /** Works whether or not a component shows the value. */
  readonly set: Dispatch<SetStateAction<T>> = (next) => {
    const value = typeof next === "function" ? (next as (prev: T) => T)(this.value) : next;
    if (!Object.is(value, this.value)) {
      const before = this.unsaved;
      this.value = value;
      this.listeners.forEach((fn) => fn());
      if (this.unsaved !== before) {
        this.changed();
      }
    }
  };

  readonly subscribe = (fn: () => void): (() => void) => {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  };
}

const nothingUnsaved = () => null;

const stores = new WeakMap<SpexStore, Map<string, Kept<unknown>>>();
const watchers = new WeakMap<SpexStore, Set<() => void>>();

/** Calls `fn` after {@link unsavedWork} of `store` may have changed. Returns an unsubscribe function. */
export function subscribeUnsavedWork(store: SpexStore, fn: () => void): () => void {
  let own = watchers.get(store);
  if (!own) {
    own = new Set();
    watchers.set(store, own);
  }
  const set = own.add(fn);
  return () => set.delete(fn);
}

function unsavedChanged(store: SpexStore): void {
  watchers.get(store)?.forEach((fn) => fn());
}

function keptOf(store: SpexStore): Map<string, Kept<unknown>> {
  let own = stores.get(store);
  if (!own) {
    own = new Map();
    stores.set(store, own);
  }
  return own;
}

/** What was last kept under `key`; undefined when nothing is. */
export function keptDraft<T>(store: SpexStore | null, key: string): T | undefined {
  return store ? (stores.get(store)?.get(key)?.get() as T | undefined) : undefined;
}

/** Keeps `value`; `unsaved` names the work closing the page would lose in it, if any. */
export function keepDraft(store: SpexStore | null, key: string, value: unknown, unsaved: string | null): void {
  if (store) {
    const before = stores.get(store)?.get(key)?.unsaved ?? null;
    keptOf(store).set(key, new Kept(value, () => unsaved));
    if (unsaved !== before) {
      unsavedChanged(store);
    }
  }
}

export function dropDraft(store: SpexStore | null, key: string): void {
  if (store) {
    const before = stores.get(store)?.get(key)?.unsaved ?? null;
    stores.get(store)?.delete(key);
    if (before !== null) {
      unsavedChanged(store);
    }
  }
}

/** The peaks, scripts, forms and tables of this store with edits no file holds, shown or not. */
export function unsavedWork(store: SpexStore): string[] {
  return [...(stores.get(store)?.values() ?? [])].map((k) => k.unsaved).filter((u) => u !== null);
}

/** Whether there is {@link unsavedWork}. A host asks before it drops the store or closes the page. */
export function hasUnsavedWork(store: SpexStore): boolean {
  return unsavedWork(store).length > 0;
}

/** The object kept under `key`, made by `create` the first time. Without a store it is the caller's own. */
export function keptObject<T>(store: SpexStore | null, key: string, create: () => T): T {
  const found = keptDraft<T>(store, key);
  if (found !== undefined) {
    return found;
  }
  const made = create();
  keepDraft(store, key, made, null);
  return made;
}

/**
 * `useState` whose value outlives the component: the next one to mount with
 * the same store and `key` starts from it, and the setter goes on working in
 * between. Without a store (a workspace embedded on its own) it is plain
 * state.
 */
export function useKeptState<T>(
  store: SpexStore | null,
  key: string,
  initial: T | (() => T),
  unsaved: DescribeUnsaved<T> = nothingUnsaved,
): [T, Dispatch<SetStateAction<T>>] {
  const [kept] = useState(() => {
    const create = () =>
      new Kept<T>(typeof initial === "function" ? (initial as () => T)() : initial, unsaved, () => store && unsavedChanged(store));
    if (!store) {
      return create();
    }
    const own = keptOf(store);
    const cell = (own.get(key) as Kept<T> | undefined) ?? create();
    own.set(key, cell as Kept<unknown>);
    return cell;
  });
  return [useSyncExternalStore(kept.subscribe, kept.get, kept.get), kept.set];
}

/** The script editor's buffer of one file, while it differs from the file. */
export interface ScriptDraft {
  text: string;
  /** The file's text when the edits began. */
  savedText: string;
}

/** The key of the {@link ScriptDraft} of the script at `path`. */
export const scriptDraftKey = (path: string) => `script:${path}`;

/** Whether the script editor, open or not, has unsaved edits of `path`. */
export function hasScriptEdits(store: SpexStore, path: string | null | undefined): boolean {
  return !!path && keptDraft(store, scriptDraftKey(path)) !== undefined;
}
