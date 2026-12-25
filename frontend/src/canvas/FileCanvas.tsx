import {
  Background,
  BackgroundVariant,
  Controls,
  MiniMap,
  ReactFlow,
  useEdgesState,
  useNodesState,
  useReactFlow,
  type EdgeTypes,
  type NodeTypes,
} from '@xyflow/react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  createDirectory,
  deleteEntry,
  getFsRoots,
  listDirectory,
  moveEntry,
  openEntry,
  previewFile,
  renameEntry,
  searchFiles,
} from '../api/client';
import type { FsEntry, RootEntry } from '../api/types';
import { CanvasSidebar } from '../components/CanvasSidebar';
import { AlertIcon, FolderOpenIcon, RefreshIcon } from '../components/icons';
import type { BackendStatus } from '../hooks/useBackendStatus';
import { describeFsError, pathKey } from '../lib/format';
import { ActionModals, type ModalState } from './ActionModals';
import { CanvasToolbar } from './CanvasToolbar';
import { ContextMenu } from './ContextMenu';
import { FolderNode } from './FolderNode';
import { PreviewNode } from './PreviewNode';
import { computeChildPosition, layoutCanvasNodes } from './layout';
import type {
  CanvasEdge,
  CanvasNode,
  ContextMenuState,
  FolderNodeCallbacks,
  PinnedFolder,
  PreviewNodeCallbacks,
} from './types';

const PINNED_STORAGE_KEY = 'filelane:pinnedFolders';

const NODE_TYPES: NodeTypes = {
  folderNode: FolderNode,
  previewNode: PreviewNode,
};

const EDGE_TYPES: EdgeTypes = {};

function makeFolderNodeId(path: string): string {
  return `folder:${pathKey(path)}`;
}

function makePreviewNodeId(path: string): string {
  return `preview:${pathKey(path)}`;
}

function loadPinnedFolders(): PinnedFolder[] {
  try {
    const raw = window.localStorage.getItem(PINNED_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (item): item is PinnedFolder =>
        typeof item === 'object' &&
        item !== null &&
        typeof (item as PinnedFolder).path === 'string' &&
        typeof (item as PinnedFolder).name === 'string',
    );
  } catch {
    return [];
  }
}

function savePinnedFolders(items: PinnedFolder[]) {
  try {
    window.localStorage.setItem(PINNED_STORAGE_KEY, JSON.stringify(items));
  } catch {
    // Ignore storage quota / privacy errors.
  }
}

function collectDescendantIds(startId: string, edges: CanvasEdge[]): Set<string> {
  const result = new Set<string>();
  const queue = [startId];
  while (queue.length > 0) {
    const current = queue.shift()!;
    for (const edge of edges) {
      if (edge.source === current && !result.has(edge.target)) {
        result.add(edge.target);
        queue.push(edge.target);
      }
    }
  }
  return result;
}

function syncFolderLinkMetadata(
  nodes: CanvasNode[],
  edges: CanvasEdge[],
  activeFolderNodeId: string | null,
  pinnedSet: Set<string>,
): CanvasNode[] {
  const nodeMap = new Map(nodes.map((node) => [node.id, node]));
  const expandedByParent = new Map<string, string[]>();
  const previewByParent = new Map<string, string[]>();
  const outgoingSet = new Set<string>();

  for (const edge of edges) {
    const target = nodeMap.get(edge.target);
    if (!target) continue;
    outgoingSet.add(edge.source);
    if (target.type === 'folderNode') {
      const list = expandedByParent.get(edge.source) ?? [];
      list.push(target.data.path);
      expandedByParent.set(edge.source, list);
    } else if (target.type === 'previewNode') {
      const list = previewByParent.get(edge.source) ?? [];
      list.push(target.data.path);
      previewByParent.set(edge.source, list);
    }
  }

  return nodes.map((node) => {
    if (node.type !== 'folderNode') {
      return node;
    }
    const nextExpanded = expandedByParent.get(node.id) ?? [];
    const nextPreviews = previewByParent.get(node.id) ?? [];
    const nextHasOutgoing = outgoingSet.has(node.id);
    const nextActive = node.id === activeFolderNodeId;
    const nextPinned = pinnedSet.has(pathKey(node.data.path));
    return {
      ...node,
      data: {
        ...node.data,
        expandedPaths: nextExpanded,
        previewPaths: nextPreviews,
        hasOutgoingChildren: nextHasOutgoing,
        isActive: nextActive,
        isPinned: nextPinned,
      },
    };
  });
}

function folderEdge(sourceId: string, targetId: string): CanvasEdge {
  return {
    id: `edge:${sourceId}->${targetId}`,
    source: sourceId,
    target: targetId,
    type: 'smoothstep',
    animated: false,
    data: { kind: 'folder' },
    style: {
      stroke: '#2d5144',
      strokeWidth: 2,
    },
  };
}

