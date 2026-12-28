import type { Context } from 'cordis';
import type { CanvasItem, CanvasRelation } from '@shared/domain';
import { getNextLatticeStage } from '@shared/stages';

export function stageCommands(ctx: Context) {
  const advanceItemStage = (itemId: string, position?: CanvasItem['position']): boolean => {
    const stateSnap = ctx.canvasState.getState();
    const source = stateSnap.items.get(itemId);
    if (!source) {
      return false;
    }
    const currentStage =
      typeof source.metadata.stage === 'string' ? source.metadata.stage : undefined;
    const nextStage = getNextLatticeStage(currentStage);
    if (nextStage === currentStage) {
      ctx.ui.pushToast(`已处于最终阶段「${nextStage}」`, 'info', 1800);
      return false;
    }
    const now = crypto.randomUUID();
    const nextId = `stage-${now}`;
    const nextMeta: CanvasItem['metadata'] = {
      ...source.metadata,
      stage: nextStage,
      promotedFrom: source.id,
    };
    delete nextMeta.locked;
    const nextItem: CanvasItem = {
      ...source,
      id: nextId,
      position: position ?? { x: source.position.x + source.size.width + 90, y: source.position.y },
      zIndex: source.zIndex + 1,
      metadata: nextMeta,
    };
    const nextRel: CanvasRelation = {
      id: `rel-stage-${now}`,
      sourceId: source.id,
      targetId: nextId,
      kind: source.kind === 'image' || source.kind === 'file' ? 'derived' : 'link',
      label: nextStage,
    };
    const nextRelations = new Map(stateSnap.relations);
    nextRelations.set(nextRel.id, nextRel);
    ctx.canvasState.commitGraph({ upserts: [nextItem], relations: nextRelations });
    ctx.canvasState.setSelection([nextId], false);
    ctx.ui.pushToast(`已推进至「${nextStage}」并建立连线`, 'success', 2200);
    return true;
  };

  const branchItem = (itemId: string): boolean => {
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
  };

  return { advanceItemStage, branchItem };
}
