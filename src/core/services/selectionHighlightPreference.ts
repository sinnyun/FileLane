import { toggle } from './preference';

/** Visual selection emphasis shared by workspace, lineage and hybrid renderer.
 * Selection itself remains owned by CanvasState. */
export const selectionHighlight = toggle(
  'filelane.canvas.selectionHighlight',
  '选中高亮',
  true,
);