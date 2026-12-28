import type { CanvasFlowNode } from '../types';
import type { CanvasItem } from '@shared/domain';

export function noteContent(item: CanvasItem): string {
  for (const v of [item.metadata.content, item.metadata.summary, item.metadata.excerpt]) {
    if (typeof v === 'string' && v.trim()) return v;
  }
  return '';
}

/** XYFlow retains the focusable node wrapper even when the rich renderer
 * returns null. CSS only paints its :empty state; native DOM wins otherwise. */
type NoteDOMAttributes = NonNullable<CanvasFlowNode['domAttributes']> & {
  'data-fl-note-title': string;
  'data-fl-note-preview': string;
  'data-fl-note-text': string | undefined;
};
export function noteWrapperAttributes(item: CanvasItem): NoteDOMAttributes {
  const title = item.title.replace(/\.(md|markdown|txt)$/i, '');
  const excerpt = noteContent(item).slice(0, 150);
  return {
    'data-fl-note-title': item.title,
    'data-fl-note-preview': excerpt ? title + '\n' + excerpt : title,
    'data-fl-note-text': excerpt ? '' : undefined,
  };
}