function previewEdge(sourceId: string, targetId: string): CanvasEdge {
  return {
    id: `edge:${sourceId}->${targetId}`,
    source: sourceId,
    target: targetId,
    type: 'default',
    animated: true,
    data: { kind: 'preview' },
    style: {
      stroke: '#ff7a45',
      strokeWidth: 2,
      strokeDasharray: '6 4',
    },
  };
}

interface FileCanvasProps {
  backend: BackendStatus;
}

export function FileCanvas({ backend }: FileCanvasProps) {
  const reactFlow = useReactFlow<CanvasNode, CanvasEdge>();
  const [nodes, setNodes, onNodesChange] = useNodesState<CanvasNode>([]);
  const [edges, setEdges, onEdgesChange] = useEdgesState<CanvasEdge>([]);

  const [roots, setRoots] = useState<RootEntry[]>([]);
  const [activeRootPath, setActiveRootPath] = useState('');
  const [activeFolderNodeId, setActiveFolderNodeId] = useState<string | null>(null);
  const [pinnedFolders, setPinnedFolders] = useState<PinnedFolder[]>(loadPinnedFolders);
  const [showHidden, setShowHidden] = useState(false);

  const [contextMenu, setContextMenu] = useState<ContextMenuState | null>(null);
  const [modal, setModal] = useState<ModalState | null>(null);
  const [modalBusy, setModalBusy] = useState(false);
  const [modalError, setModalError] = useState<string | null>(null);

  const [isSearching, setIsSearching] = useState(false);
  const [searchResults, setSearchResults] = useState<FsEntry[] | null>(null);
  const [searchError, setSearchError] = useState<string | null>(null);
  const [searchTruncated, setSearchTruncated] = useState(false);

  const [toast, setToast] = useState<{ message: string; kind: 'info' | 'error' } | null>(null);
  const [bootstrapError, setBootstrapError] = useState<string | null>(null);

  const nodesRef = useRef<CanvasNode[]>([]);
  const edgesRef = useRef<CanvasEdge[]>([]);
  const showHiddenRef = useRef(showHidden);
  const activeFolderNodeIdRef = useRef<string | null>(activeFolderNodeId);
  const pinnedRef = useRef<PinnedFolder[]>(pinnedFolders);
  const initializedRef = useRef(false);
  const toastTimerRef = useRef<number | null>(null);

  useEffect(() => {
    nodesRef.current = nodes;
  }, [nodes]);
  useEffect(() => {
    edgesRef.current = edges;
  }, [edges]);
  useEffect(() => {
    showHiddenRef.current = showHidden;
  }, [showHidden]);
  useEffect(() => {
    activeFolderNodeIdRef.current = activeFolderNodeId;
  }, [activeFolderNodeId]);
  useEffect(() => {
    pinnedRef.current = pinnedFolders;
  }, [pinnedFolders]);

  const showToast = useCallback((message: string, kind: 'info' | 'error' = 'info') => {
    setToast({ message, kind });
    if (toastTimerRef.current !== null) {
      window.clearTimeout(toastTimerRef.current);
    }
    toastTimerRef.current = window.setTimeout(() => {
      setToast(null);
    }, 2800);
  }, []);

  useEffect(() => {
    return () => {
      if (toastTimerRef.current !== null) {
        window.clearTimeout(toastTimerRef.current);
      }
    };
  }, []);

  const commitGraph = useCallback(
    (
      nextNodes: CanvasNode[],
      nextEdges: CanvasEdge[],
      options?: { activeId?: string | null; autoLayout?: boolean; fit?: boolean },
    ) => {
      const nextActive = options?.activeId !== undefined ? options.activeId : activeFolderNodeIdRef.current;
      const pinnedSet = new Set(pinnedRef.current.map((item) => pathKey(item.path)));
      let prepared = syncFolderLinkMetadata(nextNodes, nextEdges, nextActive, pinnedSet);
      if (options?.autoLayout) {
        prepared = layoutCanvasNodes(prepared, nextEdges);
      }
      nodesRef.current = prepared;
      edgesRef.current = nextEdges;
      activeFolderNodeIdRef.current = nextActive;
      setNodes(prepared);
      setEdges(nextEdges);
      setActiveFolderNodeId(nextActive);
      if (options?.fit) {
        window.requestAnimationFrame(() => {
          void reactFlow.fitView({ padding: 0.2, duration: 320, maxZoom: 1.05 });
        });
      }
    },
    [reactFlow, setEdges, setNodes],
  );

  // Stable delegate refs so memoized node components never trigger stale closures.
  const folderActionRef = useRef<FolderNodeCallbacks>({
    onToggleFolder: () => {},
    onPreviewFile: () => {},
    onRefreshFolder: () => {},
    onCloseNode: () => {},
    onCollapseChildren: () => {},
    onNewFolder: () => {},
    onOpenExternal: () => {},
    onRenameEntry: () => {},
    onMoveEntry: () => {},
    onDeleteEntry: () => {},
    onContextMenu: () => {},
    onTogglePin: () => {},
  });

  const previewActionRef = useRef<PreviewNodeCallbacks>({
    onCloseNode: () => {},
    onOpenExternal: () => {},
    onRefreshPreview: () => {},
  });

  const folderCallbacks = useMemo<FolderNodeCallbacks>(
    () => ({
      onToggleFolder: (parentId, entry) => folderActionRef.current.onToggleFolder(parentId, entry),
      onPreviewFile: (parentId, entry) => folderActionRef.current.onPreviewFile(parentId, entry),
      onRefreshFolder: (nodeId) => folderActionRef.current.onRefreshFolder(nodeId),
      onCloseNode: (nodeId) => folderActionRef.current.onCloseNode(nodeId),
      onCollapseChildren: (nodeId) => folderActionRef.current.onCollapseChildren(nodeId),
      onNewFolder: (parentPath) => folderActionRef.current.onNewFolder(parentPath),
      onOpenExternal: (path) => folderActionRef.current.onOpenExternal(path),
      onRenameEntry: (entry) => folderActionRef.current.onRenameEntry(entry),
      onMoveEntry: (entry) => folderActionRef.current.onMoveEntry(entry),
      onDeleteEntry: (entry) => folderActionRef.current.onDeleteEntry(entry),
      onContextMenu: (event, payload) => folderActionRef.current.onContextMenu(event, payload),
      onTogglePin: (path, name) => folderActionRef.current.onTogglePin(path, name),
    }),
    [],
  );

  const previewCallbacks = useMemo<PreviewNodeCallbacks>(
    () => ({
      onCloseNode: (nodeId) => previewActionRef.current.onCloseNode(nodeId),
      onOpenExternal: (path) => previewActionRef.current.onOpenExternal(path),
      onRefreshPreview: (nodeId) => previewActionRef.current.onRefreshPreview(nodeId),
    }),
    [],
  );

  const loadFolderIntoNode = useCallback(
    async (nodeId: string, path: string, hiddenOverride?: boolean) => {
      try {
        const listing = await listDirectory(path, {
          showHidden: hiddenOverride ?? showHiddenRef.current,
        });
        const nextNodes = nodesRef.current.map((node) => {
          if (node.id !== nodeId || node.type !== 'folderNode') return node;
          return {
            ...node,
            data: {
              ...node.data,
              path: listing.path,
              name: listing.name,
              parentPath: listing.parent,
              entries: listing.entries,
              totalCount: listing.totalCount,
              hiddenCount: listing.hiddenCount,
              truncated: listing.truncated,
              loading: false,
              error: null,
            },
          };
        });
        commitGraph(nextNodes, edgesRef.current);
      } catch (error) {
        const message = describeFsError(error);
        const nextNodes = nodesRef.current.map((node) => {
          if (node.id !== nodeId || node.type !== 'folderNode') return node;
          return {
            ...node,
            data: {
              ...node.data,
              loading: false,
              error: message,
            },
          };
        });
        commitGraph(nextNodes, edgesRef.current);
      }
    },
    [commitGraph],
  );

  const loadPreviewIntoNode = useCallback(
    async (nodeId: string, path: string) => {
      try {
        const preview = await previewFile(path);
        const nextNodes = nodesRef.current.map((node) => {
          if (node.id !== nodeId || node.type !== 'previewNode') return node;
          return {
            ...node,
            data: {
              ...node.data,
              path: preview.path,
              name: preview.name,
              preview,
              loading: false,
              error: null,
            },
          };
        });
        commitGraph(nextNodes, edgesRef.current);
      } catch (error) {
        const message = describeFsError(error);
        const nextNodes = nodesRef.current.map((node) => {
          if (node.id !== nodeId || node.type !== 'previewNode') return node;
          return {
            ...node,
            data: {
              ...node.data,
              loading: false,
              error: message,
            },
          };
        });
        commitGraph(nextNodes, edgesRef.current);
      }
    },
    [commitGraph],
  );

  const openRoot = useCallback(
    async (path?: string, options?: { autoPreviewFile?: string }) => {
      setBootstrapError(null);
      try {
        const listing = await listDirectory(path, { showHidden: showHiddenRef.current });
        const rootId = makeFolderNodeId(listing.path);
        const pinnedSet = new Set(pinnedRef.current.map((item) => pathKey(item.path)));

        const rootNode: CanvasNode = {
          id: rootId,
          type: 'folderNode',
          position: { x: 0, y: 0 },
          data: {
            path: listing.path,
            name: listing.name,
            parentPath: listing.parent,
            parentNodeId: null,
            depth: 0,
            entries: listing.entries,
            totalCount: listing.totalCount,
            hiddenCount: listing.hiddenCount,
            truncated: listing.truncated,
            loading: false,
            error: null,
            isRoot: true,
            isActive: true,
            isPinned: pinnedSet.has(pathKey(listing.path)),
            expandedPaths: [],
            previewPaths: [],
            hasOutgoingChildren: false,
            callbacks: folderCallbacks,
          },
        };

        const nextNodes: CanvasNode[] = [rootNode];
        const nextEdges: CanvasEdge[] = [];

        setActiveRootPath(listing.path);
        commitGraph(nextNodes, nextEdges, { activeId: rootId, fit: true });

        if (options?.autoPreviewFile) {
          const targetEntry = listing.entries.find(
            (entry) => pathKey(entry.path) === pathKey(options.autoPreviewFile!),
          );
          if (targetEntry) {
            folderActionRef.current.onPreviewFile(rootId, targetEntry);
          }
        }
      } catch (error) {
        const message = describeFsError(error);
        setBootstrapError(message);
        showToast(message, 'error');
      }
    },
    [commitGraph, folderCallbacks, showToast],
  );

  const removeSubtree = useCallback(
    (nodeId: string, includeSelf: boolean) => {
      const toRemove = collectDescendantIds(nodeId, edgesRef.current);
      if (includeSelf) {
        toRemove.add(nodeId);
      }
      if (toRemove.size === 0) return;

      const nextNodes = nodesRef.current.filter((node) => !toRemove.has(node.id));
      const nextEdges = edgesRef.current.filter(
        (edge) => !toRemove.has(edge.source) && !toRemove.has(edge.target),
      );
      const nextActive =
        activeFolderNodeIdRef.current && toRemove.has(activeFolderNodeIdRef.current)
          ? (nextNodes.find((node) => node.type === 'folderNode')?.id ?? null)
          : activeFolderNodeIdRef.current;

      commitGraph(nextNodes, nextEdges, { activeId: nextActive });
    },
    [commitGraph],
  );

  const handleToggleFolder = useCallback(
    (parentNodeId: string, entry: FsEntry) => {
      const childId = makeFolderNodeId(entry.path);
      const existing = nodesRef.current.find((node) => node.id === childId);
      if (existing) {
        if (existing.type === 'folderNode' && existing.data.isRoot) {
          void reactFlow.fitView({ nodes: [{ id: existing.id }], padding: 0.4, duration: 280 });
          return;
        }
        removeSubtree(childId, true);
        return;
      }

      const parentNode = nodesRef.current.find((node) => node.id === parentNodeId);
      if (!parentNode || parentNode.type !== 'folderNode') return;

      const position = computeChildPosition(parentNode, nodesRef.current, 'folder');
      const pinnedSet = new Set(pinnedRef.current.map((item) => pathKey(item.path)));

      const newNode: CanvasNode = {
        id: childId,
        type: 'folderNode',
        position,
        data: {
          path: entry.path,
          name: entry.name,
          parentPath: parentNode.data.path,
          parentNodeId,
          depth: parentNode.data.depth + 1,
          entries: [],
          totalCount: 0,
          hiddenCount: 0,
          truncated: false,
          loading: true,
          error: null,
          isRoot: false,
          isActive: true,
          isPinned: pinnedSet.has(pathKey(entry.path)),
          expandedPaths: [],
          previewPaths: [],
          hasOutgoingChildren: false,
          callbacks: folderCallbacks,
        },
      };

      const nextNodes = [...nodesRef.current, newNode];
      const nextEdges = [...edgesRef.current, folderEdge(parentNodeId, childId)];
      commitGraph(nextNodes, nextEdges, { activeId: childId });
      void loadFolderIntoNode(childId, entry.path);
      window.setTimeout(() => {
        void reactFlow.fitView({
          nodes: [{ id: parentNodeId }, { id: childId }],
          padding: 0.25,
          duration: 300,
          maxZoom: 1,
        });
      }, 60);
    },
    [commitGraph, folderCallbacks, loadFolderIntoNode, reactFlow, removeSubtree],
  );

  const handlePreviewFile = useCallback(
    (parentNodeId: string, entry: FsEntry) => {
      const previewId = makePreviewNodeId(entry.path);
      const existing = nodesRef.current.find((node) => node.id === previewId);
      if (existing) {
        removeSubtree(previewId, true);
        return;
      }

      const parentNode = nodesRef.current.find((node) => node.id === parentNodeId);
      if (!parentNode || parentNode.type !== 'folderNode') return;

      const position = computeChildPosition(parentNode, nodesRef.current, 'preview');
      const newNode: CanvasNode = {
        id: previewId,
        type: 'previewNode',
        position,
        data: {
          path: entry.path,
          name: entry.name,
          parentNodeId,
          depth: parentNode.data.depth + 1,
          preview: null,
          loading: true,
          error: null,
          callbacks: previewCallbacks,
        },
      };

      const nextNodes = [...nodesRef.current, newNode];
      const nextEdges = [...edgesRef.current, previewEdge(parentNodeId, previewId)];
      commitGraph(nextNodes, nextEdges, { activeId: parentNodeId });
      void loadPreviewIntoNode(previewId, entry.path);
      window.setTimeout(() => {
        void reactFlow.fitView({
          nodes: [{ id: parentNodeId }, { id: previewId }],
          padding: 0.22,
          duration: 300,
          maxZoom: 1,
        });
      }, 60);
    },
    [commitGraph, loadPreviewIntoNode, previewCallbacks, reactFlow, removeSubtree],
  );

  const handleRefreshFolder = useCallback(
    (nodeId: string) => {
      const node = nodesRef.current.find((item) => item.id === nodeId);
      if (!node || node.type !== 'folderNode') return;
      const nextNodes = nodesRef.current.map((item) =>
        item.id === nodeId && item.type === 'folderNode'
          ? { ...item, data: { ...item.data, loading: true, error: null } }
          : item,
      );
      commitGraph(nextNodes, edgesRef.current);
      void loadFolderIntoNode(nodeId, node.data.path);
    },
    [commitGraph, loadFolderIntoNode],
  );

  const handleRefreshPreview = useCallback(
    (nodeId: string) => {
      const node = nodesRef.current.find((item) => item.id === nodeId);
      if (!node || node.type !== 'previewNode') return;
      const nextNodes = nodesRef.current.map((item) =>
        item.id === nodeId && item.type === 'previewNode'
          ? { ...item, data: { ...item.data, loading: true, error: null } }
          : item,
      );
      commitGraph(nextNodes, edgesRef.current);
      void loadPreviewIntoNode(nodeId, node.data.path);
    },
    [commitGraph, loadPreviewIntoNode],
  );

  const handleRefreshAll = useCallback(
    (hiddenOverride?: boolean) => {
      const nextNodes = nodesRef.current.map((node) =>
        node.type === 'folderNode'
          ? { ...node, data: { ...node.data, loading: true, error: null } }
          : node,
      );
      commitGraph(nextNodes, edgesRef.current);
      for (const node of nextNodes) {
        if (node.type === 'folderNode') {
          void loadFolderIntoNode(node.id, node.data.path, hiddenOverride);
        }
      }
    },
    [commitGraph, loadFolderIntoNode],
  );

  const handleOpenExternal = useCallback(
    async (path: string) => {
      if (!path) return;
      try {
        await openEntry(path);
        showToast('已在系统默认程序中打开');
      } catch (error) {
        showToast(describeFsError(error), 'error');
      }
    },
    [showToast],
  );

  const handleTogglePin = useCallback(
    (path: string, name: string) => {
      const key = pathKey(path);
      const exists = pinnedRef.current.some((item) => pathKey(item.path) === key);
      const nextPinned = exists
        ? pinnedRef.current.filter((item) => pathKey(item.path) !== key)
        : [{ path, name }, ...pinnedRef.current];
      pinnedRef.current = nextPinned;
      setPinnedFolders(nextPinned);
      savePinnedFolders(nextPinned);
      commitGraph(nodesRef.current, edgesRef.current);
      showToast(exists ? `已取消收藏「${name}」` : `已收藏「${name}」`);
    },
    [commitGraph, showToast],
  );

  const openMoveModal = useCallback((entry: FsEntry) => {
    const suggestedDirs: { name: string; path: string }[] = [];
    const seen = new Set<string>();
    for (const node of nodesRef.current) {
      if (node.type !== 'folderNode') continue;
      const key = pathKey(node.data.path);
      if (seen.has(key) || key === pathKey(entry.path)) continue;
      seen.add(key);
      suggestedDirs.push({ name: node.data.name, path: node.data.path });
    }
    setModalError(null);
    setModal({ kind: 'move', entry, suggestedDirs });
  }, []);

  // Wire latest callbacks into stable delegate refs after render.
  useEffect(() => {
    folderActionRef.current = {
      onToggleFolder: handleToggleFolder,
      onPreviewFile: handlePreviewFile,
      onRefreshFolder: handleRefreshFolder,
      onCloseNode: (nodeId) => removeSubtree(nodeId, true),
      onCollapseChildren: (nodeId) => removeSubtree(nodeId, false),
      onNewFolder: (parentPath) => {
        setModalError(null);
        setModal({ kind: 'mkdir', parentPath });
      },
      onOpenExternal: (path) => void handleOpenExternal(path),
      onRenameEntry: (entry) => {
        setModalError(null);
        setModal({ kind: 'rename', entry });
      },
      onMoveEntry: openMoveModal,
      onDeleteEntry: (entry) => {
        setModalError(null);
        setModal({ kind: 'delete', entry });
      },
      onContextMenu: (event, payload) => {
        setContextMenu({
          x: event.clientX,
          y: event.clientY,
          kind: payload.kind,
          nodeId: payload.nodeId,
          path: payload.path,
          entry: payload.entry,
        });
      },
      onTogglePin: handleTogglePin,
    };

    previewActionRef.current = {
      onCloseNode: (nodeId) => removeSubtree(nodeId, true),
      onOpenExternal: (path) => void handleOpenExternal(path),
      onRefreshPreview: handleRefreshPreview,
    };
  }, [
    handleOpenExternal,
    handlePreviewFile,
    handleRefreshFolder,
    handleRefreshPreview,
    handleToggleFolder,
    handleTogglePin,
    openMoveModal,
    removeSubtree,
  ]);

  // Discover roots and load initial folder once the backend comes online.
  useEffect(() => {
    if (backend.status !== 'online' || initializedRef.current) {
      return;
    }
    initializedRef.current = true;
    void (async () => {
      try {
        const result = await getFsRoots();
        setRoots(result.roots);
        await openRoot(result.defaultRoot);
      } catch (error) {
        initializedRef.current = false;
        setBootstrapError(describeFsError(error));
      }
    })();
  }, [backend.status, openRoot]);

  const handleToggleHidden = useCallback(() => {
    const next = !showHiddenRef.current;
    showHiddenRef.current = next;
    setShowHidden(next);
    handleRefreshAll(next);
  }, [handleRefreshAll]);

  const handleAutoLayout = useCallback(() => {
    commitGraph(nodesRef.current, edgesRef.current, { autoLayout: true, fit: true });
    showToast('已完成自动树状排版');
  }, [commitGraph, showToast]);

  const handleFitView = useCallback(() => {
    void reactFlow.fitView({ padding: 0.2, duration: 300, maxZoom: 1.05 });
  }, [reactFlow]);

  const handleCollapseAll = useCallback(() => {
    const rootNode = nodesRef.current.find((node) => node.type === 'folderNode' && node.data.isRoot);
    if (!rootNode) return;
    commitGraph([rootNode], [], { activeId: rootNode.id, fit: true });
  }, [commitGraph]);

  const handleSearch = useCallback(
    async (query: string) => {
      const root = activeRootPath;
      if (!root) return;
      setIsSearching(true);
      setSearchError(null);
      try {
        const response = await searchFiles(root, query, {
          limit: 40,
          showHidden: showHiddenRef.current,
        });
        setSearchResults(response.results);
        setSearchTruncated(response.truncated);
      } catch (error) {
        setSearchResults(null);
        setSearchError(describeFsError(error));
      } finally {
        setIsSearching(false);
      }
    },
    [activeRootPath],
  );

  const handleSelectSearchResult = useCallback(
    (entry: FsEntry) => {
      if (entry.kind === 'dir') {
        void openRoot(entry.path);
        return;
      }
      const sep = entry.path.includes('\\') ? '\\' : '/';
      const idx = entry.path.lastIndexOf(sep);
      const parentDir = idx > 0 ? entry.path.slice(0, idx) : activeRootPath;
      void openRoot(parentDir, { autoPreviewFile: entry.path });
    },
    [activeRootPath, openRoot],
  );

  const activeFolderNode = useMemo(
    () =>
      nodes.find((node) => node.id === activeFolderNodeId && node.type === 'folderNode') ??
      nodes.find((node) => node.type === 'folderNode'),
    [activeFolderNodeId, nodes],
  );

  const activeFolderPath =
    activeFolderNode?.type === 'folderNode' ? activeFolderNode.data.path : activeRootPath;

  const refreshFoldersAfterMutation = useCallback(
    (affectedPaths: string[]) => {
      const targetKeys = new Set(affectedPaths.map(pathKey));
      for (const node of nodesRef.current) {
        if (node.type !== 'folderNode') continue;
        if (
          targetKeys.has(pathKey(node.data.path)) ||
          node.data.entries.some((entry) => targetKeys.has(pathKey(entry.path)))
        ) {
          handleRefreshFolder(node.id);
        }
      }
    },
    [handleRefreshFolder],
  );

  const handleConfirmMkdir = async (parentPath: string, name: string) => {
    setModalBusy(true);
    setModalError(null);
    try {
      await createDirectory(parentPath, name);
      setModal(null);
      refreshFoldersAfterMutation([parentPath]);
      showToast(`已创建文件夹「${name}」`);
    } catch (error) {
      setModalError(describeFsError(error));
    } finally {
      setModalBusy(false);
    }
  };

  const handleConfirmRename = async (entry: FsEntry, newName: string) => {
    setModalBusy(true);
    setModalError(null);
    try {
      await renameEntry(entry.path, newName);
      setModal(null);
      // Close any open node pointing to the old path to avoid stale references.
      const oldFolderId = makeFolderNodeId(entry.path);
      const oldPreviewId = makePreviewNodeId(entry.path);
      if (nodesRef.current.some((node) => node.id === oldFolderId)) {
        removeSubtree(oldFolderId, true);
      } else if (nodesRef.current.some((node) => node.id === oldPreviewId)) {
        removeSubtree(oldPreviewId, true);
      }
      refreshFoldersAfterMutation([entry.path]);
      showToast(`已重命名为「${newName}」`);
    } catch (error) {
      setModalError(describeFsError(error));
    } finally {
      setModalBusy(false);
    }
  };

  const handleConfirmMove = async (entry: FsEntry, targetDir: string) => {
    setModalBusy(true);
    setModalError(null);
    try {
      await moveEntry(entry.path, targetDir);
      setModal(null);
      const oldFolderId = makeFolderNodeId(entry.path);
      const oldPreviewId = makePreviewNodeId(entry.path);
      if (nodesRef.current.some((node) => node.id === oldFolderId)) {
        removeSubtree(oldFolderId, true);
      } else if (nodesRef.current.some((node) => node.id === oldPreviewId)) {
        removeSubtree(oldPreviewId, true);
      }
      refreshFoldersAfterMutation([entry.path, targetDir]);
      showToast(`已移动「${entry.name}」`);
    } catch (error) {
      setModalError(describeFsError(error));
    } finally {
      setModalBusy(false);
    }
  };

  const handleConfirmDelete = async (entry: FsEntry, recursive: boolean) => {
    setModalBusy(true);
    setModalError(null);
    try {
      await deleteEntry(entry.path, recursive);
      setModal(null);
      const oldFolderId = makeFolderNodeId(entry.path);
      const oldPreviewId = makePreviewNodeId(entry.path);
      if (nodesRef.current.some((node) => node.id === oldFolderId)) {
        removeSubtree(oldFolderId, true);
      } else if (nodesRef.current.some((node) => node.id === oldPreviewId)) {
        removeSubtree(oldPreviewId, true);
      }
      refreshFoldersAfterMutation([entry.path]);
      showToast(`已删除「${entry.name}」`);
    } catch (error) {
      setModalError(describeFsError(error));
    } finally {
      setModalBusy(false);
    }
  };

  const handleCopyPath = async (path: string) => {
    try {
      await navigator.clipboard.writeText(path);
      showToast('已复制路径到剪贴板');
    } catch {
      showToast('复制失败，请手动复制', 'error');
    }
  };

  return (
    <div className="fl-shell">
      <CanvasSidebar
        roots={roots}
        activeRootPath={activeRootPath}
        pinnedFolders={pinnedFolders}
        showHidden={showHidden}
        nodeCount={nodes.length}
        backend={backend}
        onSelectRoot={(path) => void openRoot(path)}
        onUnpinFolder={(path) => {
          const item = pinnedFolders.find((p) => pathKey(p.path) === pathKey(path));
          handleTogglePin(path, item?.name ?? path);
        }}
        onToggleHidden={handleToggleHidden}
        onAutoLayout={handleAutoLayout}
        onFitView={handleFitView}
        onCollapseAll={handleCollapseAll}
        onOpenSystemModal={() => {
          setModalError(null);
          setModal({ kind: 'system' });
        }}
      />

      <main className="fl-canvas-stage" aria-label="节点画布文件资源管理器">
        <CanvasToolbar
          currentPath={activeRootPath}
          activeFolderPath={activeFolderPath}
          nodeCount={nodes.length}
          isSearching={isSearching}
          searchResults={searchResults}
          searchError={searchError}
          searchTruncated={searchTruncated}
          onNavigatePath={(path) => void openRoot(path)}
          onSearch={(query) => void handleSearch(query)}
          onClearSearch={() => {
            setSearchResults(null);
            setSearchError(null);
            setSearchTruncated(false);
          }}
          onSelectSearchResult={handleSelectSearchResult}
          onNewFolder={() => {
            if (!activeFolderPath) return;
            setModalError(null);
            setModal({ kind: 'mkdir', parentPath: activeFolderPath });
          }}
          onAutoLayout={handleAutoLayout}
          onFitView={handleFitView}
          onRefreshAll={() => handleRefreshAll()}
          onOpenExternal={(path) => void handleOpenExternal(path)}
        />

        <div className="fl-flow-container">
          <ReactFlow
            nodes={nodes}
            edges={edges}
            onNodesChange={onNodesChange}
            onEdgesChange={onEdgesChange}
            nodeTypes={NODE_TYPES}
            edgeTypes={EDGE_TYPES}
            onNodeClick={(_event, node) => {
              if (node.type === 'folderNode') {
                const pinnedSet = new Set(pinnedRef.current.map((item) => pathKey(item.path)));
                const synced = syncFolderLinkMetadata(
                  nodesRef.current,
                  edgesRef.current,
                  node.id,
                  pinnedSet,
                );
                nodesRef.current = synced;
                activeFolderNodeIdRef.current = node.id;
                setActiveFolderNodeId(node.id);
                setNodes(synced);
              }
            }}
            onPaneClick={() => setContextMenu(null)}
            minZoom={0.22}
            maxZoom={1.75}
            fitViewOptions={{ padding: 0.16, maxZoom: 1.05 }}
            nodesConnectable={false}
            deleteKeyCode={null}
          >
            <Background
              variant={BackgroundVariant.Dots}
              gap={24}
              size={1.4}
              color="rgba(16, 35, 29, 0.16)"
            />
            <Controls showInteractive={false} position="bottom-left" className="fl-controls" />
            <MiniMap
              position="bottom-right"
              className="fl-minimap"
              style={{ width: 168, height: 112 }}
              pannable
              zoomable
              nodeColor={(node) => {
                if (node.type === 'previewNode') return '#ff7a45';
                return node.data.isRoot ? '#0b1a15' : '#1e7553';
              }}
              maskColor="rgba(16, 35, 29, 0.08)"
              bgColor="#f3efe6"
            />
          </ReactFlow>

          {nodes.length === 0 && (
            <div className="fl-canvas-overlay">
              <div className="fl-empty-card">
                <span className="fl-empty-card__icon" aria-hidden="true">
                  {backend.status === 'offline' ? (
                    <AlertIcon size={24} />
                  ) : (
                    <FolderOpenIcon size={24} />
                  )}
                </span>
                <h1 className="fl-empty-card__title">
                  {backend.status === 'offline'
                    ? '暂时无法连接本机文件服务'
                    : bootstrapError
                      ? '未能加载初始目录'
                      : '正在初始化节点画布…'}
                </h1>
                <p className="fl-empty-card__desc">
                  {backend.status === 'offline'
                    ? '请先运行 pnpm dev 或 pnpm dev:api 启动 Rust 文件系统 API，然后点击重试。'
                    : bootstrapError
                      ? bootstrapError
                      : '即将打开默认根目录并在画布上展开你的文件结构。'}
                </p>
                <div className="fl-empty-card__actions">
                  <button
                    type="button"
                    className="button button--primary button--small"
                    onClick={() => {
                      initializedRef.current = false;
                      if (backend.status === 'offline') {
                        void backend.refresh();
                      } else {
                        void openRoot();
                      }
                    }}
                  >
                    <RefreshIcon size={14} />
                    <span>重新连接</span>
                  </button>
                </div>
              </div>
            </div>
          )}
        </div>
      </main>

      {contextMenu && (
        <ContextMenu
          menu={contextMenu}
          onClose={() => setContextMenu(null)}
          onExpandOrPreview={() => {
            if (!contextMenu.entry) return;
            if (contextMenu.entry.kind === 'dir') {
              handleToggleFolder(contextMenu.nodeId, contextMenu.entry);
            } else {
              handlePreviewFile(contextMenu.nodeId, contextMenu.entry);
            }
          }}
          onSetAsRoot={() => void openRoot(contextMenu.path)}
          onNewFolder={() => {
            setModalError(null);
            setModal({ kind: 'mkdir', parentPath: contextMenu.path });
          }}
          onRefresh={() => handleRefreshFolder(contextMenu.nodeId)}
          onRename={() => {
            if (!contextMenu.entry) return;
            setModalError(null);
            setModal({ kind: 'rename', entry: contextMenu.entry });
          }}
          onMove={() => {
            if (!contextMenu.entry) return;
            openMoveModal(contextMenu.entry);
          }}
          onDelete={() => {
            if (!contextMenu.entry) return;
            setModalError(null);
            setModal({ kind: 'delete', entry: contextMenu.entry });
          }}
          onCopyPath={() => void handleCopyPath(contextMenu.path)}
          onOpenExternal={() => void handleOpenExternal(contextMenu.path)}
        />
      )}

      {modal && (
        <ActionModals
          key={
            modal.kind === 'mkdir'
              ? `mkdir:${modal.parentPath}`
              : modal.kind === 'system'
                ? 'system'
                : `${modal.kind}:${modal.entry.path}`
          }
          modal={modal}
          backend={backend}
          busy={modalBusy}
          error={modalError}
          onClose={() => {
            if (!modalBusy) {
              setModal(null);
              setModalError(null);
            }
          }}
          onConfirmMkdir={(parentPath, name) => void handleConfirmMkdir(parentPath, name)}
          onConfirmRename={(entry, newName) => void handleConfirmRename(entry, newName)}
          onConfirmMove={(entry, targetDir) => void handleConfirmMove(entry, targetDir)}
          onConfirmDelete={(entry, recursive) => void handleConfirmDelete(entry, recursive)}
        />
      )}

      {toast && (
        <div className={`fl-toast fl-toast--${toast.kind}`} role="status" aria-live="polite">
          {toast.message}
        </div>
      )}
    </div>
  );
}
