import { LinkIcon, NetworkIcon, EyeIcon, ArchiveIcon } from '@shared/icons';
import { ProjectCanvasCommandHost } from '@core/shell/ProjectCanvasCommands';
import {isSystemQuickLookItem,openQuickLook,openSystemQuickLook} from '@core/services/quickLook';
import { getFolderPlacementService } from '@core/services/folderPlacement.service';
import { createElement } from 'react';
import { EdgeAppearanceToolbar } from './components/EdgeAppearanceToolbar';
import { closeOpenFolderDisplay, hasOpenFolderDisplay } from './components/folderDisplayDisclosure';
import {canvasSettings} from './settings';
import type { FrontendPluginDefinition } from '@core/kernel/types';
import { ReactFlowWorkspace } from './components/ReactFlowWorkspace';
import { workspaceReactFlowManifest } from './manifest';

export const workspaceReactFlowPlugin: FrontendPluginDefinition = {
  inject: {
    assist: { required: true },
    bridge: { required: true },
    canvasState: { required: true },
    tasks: { required: true },
    ui: { required: true },
    floatingPanels: { required: true },
    folderPlacement: { required: false },
    workspace: { required: true },
    projectIntelligence: { required: false },
    folderContainer: { required: false },
    folderPane: { required: false },
    folderWorkbench: { required: false },
    canvasProfile: { required: false },
    lineagePanel: { required: false },
    fileRelationCard: { required: false },
  },
  manifest: workspaceReactFlowManifest,
  settings:canvasSettings,
  apply(ctx) {
    ctx.effect(() => {
      const disposeWorkspace = ctx.workspace.registerWorkspace(workspaceReactFlowManifest.id, {
        id: workspaceReactFlowManifest.id,
        label: workspaceReactFlowManifest.name,
        component: ReactFlowWorkspace,
      });

      const disposeCommandHost = ctx.ui.registerWorkspaceContribution({
        id: 'reactflow.project-canvas-commands',
        region: 'toolbar',
        workspaces: ['project'],
        order: 10,
        component: ProjectCanvasCommandHost,
      });

      const disposeEdgeAppearance = ctx.ui.registerToolbarAction({
        id: 'canvas-edge-appearance',
        group: '连线与关联',
        label: '连线样式', icon: LinkIcon, groupIcon: NetworkIcon,
        order: 29,
        render: () => createElement(EdgeAppearanceToolbar, { ctx }),
      });

      const disposeFolderDisplayEscape = ctx.ui.registerCommand({
        id: 'reactflow.folder-display-escape',
        label: '关闭文件夹排列与显示',
        matches: event => event.key === 'Escape' && !event.repeat && hasOpenFolderDisplay(),
        execute: closeOpenFolderDisplay,
      });

      const disposeFolderPlacementEscape = ctx.ui.registerCommand({
        id: 'reactflow.folder-placement-escape',
        label: '取消文件夹放置',
        matches: event => event.key === 'Escape' && !event.repeat && Boolean(getFolderPlacementService(ctx)?.getPending()),
        execute: () => getFolderPlacementService(ctx)?.cancel(),
      });

      const disposeQuickLook = ctx.ui.registerContextMenuItem({
        id: 'rf-node-quicklook',
        label: '快速预览', icon: EyeIcon,
        hint: 'Space',
        order: 3,
        group: 'inspect',
        when: ({ items, hasFileMenu }) =>
          !hasFileMenu && items.length === 1 && isSystemQuickLookItem(items[0]),
        onSelect: (targetIds) => {
          const itemId = targetIds[0];
          const item = itemId ? ctx.canvasState.getState().items.get(itemId) : undefined;
          if (isSystemQuickLookItem(item)) void openSystemQuickLook(ctx,item.sourcePath);
        },
      });
      // Explicit internal viewing remains available for virtual/note nodes;
      // it is not a fallback for a missing system previewer or a Space shortcut.
      const disposeInternalLook=ctx.ui.registerContextMenuItem({
        id:'rf-node-internal-preview',label:'内置预览', icon: EyeIcon,order:4,group:'inspect',
        when:({items,hasFileMenu})=>!hasFileMenu&&items.length===1&&!isSystemQuickLookItem(items[0])&&
          (items[0]?.kind==='note'||Boolean(items[0]?.archiveSource)),
        onSelect:(ids)=>{const item=ids[0]?ctx.canvasState.getState().items.get(ids[0]):undefined;
          if(item)void openQuickLook(ctx,item);},
      });

      const disposeExpandArchive = ctx.ui.registerContextMenuItem({
        id: 'rf-archive-expand',
        label: '展开压缩包', icon: ArchiveIcon,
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

      return () => {
        disposeExpandArchive();
        disposeFolderPlacementEscape();
        disposeFolderDisplayEscape();
        disposeQuickLook();
        disposeInternalLook();
        disposeEdgeAppearance();
        disposeCommandHost();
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

export default workspaceReactFlowPlugin;
