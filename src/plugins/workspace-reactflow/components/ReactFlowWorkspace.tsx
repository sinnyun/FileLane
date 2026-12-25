import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';
import {
  Background,
  BackgroundVariant,
  Controls,
  MiniMap,
  ReactFlow,
  type NodeTypes,
  type OnConnect,
  type OnNodeDrag,
  type OnNodesChange,
  type OnNodesDelete,
  type OnSelectionChangeParams,
  type Viewport as RfViewport,
} from '@xyflow/react';
import '@xyflow/react/dist/style.css';
import type { WorkspaceComponentProps } from '@core/services/workspace.service';
import { toFlowEdges, toFlowNodes, toViewport } from '../logic/converters';
import type { CanvasFlowNode } from '../types';
import { CanvasItemNode } from './CanvasNodes';
import './ReactFlowWorkspace.css';

const NODE_TYPES: NodeTypes = {
  canvasItem: CanvasItemNode,
};

function selectionSetsEqual(a: ReadonlySet<string>, b: readonly string[]): boolean {
  if (a.size !== b.length) {
    return false;
  }
  for (const id of b) {
    if (!a.has(id)) {
      return false;
    }
  }
  return true;
}

export function ReactFlowWorkspace({ ctx }: WorkspaceComponentProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);

  const subscribe = useCallback(
    (onStoreChange: () => void) => ctx.canvasState.subscribe(onStoreChange),
    [ctx],
  );
  const getSnapshot = useCallback(() => ctx.canvasState.getState(), [ctx]);
  const state = useSyncExternalStore(subscribe, getSnapshot, getSnapshot);

  const handleExpandArchive = useCallback(
    (itemId: string, archivePath: string) => {
      ctx.emit('intent:expand-archive', { itemId, archivePath });
    },
    [ctx],
  );

  const [nodes, setNodes] = useState<CanvasFlowNode[]>(() =>
    toFlowNodes(state.items, state.selection, handleExpandArchive),
  );

  useEffect(() => {
    return ctx.canvasState.subscribe((next, prev) => {
      if (next.items !== prev.items || next.selection !== prev.selection) {
        setNodes(toFlowNodes(next.items, next.selection, handleExpandArchive));
      }
    });
  }, [ctx, handleExpandArchive]);

  const edges = useMemo(() => toFlowEdges(state.relations), [state.relations]);

  const handleNodesChange: OnNodesChange<CanvasFlowNode> = useCallback((changes) => {
    setNodes((prev) => changes.applyTo(prev));
  }, []);

  const handleNodeDragStop: OnNodeDrag<CanvasFlowNode> = useCallback(
    (_event, _node, draggedNodes) => {
      if (draggedNodes.length === 0) {
        return;
      }
      ctx.emit('intent:move-items', {
        moves: draggedNodes.map((n) => ({
          id: n.id,
          position: { x: n.position.x, y: n.position.y },
        })),
      });
    },
    [ctx],
  );

  const handleConnect: OnConnect = useCallback(
    (connection) => {
      if (!connection.source || !connection.target) {
        return;
      }
      ctx.emit('intent:connect-items', {
        sourceId: connection.source,
        targetId: connection.target,
      });
    },
    [ctx],
  );

  const handleSelectionChange = useCallback(
    ({ nodes: selectedNodes }: OnSelectionChangeParams<CanvasFlowNode>) => {
      const selectedIds = selectedNodes.map((n) => n.id);
      const currentSelection = ctx.canvasState.getState().selection;
      if (selectionSetsEqual(currentSelection, selectedIds)) {
        return;
      }
      ctx.emit('intent:select-items', { ids: selectedIds, additive: false });
    },
    [ctx],
  );

  const handleNodesDelete: OnNodesDelete<CanvasFlowNode> = useCallback(
    (deleted) => {
      if (deleted.length === 0) {
        return;
      }
      ctx.emit('intent:remove-items', {
        ids: deleted.map((n) => n.id),
      });
    },
    [ctx],
  );

  const emitViewportChanged = useCallback(
    (rfViewport: RfViewport) => {
      const rect = containerRef.current?.getBoundingClientRect();
      const width = rect && rect.width > 0 ? rect.width : state.viewport.width;
      const height = rect && rect.height > 0 ? rect.height : state.viewport.height;
      ctx.emit('viewport:changed', {
        viewport: toViewport(rfViewport, { width, height }),
      });
    },
    [ctx, state.viewport.height, state.viewport.width],
  );

  const handleMove = useCallback(
    (_event: MouseEvent | TouchEvent | null, rfViewport: RfViewport) => {
      emitViewportChanged(rfViewport);
    },
    [emitViewportChanged],
  );

  const handleMoveEnd = useCallback(
    (_event: MouseEvent | TouchEvent | null, rfViewport: RfViewport) => {
      emitViewportChanged(rfViewport);
    },
    [emitViewportChanged],
  );

  return (
    <div className="fl-rf-workspace" ref={containerRef}>
      <ReactFlow
        nodes={nodes}
        edges={edges}
        nodeTypes={NODE_TYPES}
        onlyRenderVisibleElements
        onNodesChange={handleNodesChange}
        onNodeDragStop={handleNodeDragStop}
        onConnect={handleConnect}
        onSelectionChange={handleSelectionChange}
        onNodesDelete={handleNodesDelete}
        onMove={handleMove}
        onMoveEnd={handleMoveEnd}
        minZoom={0.05}
        maxZoom={8}
        deleteKeyCode={['Backspace', 'Delete']}
        defaultViewport={{
          x: state.viewport.x,
          y: state.viewport.y,
          zoom: state.viewport.zoom,
        }}
        proOptions={{ hideAttribution: true }}
      >
        <Background variant={BackgroundVariant.Dots} gap={24} size={1} color="#262a34" />
        <Controls />
        <MiniMap
          pannable
          zoomable
          nodeColor="#3b4254"
          maskColor="rgba(12, 13, 16, 0.72)"
        />
      </ReactFlow>
    </div>
  );
}
