import type { FrontendPluginDefinition } from '@core/kernel/types';
import type { CanvasItem, CanvasRelation, CanvasRelationKind } from '@shared/domain';
import { IPC_COMMANDS } from '@shared/protocol';
import {
  DEFAULT_COLLISION_GAP,
  computeCollisionAvoidancePatches,
  getDirectorySizeForCount,
} from './logic/directorySize';
import { createInsertedNoteItem } from './logic/edgeMeta';
import { LATTICE_STAGE_TRACKS, getNextLatticeStage } from './components/nodes/helpers';
import { ReactFlowWorkspace } from './components/ReactFlowWorkspace';
import { workspaceReactFlowManifest } from './manifest';

function readNoteContent(item: CanvasItem): string {
  for (const val of [item.metadata.content, item.metadata.summary, item.metadata.excerpt]) {
    if (typeof val === 'string' && val.trim().length > 0) {
      return val;
    }
  }
  return '';
}

function writeClipboardText(text: string): Promise<void> {
  if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
    return navigator.clipboard.writeText(text);
  }
  return Promise.reject(new Error('当前环境不支持剪贴板写入'));
}

export const workspaceReactFlowPlugin: FrontendPluginDefinition = {
  manifest: workspaceReactFlowManifest,
  apply(ctx) {
    ctx.effect(() => {
      const disposeWorkspace = ctx.workspace.registerWorkspace(workspaceReactFlowManifest.id, {
        id: workspaceReactFlowManifest.id,
        label: workspaceReactFlowManifest.name,
        component: ReactFlowWorkspace,
      });

      const disposeQuickLook = ctx.ui.registerContextMenuItem({
        id: 'rf-node-quicklook',
        label: '快速预览',
        hint: 'Space',
        order: 3,
        group: 'inspect',
        when: ({ items }) =>
          items.length === 1 &&
          (items[0]!.kind === 'image' ||
            items[0]!.kind === 'file' ||
            items[0]!.kind === 'note' ||
            items[0]!.kind === 'archive'),
        onSelect: (targetIds) => {
          const itemId = targetIds[0];
          const item = itemId ? ctx.canvasState.getState().items.get(itemId) : undefined;
          if (!item) {
            return;
          }
          void ctx.bridge.invoke('host:open-quicklook', { item }).catch((err: unknown) => {
            const msg = err instanceof Error ? err.message : String(err);
            ctx.ui.pushToast(`无法打开预览：${msg}`, 'error', 2400);
          });
        },
      });

      const disposeExpandArchive = ctx.ui.registerContextMenuItem({
        id: 'rf-archive-expand',
        label: '展开压缩包',
        order: 4,
        group: 'inspect',
        when: ({ items }) =>
          items.length === 1 &&
          items[0]!.kind === 'archive' &&
          Boolean(items[0]!.sourcePath ?? items[0]!.archiveSource?.archivePath),
        onSelect: (targetIds) => {
          const itemId = targetIds[0];
          const item = itemId ? ctx.canvasState.getState().items.get(itemId) : undefined;
          const archivePath = item ? (item.sourcePath ?? item.archiveSource?.archivePath) : null;
          if (!item || !archivePath) {
            return;
          }
          ctx.emit('intent:expand-archive', { itemId: item.id, archivePath });
        },
      });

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
        group: 'edit',
        when: ({ items }) => items.length === 1 && items[0]!.kind !== 'group',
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

      const disposeCopyPath = ctx.ui.registerContextMenuItem({
        id: 'rf-node-copy-path',
        label: '复制文件路径',
        order: 21,
        group: 'utility',
        when: ({ items }) =>
          items.length === 1 &&
          typeof items[0]!.sourcePath === 'string' &&
          items[0]!.sourcePath.length > 0,
        onSelect: (targetIds) => {
          const itemId = targetIds[0];
          const sourcePath = itemId ? ctx.canvasState.getState().items.get(itemId)?.sourcePath : null;
          if (!sourcePath) {
            return;
          }
          void writeClipboardText(sourcePath)
            .then(() => {
              ctx.ui.pushToast('已复制文件路径', 'success', 1600);
            })
            .catch(() => {
              ctx.ui.pushToast(`路径：${sourcePath}`, 'info', 2600);
            });
        },
      });

      const disposeCopyNote = ctx.ui.registerContextMenuItem({
        id: 'rf-node-copy-note',
        label: '复制笔记内容',
        order: 22,
        group: 'utility',
        when: ({ items }) =>
          items.length === 1 &&
          items[0]!.kind === 'note' &&
          readNoteContent(items[0]!).length > 0,
        onSelect: (targetIds) => {
          const itemId = targetIds[0];
          const item = itemId ? ctx.canvasState.getState().items.get(itemId) : undefined;
          const content = item ? readNoteContent(item) : '';
          if (!content) {
            return;
          }
          void writeClipboardText(content)
            .then(() => {
              ctx.ui.pushToast('已复制笔记内容', 'success', 1600);
            })
            .catch(() => {
              ctx.ui.pushToast('剪贴板不可用，无法复制笔记内容', 'warning', 2200);
            });
        },
      });

      const disposeToggleLock = ctx.ui.registerContextMenuItem({
        id: 'lattice-toggle-lock',
        label: '锁定 / 解锁',
        hint: 'Lock',
        order: 75,
        group: 'lock',
        when: ({ targetIds }) => targetIds.length > 0,
        resolveLabel: ({ items }) => {
          if (items.length === 0) {
            return '锁定';
          }
          const allLocked = items.every((item) => item.metadata.locked === true);
          if (items.length === 1) {
            return allLocked ? '解锁' : '锁定';
          }
          return allLocked ? `解锁所选 (${items.length})` : `锁定所选 (${items.length})`;
        },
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
          const upserts = targets.map((item) => {
            const nextMeta = { ...item.metadata };
            if (shouldUnlock) {
              delete nextMeta.locked;
            } else {
              nextMeta.locked = true;
            }
            return { ...item, metadata: nextMeta };
          });
          ctx.canvasState.commitGraph({ upserts });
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

      const disposeFitContent = ctx.ui.registerContextMenuItem({
        id: 'folder-fit-content',
        label: '适应内容大小',
        hint: 'Auto',
        order: 26,
        group: 'container',
        when: ({ items }) => items.some((item) => item.kind === 'folder' || item.kind === 'group'),
        isDisabled: ({ items }) => {
          const containers = items.filter((item) => item.kind === 'folder' || item.kind === 'group');
          return containers.length > 0 && containers.every((item) => item.metadata.locked === true);
        },
        onSelect: (targetIds) => {
          const stateSnap = ctx.canvasState.getState();
          const patches: Array<{ id: string } & Partial<CanvasItem>> = [];
          const patchedIds = new Set<string>();
          let fittedCount = 0;

          for (const id of targetIds) {
            const folder = stateSnap.items.get(id);
            if (!folder || (folder.kind !== 'folder' && folder.kind !== 'group')) {
              continue;
            }
            if (folder.metadata.locked === true) {
              continue;
            }
            let directCount = 0;
            for (const candidate of stateSnap.items.values()) {
              if (candidate.parentGroupId === folder.id) {
                directCount += 1;
              }
            }
            if (directCount === 0 && typeof folder.metadata.indexedCount === 'number') {
              directCount = folder.metadata.indexedCount;
            }
            const targetSize = getDirectorySizeForCount(directCount);
            const nextMeta = { ...folder.metadata, sizePolicy: 'auto' as const };
            patches.push({ id: folder.id, size: targetSize, metadata: nextMeta });
            patchedIds.add(folder.id);
            const avoidance = computeCollisionAvoidancePatches(
              stateSnap.items,
              folder.id,
              folder.position,
              targetSize,
              DEFAULT_COLLISION_GAP,
            );
            for (const p of avoidance) {
              if (!patchedIds.has(p.id)) {
                patches.push(p);
                patchedIds.add(p.id);
              }
            }
            fittedCount += 1;
          }

          if (patches.length === 0) {
            ctx.ui.pushToast('请选择未锁定的文件夹卡片后再适应内容大小', 'info', 1800);
            return;
          }
          ctx.canvasState.commitGraph({ patches });
          ctx.ui.pushToast(`已将 ${fittedCount} 个文件夹恢复为自动分档尺寸`, 'success', 1800);
        },
      });

      const disposeRename = ctx.ui.registerContextMenuItem({
        id: 'rf-node-rename',
        label: '重命名',
        hint: 'F2',
        order: 13,
        group: 'edit',
        when: ({ items }) => items.length === 1,
        isDisabled: ({ items }) => items[0]?.metadata.locked === true,
        onSelect: (targetIds) => {
          const itemId = targetIds[0];
          if (itemId) {
            ctx.ui.openRenameDialog(itemId);
          }
        },
      });

      const disposeReveal = ctx.ui.registerContextMenuItem({
        id: 'rf-node-reveal',
        label: '在文件管理器中定位',
        order: 20,
        group: 'utility',
        when: ({ items }) =>
          items.length === 1 &&
          typeof items[0]!.sourcePath === 'string' &&
          items[0]!.sourcePath.length > 0,
        resolveLabel: ({ items }) =>
          items[0]?.kind === 'folder' || items[0]?.kind === 'group'
            ? '在文件管理器中打开'
            : '在文件管理器中定位',
        onSelect: (targetIds) => {
          const itemId = targetIds[0];
          const sourcePath = itemId
            ? ctx.canvasState.getState().items.get(itemId)?.sourcePath
            : null;
          if (!sourcePath) {
            return;
          }
          void ctx.bridge
            .invoke(IPC_COMMANDS.FS_REVEAL_ENTRY, { path: sourcePath })
            .catch((err: unknown) => {
              const msg = err instanceof Error ? err.message : String(err);
              ctx.ui.pushToast(`无法打开文件管理器：${msg}`, 'warning', 2600);
            });
        },
      });

      const relationKindOptions: Array<{
        kind: CanvasRelationKind;
        label: string;
        order: number;
      }> = [
        { kind: 'link', label: '设为 关联 (link)', order: 10 },
        { kind: 'reference', label: '设为 引用 (reference)', order: 11 },
        { kind: 'contains', label: '设为 包含 (contains)', order: 12 },
        { kind: 'derived', label: '设为 衍生 (derived)', order: 13 },
      ];
      const edgeDisposers: Array<() => void> = relationKindOptions.map(({ kind, label, order }) =>
        ctx.ui.registerContextMenuItem({
          id: `rf-edge-kind-${kind}`,
          label,
          order,
          scope: 'edge',
          group: 'edge-kind',
          when: ({ relation }) => relation !== null,
          isChecked: ({ relation }) => relation?.kind === kind,
          isDisabled: ({ relation }) => {
            if (!relation || relation.kind === kind) {
              return false;
            }
            return (
              ctx.canvasState.validateConnection({
                sourceId: relation.sourceId,
                targetId: relation.targetId,
                kind,
                sourceHandle: relation.sourceHandle ?? null,
                targetHandle: relation.targetHandle ?? null,
                excludeRelationId: relation.id,
              }) !== true
            );
          },
          onSelect: (_targetIds, menuCtx) => {
            const relId = menuCtx?.edgeId;
            if (!relId) {
              return;
            }
            const stateSnap = ctx.canvasState.getState();
            const existing = stateSnap.relations.get(relId);
            if (!existing || existing.kind === kind) {
              return;
            }
            const verdict = ctx.canvasState.validateConnection({
              sourceId: existing.sourceId,
              targetId: existing.targetId,
              kind,
              sourceHandle: existing.sourceHandle ?? null,
              targetHandle: existing.targetHandle ?? null,
              excludeRelationId: existing.id,
            });
            if (verdict !== true) {
              ctx.emit('canvas:connection-rejected', {
                sourceId: existing.sourceId,
                targetId: existing.targetId,
                reason: verdict,
              });
              ctx.ui.pushToast(`无法切换为 ${kind}：${verdict}`, 'warning', 2400);
              return;
            }
            const next = Array.from(stateSnap.relations.values()).map((r) =>
              r.id === relId ? { ...r, kind } : r,
            );
            ctx.emit('intent:set-relations', { relations: next });
          },
        }),
      );

      edgeDisposers.push(
        ctx.ui.registerContextMenuItem({
          id: 'rf-edge-edit-label',
          label: '编辑连线标签',
          order: 20,
          scope: 'edge',
          group: 'edge-edit',
          when: ({ relation }) => relation !== null,
          onSelect: (_targetIds, menuCtx) => {
            const relId = menuCtx?.edgeId;
            if (relId) {
              ctx.ui.openEdgeLabelDialog(relId);
            }
          },
        }),
        ctx.ui.registerContextMenuItem({
          id: 'rf-edge-insert-note',
          label: '在连线上插入节点',
          order: 21,
          scope: 'edge',
          group: 'edge-edit',
          when: ({ relation }) => relation !== null,
          onSelect: (_targetIds, menuCtx) => {
            const relId = menuCtx?.edgeId;
            if (!relId) {
              return;
            }
            const stateSnap = ctx.canvasState.getState();
            const rel = stateSnap.relations.get(relId);
            if (!rel) {
              return;
            }
            const src = stateSnap.items.get(rel.sourceId);
            const tgt = stateSnap.items.get(rel.targetId);
            const center =
              src && tgt
                ? {
                    x: (src.position.x + src.size.width / 2 + tgt.position.x + tgt.size.width / 2) / 2,
                    y: (src.position.y + src.size.height / 2 + tgt.position.y + tgt.size.height / 2) / 2,
                  }
                : { x: 160, y: 120 };
            ctx.emit('intent:insert-on-relation', {
              relationId: relId,
              item: createInsertedNoteItem(center),
            });
          },
        }),
        ctx.ui.registerContextMenuItem({
          id: 'rf-edge-reverse',
          label: '反转连线方向',
          order: 22,
          scope: 'edge',
          group: 'edge-edit',
          when: ({ relation }) => relation !== null,
          onSelect: (_targetIds, menuCtx) => {
            const relId = menuCtx?.edgeId;
            if (!relId) {
              return;
            }
            const stateSnap = ctx.canvasState.getState();
            const existing = stateSnap.relations.get(relId);
            if (!existing) {
              return;
            }
            const verdict = ctx.canvasState.validateConnection({
              sourceId: existing.targetId,
              targetId: existing.sourceId,
              kind: existing.kind,
              sourceHandle: existing.targetHandle ?? null,
              targetHandle: existing.sourceHandle ?? null,
              excludeRelationId: existing.id,
            });
            if (verdict !== true) {
              ctx.emit('canvas:connection-rejected', {
                sourceId: existing.targetId,
                targetId: existing.sourceId,
                reason: verdict,
              });
              ctx.ui.pushToast(`无法反转连线：${verdict}`, 'warning', 2400);
              return;
            }
            const next = Array.from(stateSnap.relations.values()).map((r) =>
              r.id === relId
                ? {
                    ...r,
                    sourceId: existing.targetId,
                    targetId: existing.sourceId,
                    sourceHandle: existing.targetHandle ?? null,
                    targetHandle: existing.sourceHandle ?? null,
                  }
                : r,
            );
            ctx.emit('intent:set-relations', { relations: next });
            ctx.ui.pushToast('已反转连线方向', 'success', 1600);
          },
        }),
        ctx.ui.registerContextMenuItem({
          id: 'rf-edge-delete',
          label: '删除连线',
          hint: 'Del',
          order: 90,
          scope: 'edge',
          group: 'edge-danger',
          danger: true,
          when: ({ relation }) => relation !== null,
          onSelect: (_targetIds, menuCtx) => {
            const relId = menuCtx?.edgeId;
            if (relId) {
              ctx.emit('intent:remove-relations', { ids: [relId] });
            }
          },
        }),
      );

      return () => {
        for (const dispose of edgeDisposers) {
          dispose();
        }
        disposeReveal();
        disposeRename();
        disposeFitContent();
        disposeToggleLock();
        disposeCopyNote();
        disposeCopyPath();
        disposeBranch();
        disposeAdvance();
        disposeExpandArchive();
        disposeQuickLook();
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
  AUTO_FIT_GRID_METRICS,
  DEFAULT_COLLISION_GAP,
  DIRECTORY_EMPTY_HEIGHT,
  DIRECTORY_EMPTY_WIDTH,
  DIRECTORY_MAX_HEIGHT,
  DIRECTORY_MAX_VISIBLE_COLUMNS,
  DIRECTORY_MAX_VISIBLE_ITEMS,
  DIRECTORY_MAX_VISIBLE_ROWS,
  DIRECTORY_MAX_WIDTH,
  DIRECTORY_MIN_HEIGHT,
  DIRECTORY_MIN_WIDTH,
  clampDirectorySize,
  computeCollisionAvoidancePatches,
  computeDirectoryScrollInfo,
  getDirectorySizeForCount,
  getDirectoryTier,
  isDirectoryAutoSized,
  planAutoSizeAction,
  readDirectorySizePolicy,
} from './logic/directorySize';
export type {
  AutoSizeAction,
  DirectoryScrollInfo,
  DirectorySizePolicy,
  DirectorySizeTier,
} from './logic/directorySize';
export {
  INTERACTION_PROFILES,
  PROFILE_STORAGE_KEY,
  buildWireDroppedItem,
  getInteractionProfile,
  getWireDropCandidates,
  loadSavedProfileId,
  saveProfileId,
} from './logic/profile';
export type {
  InteractionProfile,
  InteractionProfileId,
  WireDropCandidate,
} from './logic/profile';
export {
  LINEAGE_LAYER_META,
  buildBottomLineageSnapshot,
  classifyRelationLayer,
  deriveDirectoryPairs,
  extractParentDirLabel,
} from './logic/bottomLineage';
export type {
  BottomLineageEdge,
  BottomLineageNode,
  BottomLineageSnapshot,
  DirectoryFilePair,
  DirectoryPairGroup,
  LineageSemanticLayer,
} from './logic/bottomLineage';
export {
  EMPTY_WORKSPACE_ACTIONS,
  WorkspaceActionsContext,
  useWorkspaceActions,
} from './types/workspaceActions';
export type { WorkspaceActions } from './types/workspaceActions';
