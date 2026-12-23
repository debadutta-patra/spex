// MenuBar: nmrDraw's File / Draw / 1D / Mouse / Peak / Proc menus, built
// from MENUS (menu-table.ts). Each item shows its key as nmrDraw does
// ("d) Contours") and dispatches the same command as the key.
//
// WAI-ARIA menubar pattern: Left/Right move between menus, Down/Enter/Space
// open one, Up/Down/Home/End move inside it, Enter/Space run the item, Escape
// closes, and typing an item's key letter in an open menu runs that item.
// Opening a menu re-renders only this component.

import { type CSSProperties, type KeyboardEvent as ReactKeyboardEvent, type ReactNode, useEffect, useRef, useState } from "react";

import type { KeymapMode } from "../keymap/bindings";
import {
  type Availability,
  keyText,
  type MenuCommand,
  type MenuId,
  menuItemState,
  menuKey,
  RECENT_AFTER,
  visibleMenus,
} from "./menu-table";
import { color, font, radius, size, space } from "./tokens";

export interface MenuBarProps {
  keymapMode: KeymapMode;
  /** Whether the workspace implements `command` here. */
  available(command: MenuCommand): Availability;
  /** Commands the host leaves out. A menu with nothing left is not shown. */
  hidden?: ReadonlySet<MenuCommand>;
  /** Checked state of radio and checkbox items (read when a menu opens). */
  checked(command: MenuCommand): boolean;
  dispatch(command: MenuCommand): void;
  /** File ▸ Recent. */
  recentFiles: readonly string[];
  onOpenRecent(path: string): void;
  /** Right of the menus: what is open. */
  title?: ReactNode;
  /** Optional workspace switcher rendered inline inside the menu bar (zero extra height). */
  workspaces?: ReactNode;
}

interface Row {
  key: string;
  label: string;
  /** Text before the label: "d)" etc. */
  letter: string | null;
  /** Shortcut shown on the right when it is not one letter. */
  shortcut: string | null;
  command: MenuCommand | "openRecent";
  enabled: boolean;
  tooltip: string;
  role: "menuitem" | "menuitemradio" | "menuitemcheckbox";
  checked?: boolean;
  separator: boolean;
  heading?: string;
  run(): void;
}

const isMac = typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.platform);

