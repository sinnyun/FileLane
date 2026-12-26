import type { FrontendPluginDefinition } from '@core/kernel/types';
import type { CanvasItem, CanvasRelation } from '@shared/domain';
import { getNextLatticeStage } from './components/nodes/helpers';
import { ReactFlowWorkspace } from './components/ReactFlowWorkspace';
import { workspaceReactFlowManifest } from './manifest';

export const workspaceReactFlowPlugin: FrontendPluginDefinition = {
  manifest: workspaceReactFlowManifest,
  apply(ctx) {
    ctx.effect(() => {
      const disposeWorkspace = ctx.workspace.registerWorkspace(workspaceReactFlowManifest.id, {
        id: workspaceReactFlowManifest.id,
        label: workspaceReactFlowManifest.name,
        component: ReactFlowWorkspace,
      });

      const disposeAdvance = ctx.ui.registerContextMenuItem({
        id: 'lattice-advance-stage',
        label: '推进到下一阶段',
        hint: '00→05',
        order: 15,
        onSelect: (targetIds) => {
          const itemId = targetIds[0];
          if (!itemId) {
            return;
          }
          const stateSnap = ctx.canvasState.getState();
          const source = stateSnap.items.get(itemId);
          if (!source) {
            return;
          }
          const currentStage =
            typeof source.metadata.stage === 'string' ? source.metadata.stage : undefined;
          const nextStage = getNextLatticeStage(currentStage);
          if (nextStage === currentStage) {
            ctx.ui.pushToast(`已处于最终阶段「${nextStage}」`, 'info', 1800);
            return;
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
        },
      });

      const disposeBranch = ctx.ui.registerContextMenuItem({
        id: 'lattice-branch-item',
        label: '复制创建分支',
        hint: '分支',
        order: 16,
        onSelect: (targetIds) => {
          const itemId = targetIds[0];
          if (!itemId) {
            return;
          }
          const stateSnap = ctx.canvasState.getState();
          const source = stateSnap.items.get(itemId);
          if (!source) {
            return;
          }
          const now = Date.now();
          const branchId = `branch-${now}-${Math.floor(Math.random() * 1000)}`;
          const branchMeta: CanvasItem['metadata'] = {
            ...source.metadata,
            branchedFrom: source.id,
          };
          delete branchMeta.locked;
          const branchItem: CanvasItem = {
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
          ctx.canvasState.commitGraph({ upserts: [branchItem], relations: nextRelations });
          ctx.canvasState.setSelection([branchId], false);
          ctx.ui.pushToast(`已从「${source.title}」创建分支并建立连线`, 'success', 2200);
        },
      });

      const disposeToggleLock = ctx.ui.registerContextMenuItem({
        id: 'lattice-toggle-lock',
        label: '锁定 / 解锁',
        hint: 'Lock',
        order: 18,
        onSelect: (targetIds) => {
          if (targetIds.length === 0) {
            return;
          }
          const items = ctx.canvasState.getState().items;
          const targets = targetIds
            .map((id) => items.get(id))
            .filter((item): item is CanvasItem => Boolean(item));
          if (targets.length === 0) {
            return;
          }
          const shouldUnlock = targets.every((item) => item.metadata.locked === true);
          const patches = targets.map((item) => {
            const nextMeta = { ...item.metadata };
            if (shouldUnlock) {
              delete nextMeta.locked;
            } else {
              nextMeta.locked = true;
            }
            return { id: item.id, metadata: nextMeta };
          });
          ctx.canvasState.commitGraph({ patches });
          ctx.ui.pushToast(
            targets.length === 1
              ? shouldUnlock
                ? `已解锁「${targets[0]!.title}」`
                : `已锁定「${targets[0]!.title}」`
              : shouldUnlock
                ? `已解锁 ${targets.length} 个节点`
                : `已锁定 ${targets.length} 个节点`,
            'info',
            1800,
          );
        },
      });

      return () => {
        disposeToggleLock();
        disposeAdvance();
        disposeBranch();
        disposeWorkspace();
      };
    });
  },
};

export { workspaceReactFlowManifest } from './manifest';
export type {
  CanvasEdgeData,
  CanvasFlowEdge,
  CanvasFlowNode,
  CanvasItemNodeData,
  ContainerSize,
  ExpandArchiveHandler,
  RfViewportInput,
} from './types';
export {
  EDGE_MARKER_END,
  MAX_FOLDER_CARD_PREVIEWS,
  computeViewportBounds,
  toFlowEdges,
  toFlowNodes,
  toViewport,
  withPreservedMeasured,
} from './logic/converters';
export type { FlowEdgeRenderOptions, FlowNodeRenderOptions } from './logic/converters';
export {
  EMPTY_LINEAGE_VIEW,
  LINEAGE_NODE_DIM_OPACITY,
  LINEAGE_RELATION_DIM_OPACITY,
  buildLineageView,
  lineageNodeOpacity,
  lineageNodeRole,
  lineageRelationOpacity,
} from './logic/lineage';
export type {
  LineageNodeHighlight,
  LineageNodeRole,
  LineageNodeStyle,
  LineagePayloadLike,
  LineageRelationHighlight,
  LineageRelationRole,
  LineageRelationStyle,
  LineageView,
} from './logic/lineage';
export { computeVisibleGraph, visibleGraphsEqual } from './logic/visibility';
export type { CollapsedRenderInfo, VisibleGraph } from './logic/visibility';
export {
  SCHEMA_DEFAULT_PORT_COLOR,
  SCHEMA_HEADER_HEIGHT,
  SCHEMA_MIN_CARD_HEIGHT,
  SCHEMA_PORT_COLORS,
  SCHEMA_ROW_HEIGHT,
  buildSchemaCardLayout,
  hasDefaultSchemaPorts,
  schemaPortColor,
} from './logic/schemaCards';
export type {
  SchemaCardLayout,
  SchemaCardPortLayout,
  SchemaCardRowLayout,
} from './logic/schemaCards';
export { getFileRelationCardService, getFolderContainerService } from './logic/services';
export type {
  CardPortLike,
  CardRowLike,
  CollapsedInfoLike,
  FileRelationCardServiceLike,
  FolderContainerServiceLike,
  ProxiedRelationLike,
  RelationCardModelLike,
} from './logic/services';
export {
  DEFAULT_PORT_COLOR,
  INPUT_PORT_ACCEPTED_KINDS,
  INPUT_PORT_TOOLTIP,
  INSERTED_NODE_SIZE,
  INSERTED_NODE_TITLE,
  KIND_PORT_COLORS,
  OUTPUT_PORT_TOOLTIP,
  OUTPUT_PORT_TYPES,
  RELATION_KINDS,
  RELATION_KIND_COLORS,
  RELATION_KIND_EDGE_TYPES,
  RELATION_KIND_EDGE_TYPES as RELATION_EDGE_TYPES,
  createInsertedNoteItem,
  cycleRelationKind,
  getPortColor,
  isRelationKind,
  readRelationEdgeData,
  relationKindToEdgeType,
} from './logic/edgeMeta';
export type { RelationEdgeData, RelationEdgeType } from './logic/edgeMeta';
export {
  buildOrthogonalPath,
  collectObstacleRects,
  computeEdgeCorridor,
  pointsToSvgPath,
  polylineMidpoint,
  rectIntersectsCorridor,
  toOrthogonalSide,
} from './logic/orthogonal';
export type {
  ObstacleCorridor,
  ObstacleRect,
  OrthogonalPathInput,
  OrthogonalPathResult,
  OrthogonalSide,
} from './logic/orthogonal';
export { snapDragPositions, unionRects } from './logic/snap';
export type { DragSnapInput, DragSnapResult, SnapRect, SnapSize } from './logic/snap';
export {
  GROUP_LIKE_KINDS,
  computeReparents,
  countChildrenByGroup,
  findContainingGroup,
  isGroupLikeKind,
} from './logic/groups';
export type { MovedNodeSnapshot, ReparentRequest } from './logic/groups';
export {
  DEFAULT_SUBFOLDER_NODE_HEIGHT,
  DEFAULT_SUBFOLDER_NODE_WIDTH,
  SUBFOLDER_COLUMN_GAP,
  SUBFOLDER_ROW_GAP,
  buildCloseSubFolderPlan,
  buildOpenSubFolderPlan,
  computeSubfolderTreeLayout,
  findSubfolderTreeRoot,
  getExpandedSubFolderKeys,
} from './logic/subfolderFlow';
export type { CloseSubFolderPlan, OpenSubFolderPlan } from './logic/subfolderFlow';
export {
  EMPTY_WORKSPACE_ACTIONS,
  WorkspaceActionsContext,
  useWorkspaceActions,
} from './types/workspaceActions';
export type { WorkspaceActions } from './types/workspaceActions';
