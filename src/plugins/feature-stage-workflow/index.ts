import type { FrontendPluginDefinition } from '@core/kernel/types';
import type { CanvasItem, CanvasRelation } from '@shared/domain';
import { LATTICE_STAGE_TRACKS, getNextLatticeStage } from './logic/stages';
import {
  computeCanvasSwimlaneFrame,
  computeNextLaneSlot,
  computeSwimlaneArrangePatches,
} from './logic/swimlanes';
import { featureStageWorkflowManifest } from './manifest';
import type { StageWorkflowApi } from './types';

export const featureStageWorkflowPlugin: FrontendPluginDefinition = {
  manifest: featureStageWorkflowManifest,
  apply(ctx) {
    ctx.effect(() => {
      const advanceItemStage = (itemId: string): boolean => {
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
        const now = Date.now();
        const nextId = `stage-${now}-${Math.floor(Math.random() * 1000)}`;
        const nextMeta: CanvasItem['metadata'] = {
          ...source.metadata,
          stage: nextStage,
          promotedFrom: source.id,
        };
        delete nextMeta.locked;
        const nextItem: CanvasItem = {
          ...source,
          id: nextId,
          position: { x: source.position.x + source.size.width + 90, y: source.position.y },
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
        const now = Date.now();
        const branchId = `branch-${now}-${Math.floor(Math.random() * 1000)}`;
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

      const api: StageWorkflowApi = {
        stages: LATTICE_STAGE_TRACKS,
        getNextStage: getNextLatticeStage,
        computeSwimlaneFrame: computeCanvasSwimlaneFrame,
        computeNextLaneSlot: (lane, items) => computeNextLaneSlot(lane, items),
        computeSwimlaneArrangePatches,
        advanceItemStage,
        branchItem,
      };

      ctx.provide('stageWorkflow', null);
      ctx.set('stageWorkflow', api);

      const disposeAdvance = ctx.ui.registerContextMenuItem({
        id: 'lattice-advance-stage',
        label: '推进到下一阶段',
        hint: '00→05',
        order: 15,
        group: 'edit',
        when: ({ items }) => items.length === 1 && items[0]!.kind !== 'group',
        resolveHint: ({ items }) => {
          const source = items[0];
          if (!source) {
            return '00→05';
          }
          const currentStage =
            typeof source.metadata.stage === 'string' ? source.metadata.stage : undefined;
          const nextStage = getNextLatticeStage(currentStage);
          const curIdx = currentStage ? LATTICE_STAGE_TRACKS.indexOf(currentStage) : -1;
          const nextIdx = LATTICE_STAGE_TRACKS.indexOf(nextStage);
          if (currentStage === nextStage) {
            return '终';
          }
          const fromCode = curIdx >= 0 ? `0${curIdx}` : '00';
          const toCode = nextIdx >= 0 ? `0${nextIdx}` : '01';
          return `${fromCode}→${toCode}`;
        },
        isDisabled: ({ items }) => {
          const source = items[0];
          if (!source) {
            return true;
          }
          const currentStage =
            typeof source.metadata.stage === 'string' ? source.metadata.stage : undefined;
          return getNextLatticeStage(currentStage) === currentStage;
        },
        onSelect: (targetIds) => {
          const itemId = targetIds[0];
          if (itemId) {
            advanceItemStage(itemId);
          }
        },
      });

      const disposeBranch = ctx.ui.registerContextMenuItem({
        id: 'lattice-branch-item',
        label: '复制创建分支',
        hint: '分支',
        order: 16,
        group: 'edit',
        when: ({ items }) => items.length === 1 && items[0]!.kind !== 'group',
        onSelect: (targetIds) => {
          const itemId = targetIds[0];
          if (itemId) {
            branchItem(itemId);
          }
        },
      });

      return () => {
        disposeBranch();
        disposeAdvance();
      };
    });
  },
};

export { featureStageWorkflowManifest } from './manifest';
export { LATTICE_STAGE_TRACKS, getNextLatticeStage } from './logic/stages';
export {
  computeCanvasSwimlaneFrame,
  computeNextLaneSlot,
  computeSwimlaneArrangePatches,
  isSwimlaneStageableItem,
  resolveItemStage,
} from './logic/swimlanes';
export type { StageWorkflowApi, SwimlaneColumnRect, SwimlaneFrameLayout } from './types';
