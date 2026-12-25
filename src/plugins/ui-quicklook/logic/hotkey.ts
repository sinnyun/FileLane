import type { Context } from 'cordis';
import type { CanvasItem } from '@shared/domain';

const EDITABLE_TAG_NAMES = new Set(['INPUT', 'TEXTAREA', 'SELECT']);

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

export function shouldOpenQuickLook(event: KeyboardEvent): boolean {
  if (isEditableTarget(event.target)) {
    return false;
  }
  return event.code === 'Space' && !event.ctrlKey && !event.altKey && !event.metaKey;
}

export function getFirstSelectedItem(ctx: Context): CanvasItem | null {
  const state = ctx.canvasState.getState();
  for (const id of state.selection) {
    const item = state.items.get(id);
    if (item) {
      return item;
    }
  }
  return null;
}