export function MenuBar(props: MenuBarProps) {
  const { keymapMode, available, hidden, checked, dispatch, recentFiles, onOpenRecent, title, workspaces } = props;
  const [open, setOpen] = useState<MenuId | null>(null);
  const [focusMenu, setFocusMenu] = useState<MenuId>("file");
  const barRef = useRef<HTMLDivElement>(null);
  const triggerRefs = useRef(new Map<MenuId, HTMLElement>());
  const popupRef = useRef<HTMLDivElement>(null);
  /** Which item to focus when a menu opens. */
  const initialItem = useRef<"first" | "last">("first");

  const menus = visibleMenus((i) => !!hidden?.has(i.command) || (!!i.hostOnly && available(i.command) !== true));
  /** The menu the Tab key reaches. */
  const tabMenu = menus.some((m) => m.id === focusMenu) ? focusMenu : menus[0]?.id;

  const rows = (id: MenuId): Row[] => {
    const spec = menus.find((m) => m.id === id);
    if (!spec) {
      return [];
    }
    const out: Row[] = [];
    for (const item of spec.items) {
      const key = menuKey(item.command, keymapMode);
      const state = menuItemState(item, available, key);
      out.push({
        key: `${id}:${item.command}`,
        label: item.label,
        letter: key && key.length === 1 ? `${key})` : null,
        shortcut: key && key.length > 1 ? keyText(key, isMac) : null,
        command: item.command,
        enabled: state.enabled,
        tooltip: state.tooltip,
        role: item.check === "radio" ? "menuitemradio" : item.check === "checkbox" ? "menuitemcheckbox" : "menuitem",
        ...(item.check ? { checked: checked(item.command) } : {}),
        separator: !!item.separator,
        run: () => dispatch(item.command),
      });
      if (item.command === RECENT_AFTER && id === "file") {
        recentFiles.forEach((path, i) =>
          out.push({
            key: `recent:${path}`,
            label: path,
            letter: null,
            shortcut: null,
            command: "openRecent",
            enabled: true,
            tooltip: `Open ${path}`,
            role: "menuitem",
            separator: false,
            ...(i === 0 ? { heading: "Recent" } : {}),
            run: () => onOpenRecent(path),
          }),
        );
        if (!recentFiles.length) {
          out.push({
            key: "recent:none",
            label: "No recent files",
            letter: null,
            shortcut: null,
            command: "openRecent",
            enabled: false,
            tooltip: "Files you open are listed here",
            role: "menuitem",
            separator: false,
            heading: "Recent",
            run: () => undefined,
          });
        }
      }
    }
    return out;
  };

  const items = () => Array.from(popupRef.current?.querySelectorAll<HTMLElement>("[data-menu-row]") ?? []);

  // Focus the first (or last) item when a menu opens.
  useEffect(() => {
    if (!open) {
      return;
    }
    const all = items();
    (initialItem.current === "last" ? all.at(-1) : all[0])?.focus();
  }, [open]);

  // A press outside the menu bar closes the open menu.
  useEffect(() => {
    if (!open) {
      return;
    }
    const onDown = (e: PointerEvent) => {
      if (!barRef.current?.contains(e.target as Node)) {
        setOpen(null);
      }
    };
    document.addEventListener("pointerdown", onDown, true);
    return () => document.removeEventListener("pointerdown", onDown, true);
  }, [open]);

  const order = menus.map((m) => m.id);
  const neighbour = (id: MenuId, step: number): MenuId => order[(order.indexOf(id) + step + order.length) % order.length]!;

  const openMenu = (id: MenuId, at: "first" | "last" = "first") => {
    initialItem.current = at;
    setFocusMenu(id);
    setOpen(id);
  };

  const close = (refocus: boolean) => {
    const id = open;
    setOpen(null);
    if (refocus && id) {
      triggerRefs.current.get(id)?.focus();
    }
  };

  const activate = (row: Row) => {
    if (!row.enabled) {
      return;
    }
    setOpen(null);
    // The handler moves focus (to the plot, or to what the command opens).
    row.run();
  };

  const onTriggerKey = (id: MenuId, e: ReactKeyboardEvent) => {
    let handled = true;
    switch (e.key) {
      case "ArrowRight":
      case "ArrowLeft": {
        const next = neighbour(id, e.key === "ArrowRight" ? 1 : -1);
        setFocusMenu(next);
        triggerRefs.current.get(next)?.focus();
        if (open) {
          openMenu(next);
        }
        break;
      }
      case "ArrowDown":
      case "Enter":
      case " ":
        openMenu(id);
        break;
      case "ArrowUp":
        openMenu(id, "last");
        break;
      case "Escape":
        close(true);
        break;
      default:
        handled = false;
    }
    if (handled) {
      e.preventDefault();
      e.stopPropagation();
    }
  };

  const onMenuKey = (id: MenuId, menuRows: Row[], e: ReactKeyboardEvent) => {
    const all = items();
    const at = all.indexOf(document.activeElement as HTMLElement);
    const focus = (i: number) => all[(i + all.length) % all.length]?.focus();
    let handled = true;
    switch (e.key) {
      case "ArrowDown":
        focus(at + 1);
        break;
      case "ArrowUp":
        focus(at - 1);
        break;
      case "Home":
        focus(0);
        break;
      case "End":
        focus(all.length - 1);
        break;
      case "ArrowRight":
      case "ArrowLeft": {
        const next = neighbour(id, e.key === "ArrowRight" ? 1 : -1);
        triggerRefs.current.get(next)?.focus();
        openMenu(next);
        break;
      }
      case "Escape":
        close(true);
        break;
      case "Tab":
        setOpen(null);
        handled = false;
        break;
      case "Enter":
      case " ": {
        const row = menuRows[at];
        if (row) {
          activate(row);
        }
        break;
      }
      default: {
        // nmrDraw: the item's key letter runs it while its menu is open.
        const row = e.key.length === 1 ? menuRows.find((r) => r.letter === `${e.key})`) : undefined;
        if (row) {
          activate(row);
        }
        // Other printable keys do nothing here (not the plot's keymap).
        handled = e.key.length === 1;
      }
    }
    if (handled) {
      e.preventDefault();
      e.stopPropagation();
    }
  };

  return (
    <div style={styles.bar} data-testid="spex-menubar">
      <div ref={barRef} role="menubar" aria-label="Menu bar" style={styles.menus}>
        {menus.map((menu) => {
          const isOpen = open === menu.id;
          const menuRows = isOpen ? rows(menu.id) : [];
          return (
            <div key={menu.id} style={styles.menuWrap}>
              <div
                ref={(el) => {
                  if (el) {
                    triggerRefs.current.set(menu.id, el);
                  } else {
                    triggerRefs.current.delete(menu.id);
                  }
                }}
                role="menuitem"
                aria-haspopup="menu"
                aria-expanded={isOpen}
                tabIndex={tabMenu === menu.id ? 0 : -1}
                data-menu={menu.id}
                style={{ ...styles.trigger, ...(isOpen ? styles.triggerOpen : {}) }}
                onClick={() => (isOpen ? close(false) : openMenu(menu.id))}
                onPointerEnter={() => {
                  if (open && open !== menu.id) {
                    openMenu(menu.id);
                  }
                }}
                onKeyDown={(e) => onTriggerKey(menu.id, e)}
              >
                {menu.label}
              </div>
              {isOpen && (
                <div
                  ref={popupRef}
                  role="menu"
                  aria-label={menu.label}
                  style={styles.popup}
                  onKeyDown={(e) => onMenuKey(menu.id, menuRows, e)}
                >
                  {menuRows.map((row) => (
                    <MenuRow key={row.key} row={row} onActivate={() => activate(row)} />
                  ))}
                </div>
              )}
            </div>
          );
        })}
      </div>
      {workspaces !== undefined && <div style={styles.workspaces}>{workspaces}</div>}
      {title !== undefined && (
        <div style={styles.title} data-testid="spex-title">
          {title}
        </div>
      )}
    </div>
  );
}

