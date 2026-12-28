import type { FrontendPluginDefinition } from '@core/kernel/types';
import { stageCommands } from '@core/services/stageCommands';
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
      const {advanceItemStage,branchItem} = stageCommands(ctx);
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
