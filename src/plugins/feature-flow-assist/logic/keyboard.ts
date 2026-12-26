import type { Context } from 'cordis';
import {
  DEFAULT_CLIPBOARD_OFFSET,
  copySelection,
  duplicateItems,
  getClipboard,
  pasteClipboard,
} from './clipboard';

const EDITABLE_TAG_NAMES = new Set(['INPUT', 'TEXTAREA', 'SELECT']);

/** Local copy of the editable-target guard (plugins must not import each other). */
export function isEditableTarget(target: EventTarget | null): boolean {
  if (!target || typeof target !== 'object') {
    return false;
  }
  const el = target as { tagName?: unknown; isContentEditable?: unknown };
  if (typeof el.tagName === 'string' && EDITABLE_TAG_NAMES.has(el.tagName.toUpperCase())) {
    return true;
  }
  if (el.isContentEditable === true) {
    return true;
  }
  return false;
}

/**
 * Handles a single keyboard event for the flow-assist shortcuts. Returns true
 * when the event was handled (and `preventDefault` was called).
 *
 * - Ctrl/Cmd+C: copy selection
 * - Ctrl/Cmd+V: paste clipboard
 * - Ctrl/Cmd+D: duplicate selection
 * - Ctrl/Cmd+Z: undo, Ctrl/Cmd+Shift+Z or Ctrl+Y: redo
 * - Ctrl/Cmd+A: select all items
 */
export function handleAssistKeyDown(ctx: Context, event: KeyboardEvent): boolean {
  if (event.defaultPrevented || event.isComposing) {
    return false;
  }
  if (isEditableTarget(event.target)) {
    return false;
  }
  if (event.key === 'F2' && !event.ctrlKey && !event.metaKey && !event.altKey && !event.shiftKey) {
    const selection = ctx.canvasState.getState().selection;
    if (selection.size !== 1) {
      return false;
    }
    const onlyId = Array.from(selection)[0]!;
    const item = ctx.canvasState.getState().items.get(onlyId);
    if (!item || item.metadata.locked === true) {
      return false;
    }
    event.preventDefault();
    ctx.ui.openRenameDialog(onlyId);
    return true;
  }
  const mod = event.ctrlKey || event.metaKey;
  if (!mod || event.altKey) {
    return false;
  }

  const key = event.key.toLowerCase();
  if (key !== 'z' && event.shiftKey) {
    return false;
  }

  switch (key) {
    case 'c': {
      if (!copySelection(ctx)) {
        return false;
      }
      event.preventDefault();
      return true;
    }
    case 'v': {
      if (!getClipboard(ctx)) {
        return false;
      }
      if (!pasteClipboard(ctx)) {
        return false;
      }
      event.preventDefault();
      return true;
    }
    case 'd': {
      const ids = Array.from(ctx.canvasState.getState().selection);
      if (ids.length === 0) {
        return false;
      }
      event.preventDefault();
      duplicateItems(ctx, ids, DEFAULT_CLIPBOARD_OFFSET);
      return true;
    }
    case 'z': {
      const changed = event.shiftKey ? ctx.canvasState.redo() : ctx.canvasState.undo();
      if (!changed) {
        return false;
      }
      event.preventDefault();
      return true;
    }
    case 'y': {
      if (!ctx.canvasState.redo()) {
        return false;
      }
      event.preventDefault();
      return true;
    }
    case 'a': {
      const state = ctx.canvasState.getState();
      if (state.items.size === 0) {
        return false;
      }
      event.preventDefault();
      ctx.canvasState.setSelection(Array.from(state.items.keys()), false);
      return true;
    }
    default:
      return false;
  }
}

/** Installs the window keydown listener; returns the disposer that removes it. */
export function registerKeyboardShortcuts(ctx: Context): () => void {
  if (typeof window === 'undefined') {
    return () => {};
  }
  const onKeyDown = (event: KeyboardEvent): void => {
    handleAssistKeyDown(ctx, event);
  };
  window.addEventListener('keydown', onKeyDown);
  return () => {
    window.removeEventListener('keydown', onKeyDown);
  };
}
