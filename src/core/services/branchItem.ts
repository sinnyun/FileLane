import type { Context } from 'cordis';
import type { CanvasItem, CanvasRelation } from '@shared/domain';

export function branchItem(ctx: Context, itemId: string): boolean {
  const stateSnap = ctx.canvasState.getState();
  const source = stateSnap.items.get(itemId);
  if (!source) {
    return false;
  }
  const now = crypto.randomUUID();
  const branchId = `branch-${now}`;
  const branchMeta: CanvasItem['metadata'] = {
    ...source.metadata,
    branchedFrom: source.id,
  };
  delete branchMeta.locked;
  const branchItemObj: CanvasItem = {
    ...source,
    id: branchId,
    title: `${source.title} (分支)`,
    position: {
      x: source.position.x + source.size.width + 90,
      y: source.position.y + source.size.height + 40,
    },
    zIndex: source.zIndex + 1,
    metadata: branchMeta,
  };
  const branchRel: CanvasRelation = {
    id: `rel-branch-${now}`,
    sourceId: source.id,
    targetId: branchId,
    kind: 'derived',
    label: '分支',
  };
  const nextRelations = new Map(stateSnap.relations);
  nextRelations.set(branchRel.id, branchRel);
  ctx.canvasState.commitGraph({ upserts: [branchItemObj], relations: nextRelations });
  ctx.canvasState.setSelection([branchId], false);
  ctx.ui.pushToast(`已从「${source.title}」创建分支并建立连线`, 'success', 2200);
  return true;
}