function MenuRow({ row, onActivate }: { row: Row; onActivate(): void }) {
  return (
    <>
      {row.separator && <div role="separator" style={styles.separator} />}
      {row.heading && (
        <div role="presentation" style={styles.heading}>
          {row.heading}
        </div>
      )}
      <div
        role={row.role}
        tabIndex={-1}
        data-menu-row=""
        data-command={row.command}
        aria-disabled={!row.enabled || undefined}
        {...(row.checked !== undefined ? { "aria-checked": row.checked } : {})}
        title={row.tooltip}
        style={{ ...styles.item, ...(row.enabled ? {} : styles.itemDisabled) }}
        onClick={onActivate}
        onPointerEnter={(e) => e.currentTarget.focus()}
      >
        <span style={styles.check} aria-hidden="true">
          {row.checked ? (row.role === "menuitemradio" ? "●" : "✓") : ""}
        </span>
        <span style={styles.letter}>{row.letter ?? ""}</span>
        <span style={styles.label}>{row.label}</span>
        {row.shortcut && <span style={styles.shortcut}>{row.shortcut}</span>}
      </div>
    </>
  );
}

const styles = {
  bar: {
    display: "flex",
    alignItems: "center",
    height: size.menuBar,
    flexShrink: 0,
    background: color.chrome,
    borderBottom: `1px solid ${color.border}`,
    fontSize: font.size.lg,
    boxSizing: "border-box",
    paddingRight: space.md,
  },
  menus: { display: "flex", alignItems: "stretch", height: "100%" },
  menuWrap: { position: "relative", display: "flex" },
  trigger: {
    display: "flex",
    alignItems: "center",
    padding: `0 ${space.md + 2}px`,
    cursor: "default",
    userSelect: "none",
    outlineOffset: -2,
  },
  triggerOpen: { background: color.surface },
  popup: {
    position: "absolute",
    top: "100%",
    left: 0,
    zIndex: 50,
    minWidth: 240,
    padding: `${space.sm}px 0`,
    background: color.surface,
    border: `1px solid ${color.border}`,
    borderRadius: radius.md,
    boxShadow: "0 8px 24px rgba(0, 0, 0, 0.45)",
  },
  item: {
    display: "flex",
    alignItems: "center",
    gap: space.sm,
    padding: `3px ${space.lg}px 3px ${space.sm}px`,
    cursor: "default",
    whiteSpace: "nowrap",
    outline: "none",
  },
  itemDisabled: { opacity: 0.45 },
  check: { width: 14, textAlign: "center", fontSize: font.size.sm },
  letter: { width: 22, fontFamily: font.mono, color: color.textMuted },
  label: { flex: 1 },
  shortcut: { marginLeft: space.xl, color: color.textMuted, fontSize: font.size.md },
  separator: { height: 1, margin: `${space.sm}px 0`, background: color.border },
  heading: { padding: `2px ${space.lg}px 2px 40px`, fontSize: font.size.sm, color: color.textMuted },
  workspaces: {
    display: "flex",
    alignItems: "center",
    gap: space.xs,
    marginLeft: space.md,
    paddingLeft: space.md,
    borderLeft: `1px solid ${color.border}`,
    height: "100%",
  },
  title: {
    marginLeft: "auto",
    paddingLeft: space.lg,
    minWidth: 0,
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
    color: color.textMuted,
    fontFamily: font.mono,
    fontSize: font.size.md,
  },
} satisfies Record<string, CSSProperties>;
