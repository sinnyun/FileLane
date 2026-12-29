import { shortcuts } from '@core/services/filePreferences';
import { isSystemQuickLookItem } from '@core/services/quickLook';
import type { Context } from 'cordis';
import type { CanvasItem } from '@shared/domain';

export function isEditableTarget(target: EventTarget | null): boolean {
  return target instanceof Element && Boolean(target.closest(
    'input,textarea,select,button,a,[contenteditable]:not([contenteditable="false"]),[role="textbox"]',
  ));
}
export function shouldOpenQuickLook(event: KeyboardEvent): boolean {
  if (event.defaultPrevented || event.isComposing || isEditableTarget(event.target)) return false;
  // Repeated keys are consumed when a valid file is selected, but do not dispatch a second Toggle.
  return shortcuts.preview.matches(event);
}

/** Only a visible project canvas may consume its own global hotkey. Local folder
 * grids and native browser panels receive the event unchanged; they own their selection. */
export function isCanvasQuickLookTarget(target: EventTarget | null): boolean {
  if (document.querySelector('dialog[open], [aria-modal="true"]')) return false;
  const wrapper = Array.from(document.querySelectorAll('.fl-workspace-canvas-wrap')).find(
    el => !el.closest('[hidden]'),
  );
  if (!wrapper) return false;
  if (target instanceof Element && target !== document.body && target !== document.documentElement) {
    return wrapper.contains(target) && !target.closest('.fl-fb-root,.fl-rf-folder-content,[data-grid-key]');
  }
  return target === document || target === window || target === document.body || target === document.documentElement;
}

/** Keep the public helper name but require precisely one physical file. */
export function getFirstSelectedItem(ctx: Context): CanvasItem | null {
  const state = ctx.canvasState.getState();
  if (state.selection.size !== 1) return null;
  const [id] = state.selection;
  const item = id ? state.items.get(id) : undefined;
  return isSystemQuickLookItem(item) ? item : null;
}
