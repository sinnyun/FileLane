import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import ChevronDownIcon from 'kubai-icons-react/line/icons/chevron-down';
import ChevronRightIcon from 'kubai-icons-react/line/icons/chevron-right';
import CornerDownRightIcon from 'kubai-icons-react/line/icons/corner-down-right';
import EyeIcon from 'kubai-icons-react/line/icons/eye';
import FileArchiveIcon from 'kubai-icons-react/line/icons/file-archive';
import FileIcon from 'kubai-icons-react/line/icons/file';
import FileImageIcon from 'kubai-icons-react/line/icons/file-image';
import FolderIcon from 'kubai-icons-react/line/icons/folder';
import FolderOpenIcon from 'kubai-icons-react/line/icons/folder-open';
import FolderPlusIcon from 'kubai-icons-react/line/icons/folder-plus';
import HardDriveIcon from 'kubai-icons-react/line/icons/hard-drive';
import MinimizeIcon from 'kubai-icons-react/line/icons/minimize';
import type { Context } from 'cordis';
import type { CanvasItem, CanvasRelation, DriveEntry, IndexedEntrySummary } from '@shared/domain';
import { IPC_COMMANDS } from '@shared/protocol';
import type { BridgeService } from '../services/bridge.service';
import type { LeftTreeTabSlot } from '../services/ui.service';

export type LeftTreeTab = 'browser' | 'canvas' | (string & {});

export interface FolderTreeSidebarProps {
  bridge: BridgeService;
  items: ReadonlyMap<string, CanvasItem>;
  relations: ReadonlyMap<string, CanvasRelation>;
  selection: ReadonlySet<string>;
  rootPath?: string | null;
  activeTab?: LeftTreeTab;
  onTabChange?: (tab: LeftTreeTab) => void;
  activeBrowsePath?: string | null;
  extraTabs?: readonly LeftTreeTabSlot[];
  pluginCtx?: Context;
  onSelectFolder: (folderId: string) => void;
  onOpenSystemFolder: (entry: { name: string; path: string }) => void;
  onSelectSystemFile: (entry: IndexedEntrySummary) => void;
  onPreviewSystemFile: (entry: IndexedEntrySummary) => void;
  onExpandSubFolder: (parentFolderId: string, subFolder: CanvasItem) => void;
  onCollapseSubFolder: (subFolderId: string) => void;
  onPickLocalDirectory?: () => void;
}

const FORMAT_LEGEND = [
  { label: 'PSD', color: '#004369' },
  { label: 'PNG', color: '#1b6e4b' },
  { label: 'JPG', color: '#8e4e0c' },
  { label: 'DWG', color: '#5d5b7d' },
  { label: 'PDF', color: '#ba1a1a' },
  { label: 'MD', color: '#2e3039' },
] as const;

const TREE_PAGE_LIMIT = 200;

function normalizePathKey(raw: string): string {
  return raw.replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();
}

function isFolderLike(item: CanvasItem | undefined): item is CanvasItem {
  return (
    item !== undefined &&
    (item.kind === 'folder' || item.kind === 'group') &&
    item.metadata.swimlane !== true
  );
}

function formatEntrySize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) {
    return '';
  }
  if (bytes < 1024) {
    return `${bytes} B`;
  }
  if (bytes < 1024 * 1024) {
    return `${(bytes / 1024).toFixed(0)} KB`;
  }
  if (bytes < 1024 * 1024 * 1024) {
    return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  }
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(1)} GB`;
}

function renderEntryFileIcon(entry: IndexedEntrySummary) {
  if (entry.kind === 'image') {
    return <FileImageIcon size={13} />;
  }
  if (entry.kind === 'archive') {
    return <FileArchiveIcon size={13} />;
  }
  return <FileIcon size={13} />;
}

function entryToSubFolderItem(entry: IndexedEntrySummary): CanvasItem {
  return {
    id: `lazy-sub-${normalizePathKey(entry.path).replace(/[^a-z0-9]+/g, '-')}`,
    kind: 'folder',
    title: entry.name,
    sourcePath: entry.path,
    archiveSource: null,
    mimeType: null,
    position: { x: 0, y: 0 },
    size: { width: 320, height: 210 },
    rotation: 0,
    zIndex: 1,
    parentGroupId: null,
    displayUrl: null,
    loadedLod: 'lod0',
    metadata: {
      manual: true,
      lazyDirectory: true,
      collapsed: true,
      sizePolicy: 'auto',
    },
  };
}

interface DirCacheEntry {
  entries: IndexedEntrySummary[];
  loading: boolean;
  error: string | null;
  totalCount: number;
}

interface CanvasTreeNode {
  id: string;
  key: string;
  title: string;
  parentFolderId: string | null;
  item: CanvasItem;
  isExpandedOnCanvas: boolean;
  isLazySubfolder: boolean;
  childCount: number;
}

/**
 * Dual-tab left directory tree sidebar:
 * 1. "浏览视图": browse system drives, folders, and files. Clicking a folder opens
 *    it on the canvas; clicking a file selects/focuses it (double-click or eye
 *    button previews via QuickLook).
 * 2. "画布目录树": tree of canvas folders and their internal subfolders (both
 *    materialized children and lazy disk subfolders). Clicking a subfolder
 *    directly expands it on the canvas.
 */
export const FolderTreeSidebar = memo(function FolderTreeSidebar({
  bridge,
  items,
  relations,
  selection,
  rootPath,
  activeTab: controlledTab,
  onTabChange,
  activeBrowsePath,
  extraTabs,
  pluginCtx,
  onSelectFolder,
  onOpenSystemFolder,
  onSelectSystemFile,
  onPreviewSystemFile,
  onExpandSubFolder,
  onCollapseSubFolder,
  onPickLocalDirectory,
}: FolderTreeSidebarProps) {
  const [internalTab, setInternalTab] = useState<LeftTreeTab>('browser');
  const activeTab = controlledTab ?? internalTab;
  const setActiveTab = useCallback(
    (tab: LeftTreeTab) => {
      if (controlledTab === undefined) {
        setInternalTab(tab);
      }
      onTabChange?.(tab);
    },
    [controlledTab, onTabChange],
  );

  // ── System browser state ──
  const [drives, setDrives] = useState<DriveEntry[]>([]);
  const [drivesLoading, setDrivesLoading] = useState(false);
  const [drivesError, setDrivesError] = useState<string | null>(null);
  const [browserExpanded, setBrowserExpanded] = useState<Set<string>>(() => new Set());
  const [browserSelectedPath, setBrowserSelectedPath] = useState<string | null>(null);
  const activeBrowserKey = activeBrowsePath ? normalizePathKey(activeBrowsePath) : browserSelectedPath;
  const [dirCache, setDirCache] = useState<Map<string, DirCacheEntry>>(() => new Map());
  const inFlightPathsRef = useRef<Set<string>>(new Set());

  // ── Canvas tree state ──
  const [canvasExpandedIds, setCanvasExpandedIds] = useState<Set<string>>(() => new Set());
  const [canvasCollapsedIds, setCanvasCollapsedIds] = useState<Set<string>>(() => new Set());
  const [canvasSelectedKey, setCanvasSelectedKey] = useState<string | null>(null);

  const loadDirectory = useCallback(
    async (parentPath: string, force = false) => {
      const normalized = normalizePathKey(parentPath);
      if (!force && inFlightPathsRef.current.has(normalized)) {
        return;
      }
      inFlightPathsRef.current.add(normalized);
      setDirCache((prev) => {
        const next = new Map(prev);
        next.set(normalized, {
          entries: prev.get(normalized)?.entries ?? [],
          loading: true,
          error: null,
          totalCount: prev.get(normalized)?.totalCount ?? 0,
        });
        return next;
      });
      try {
        const res = await bridge.invoke(IPC_COMMANDS.FS_LIST_CHILDREN, {
          parentPath,
          offset: 0,
          limit: TREE_PAGE_LIMIT,
        });
        setDirCache((prev) => {
          const next = new Map(prev);
          next.set(normalized, {
            entries: res.entries,
            loading: false,
            error: null,
            totalCount: res.totalCount,
          });
          return next;
        });
      } catch (err) {
        const message = err instanceof Error ? err.message : '读取目录失败';
        setDirCache((prev) => {
          const next = new Map(prev);
          next.set(normalized, {
            entries: [],
            loading: false,
            error: message,
            totalCount: 0,
          });
          return next;
        });
      } finally {
        inFlightPathsRef.current.delete(normalized);
      }
    },
    [bridge],
  );

  const loadDrives = useCallback(async () => {
    setDrivesLoading(true);
    setDrivesError(null);
    try {
      const res = await bridge.invoke(IPC_COMMANDS.FS_LIST_DRIVES, {});
      setDrives(res.drives);
    } catch (err) {
      setDrivesError(err instanceof Error ? err.message : '获取驱动器列表失败');
      setDrives([]);
    } finally {
      setDrivesLoading(false);
    }
  }, [bridge]);

  useEffect(() => {
    void loadDrives();
  }, [loadDrives, rootPath]);

  const toggleBrowserExpand = useCallback(
    (path: string) => {
      const key = normalizePathKey(path);
      setBrowserExpanded((prev) => {
        const next = new Set(prev);
        if (next.has(key)) {
          next.delete(key);
        } else {
          next.add(key);
          if (!dirCache.has(key)) {
            void loadDirectory(path);
          }
        }
        return next;
      });
    },
    [dirCache, loadDirectory],
  );

  // Map normalized sourcePath -> canvas item id for highlighting already-open folders/files.
  const canvasIdByPath = useMemo(() => {
    const map = new Map<string, string>();
    for (const item of items.values()) {
      if (item.sourcePath) {
        map.set(normalizePathKey(item.sourcePath), item.id);
      }
    }
    return map;
  }, [items]);

  // ── Build Canvas Directory Tree graph ──
  const { canvasRoots, canvasChildrenByParent, countByFolder, expandedByParentPath } = useMemo(() => {
    const folders: CanvasItem[] = [];
    const childFolders = new Map<string, CanvasTreeNode[]>();
    const childSeenByParent = new Map<string, Set<string>>();
    const counts = new Map<string, number>();
    const parentOfNode = new Map<string, string>();
    const expandedPaths = new Map<string, Set<string>>();

    for (const item of items.values()) {
      if (item.parentGroupId) {
        counts.set(item.parentGroupId, (counts.get(item.parentGroupId) ?? 0) + 1);
      }
      if (isFolderLike(item)) {
        folders.push(item);
      }
    }

    const pushChild = (parentId: string, node: CanvasTreeNode) => {
      let seen = childSeenByParent.get(parentId);
      if (!seen) {
        seen = new Set();
        childSeenByParent.set(parentId, seen);
      }
      if (seen.has(node.id)) {
        return;
      }
      seen.add(node.id);
      const list = childFolders.get(parentId) ?? [];
      list.push(node);
      childFolders.set(parentId, list);
    };

    const findNearestPathAncestor = (folder: CanvasItem): string | null => {
      if (!folder.sourcePath) {
        return null;
      }
      const key = normalizePathKey(folder.sourcePath);
      let bestParentId: string | null = null;
      let bestLen = -1;
      for (const candidate of folders) {
        if (candidate.id === folder.id || !candidate.sourcePath) {
          continue;
        }
        const candKey = normalizePathKey(candidate.sourcePath);
        if (candKey && key.startsWith(`${candKey}/`) && candKey.length > bestLen) {
          bestLen = candKey.length;
          bestParentId = candidate.id;
        }
      }
      return bestParentId;
    };

    const wouldCreateCycle = (childId: string, candidateParentId: string): boolean => {
      let cur: string | undefined = candidateParentId;
      const visited = new Set<string>([childId]);
      let guard = 0;
      while (cur && guard < 128) {
        guard += 1;
        if (visited.has(cur)) {
          return true;
        }
        visited.add(cur);
        cur = parentOfNode.get(cur);
      }
      return false;
    };

    const linkChild = (parentId: string, folder: CanvasItem, expanded: boolean) => {
      if (parentId === folder.id || parentOfNode.has(folder.id)) {
        return;
      }
      if (wouldCreateCycle(folder.id, parentId)) {
        return;
      }
      parentOfNode.set(folder.id, parentId);
      if (expanded && folder.sourcePath) {
        let pathSet = expandedPaths.get(parentId);
        if (!pathSet) {
          pathSet = new Set();
          expandedPaths.set(parentId, pathSet);
        }
        pathSet.add(normalizePathKey(folder.sourcePath));
      }
      pushChild(parentId, {
        id: folder.id,
        key: `node:${folder.id}`,
        title: folder.title,
        parentFolderId: parentId,
        item: folder,
        isExpandedOnCanvas: expanded || folder.metadata.expandedSubfolder === true,
        isLazySubfolder: false,
        childCount: counts.get(folder.id) ?? 0,
      });
    };

    // 1. Materialized parentGroupId hierarchy
    for (const folder of folders) {
      if (folder.parentGroupId && isFolderLike(items.get(folder.parentGroupId))) {
        linkChild(folder.parentGroupId, folder, folder.metadata.expandedSubfolder === true);
      }
    }

    // 2. Explicit expandedFromFolderId metadata link
    for (const folder of folders) {
      const origin = folder.metadata.expandedFromFolderId;
      if (typeof origin === 'string' && origin.length > 0 && isFolderLike(items.get(origin))) {
        linkChild(origin, folder, true);
      }
    }

    // 3. Canvas `contains` relations between folders
    for (const rel of relations.values()) {
      if (rel.kind !== 'contains' || rel.sourceId === rel.targetId) {
        continue;
      }
      const source = items.get(rel.sourceId);
      const target = items.get(rel.targetId);
      if (!isFolderLike(source) || !isFolderLike(target)) {
        continue;
      }
      linkChild(source.id, target, target.metadata.expandedSubfolder === true);
    }

    // 4. Filesystem sourcePath ancestor nesting (handles separately added subfolders)
    for (const folder of folders) {
      if (parentOfNode.has(folder.id)) {
        continue;
      }
      const ancestorId = findNearestPathAncestor(folder);
      if (ancestorId) {
        linkChild(ancestorId, folder, folder.metadata.expandedSubfolder === true);
      }
    }

    const roots: CanvasTreeNode[] = [];
    for (const folder of folders) {
      if (!parentOfNode.has(folder.id)) {
        roots.push({
          id: folder.id,
          key: `node:${folder.id}`,
          title: folder.title,
          parentFolderId: null,
          item: folder,
          isExpandedOnCanvas: folder.metadata.expandedSubfolder === true,
          isLazySubfolder: false,
          childCount: counts.get(folder.id) ?? 0,
        });
      }
    }

    roots.sort((a, b) => a.title.localeCompare(b.title));
    for (const list of childFolders.values()) {
      list.sort((a, b) => a.title.localeCompare(b.title));
    }

    return {
      canvasRoots: roots,
      canvasChildrenByParent: childFolders,
      countByFolder: counts,
      expandedByParentPath: expandedPaths,
    };
  }, [items, relations]);

  // Auto-load direct subfolders for root canvas folders when viewing the canvas tree tab
  // so users immediately see the nested parent -> child directory structure.
  useEffect(() => {
    if (activeTab !== 'canvas') {
      return;
    }
    for (const root of canvasRoots) {
      const sourcePath = root.item.sourcePath;
      if (!sourcePath) {
        continue;
      }
      const key = normalizePathKey(sourcePath);
      if (!dirCache.has(key)) {
        void loadDirectory(sourcePath);
      }
    }
  }, [activeTab, canvasRoots, dirCache, loadDirectory]);

  const toggleCanvasExpand = useCallback(
    (node: CanvasTreeNode, isCurrentlyOpen: boolean) => {
      const id = node.id;
      const sourcePath = node.item.sourcePath;
      if (isCurrentlyOpen) {
        setCanvasCollapsedIds((prev) => {
          const next = new Set(prev);
          next.add(id);
          return next;
        });
        setCanvasExpandedIds((prev) => {
          const next = new Set(prev);
          next.delete(id);
          return next;
        });
      } else {
        setCanvasCollapsedIds((prev) => {
          const next = new Set(prev);
          next.delete(id);
          return next;
        });
        setCanvasExpandedIds((prev) => {
          const next = new Set(prev);
          next.add(id);
          return next;
        });
        if (sourcePath && !dirCache.has(normalizePathKey(sourcePath))) {
          void loadDirectory(sourcePath);
        }
      }
    },
    [dirCache, loadDirectory],
  );

  // ── Render System Browser Node ──
  const renderBrowserChildren = (parentPath: string, depth: number) => {
    const key = normalizePathKey(parentPath);
    const cache = dirCache.get(key);
    if (!cache || cache.loading) {
      return (
        <div className="fl-tree-status" style={{ paddingLeft: `${12 + depth * 14}px` }}>
          加载中…
        </div>
      );
    }
    if (cache.error) {
      return (
        <div
          className="fl-tree-status fl-tree-status--error"
          style={{ paddingLeft: `${12 + depth * 14}px` }}
          title={cache.error}
        >
          {cache.error}
        </div>
      );
    }
    if (cache.entries.length === 0) {
      return (
        <div className="fl-tree-status" style={{ paddingLeft: `${12 + depth * 14}px` }}>
          空文件夹
        </div>
      );
    }
    return (
      <div className="fl-tree-children">
        {cache.entries.map((entry) => {
          const isDir = entry.kind === 'folder' || entry.kind === 'group';
          const entryKey = normalizePathKey(entry.path);
          const isOpen = isDir && browserExpanded.has(entryKey);
          const isSelected = activeBrowserKey === entryKey;
          const isOnCanvas = canvasIdByPath.has(entryKey);

          return (
            <div key={entry.path} className="fl-tree-group">
              <div
                className={[
                  'fl-tree-row',
                  isSelected ? 'is-selected' : '',
                  isOnCanvas ? 'is-on-canvas' : '',
                ]
                  .filter(Boolean)
                  .join(' ')}
                style={{ paddingLeft: `${8 + depth * 14}px` }}
                title={entry.path}
                onClick={() => {
                  setBrowserSelectedPath(entryKey);
                  if (isDir) {
                    onOpenSystemFolder({ name: entry.name, path: entry.path });
                  } else {
                    onSelectSystemFile(entry);
                  }
                }}
                onDoubleClick={() => {
                  if (isDir) {
                    toggleBrowserExpand(entry.path);
                  } else {
                    onPreviewSystemFile(entry);
                  }
                }}
              >
                {isDir ? (
                  <button
                    type="button"
                    className="fl-tree-chevron"
                    aria-label={isOpen ? '折叠文件夹' : '展开文件夹'}
                    onClick={(e) => {
                      e.stopPropagation();
                      toggleBrowserExpand(entry.path);
                    }}
                  >
                    {isOpen ? <ChevronDownIcon size={12} /> : <ChevronRightIcon size={12} />}
                  </button>
                ) : (
                  <span className="fl-tree-chevron-spacer" />
                )}
                <span className="fl-tree-icon">
                  {isDir ? (
                    isOpen ? (
                      <FolderOpenIcon size={13} />
                    ) : (
                      <FolderIcon size={13} />
                    )
                  ) : (
                    renderEntryFileIcon(entry)
                  )}
                </span>
                <span className="fl-tree-label truncate">{entry.name}</span>
                {isDir ? (
                  isOnCanvas ? (
                    <span className="fl-tree-badge" title="已在画布中">
                      画布
                    </span>
                  ) : null
                ) : (
                  <>
                    {entry.size > 0 ? (
                      <span className="fl-tree-size">{formatEntrySize(entry.size)}</span>
                    ) : null}
                    <button
                      type="button"
                      className="fl-tree-row-action"
                      title="预览文件"
                      aria-label={`预览 ${entry.name}`}
                      onClick={(e) => {
                        e.stopPropagation();
                        onPreviewSystemFile(entry);
                      }}
                    >
                      <EyeIcon size={11} />
                    </button>
                  </>
                )}
              </div>
              {isDir && isOpen ? renderBrowserChildren(entry.path, depth + 1) : null}
            </div>
          );
        })}
        {cache.totalCount > cache.entries.length ? (
          <div className="fl-tree-status" style={{ paddingLeft: `${12 + depth * 14}px` }}>
            已显示 {cache.entries.length} / {cache.totalCount} 项
          </div>
        ) : null}
      </div>
    );
  };

  // ── Render Canvas Directory Tree Node ──
  const renderCanvasNode = (node: CanvasTreeNode, depth: number) => {
    const materializedChildren = canvasChildrenByParent.get(node.id) ?? [];
    const sourcePath = node.item.sourcePath;
    const sourceKey = sourcePath ? normalizePathKey(sourcePath) : null;
    const cachedDir = sourceKey ? dirCache.get(sourceKey) : undefined;
    const expandedPathSet = expandedByParentPath.get(node.id);
    const materializedPaths = new Set(
      materializedChildren
        .map((c) => (c.item.sourcePath ? normalizePathKey(c.item.sourcePath) : null))
        .filter((p): p is string => Boolean(p)),
    );

    const lazySubfolders: CanvasTreeNode[] = cachedDir
      ? cachedDir.entries
          .filter((e) => e.kind === 'folder' || e.kind === 'group')
          .filter((e) => !materializedPaths.has(normalizePathKey(e.path)))
          .map((e) => {
            const pathKey = normalizePathKey(e.path);
            const existingCanvasId = canvasIdByPath.get(pathKey);
            const existingCanvasItem = existingCanvasId ? items.get(existingCanvasId) : undefined;
            const isExpanded =
              expandedPathSet?.has(pathKey) === true ||
              existingCanvasItem?.metadata.expandedSubfolder === true;
            const item = existingCanvasItem ?? entryToSubFolderItem(e);
            return {
              id: item.id,
              key: `lazy:${node.id}:${pathKey}`,
              title: e.name,
              parentFolderId: node.id,
              item,
              isExpandedOnCanvas: isExpanded,
              isLazySubfolder: true,
              childCount: countByFolder.get(item.id) ?? 0,
            };
          })
      : [];

    const allChildren = [...materializedChildren, ...lazySubfolders];
    const hasPotentialChildren =
      allChildren.length > 0 || (Boolean(sourcePath) && cachedDir === undefined);
    const isCollapsed = canvasCollapsedIds.has(node.id);
    // Root folders and folders with materialized/expanded canvas children default open.
    const defaultOpen = depth === 0 || materializedChildren.length > 0;
    const isOpen =
      !isCollapsed && (defaultOpen ? true : canvasExpandedIds.has(node.id));
    const isSelected = selection.has(node.id) || canvasSelectedKey === node.key;
    const isSubfolder = node.parentFolderId !== null;

    return (
      <div key={node.key} className="fl-tree-group">
        <div
          className={[
            'fl-tree-row',
            isSelected ? 'is-selected' : '',
            node.isExpandedOnCanvas ? 'is-expanded-canvas' : '',
          ]
            .filter(Boolean)
            .join(' ')}
          style={{ paddingLeft: `${8 + depth * 14}px` }}
          title={node.item.sourcePath ?? node.title}
          onClick={() => {
            setCanvasSelectedKey(node.key);
            if (isSubfolder && node.parentFolderId) {
              // Selecting a subfolder directly expands it on the canvas (or focuses if already expanded).
              onExpandSubFolder(node.parentFolderId, node.item);
            } else {
              onSelectFolder(node.id);
            }
          }}
        >
          {hasPotentialChildren ? (
            <button
              type="button"
              className="fl-tree-chevron"
              aria-label={isOpen ? '折叠目录' : '展开目录'}
              onClick={(e) => {
                e.stopPropagation();
                toggleCanvasExpand(node, isOpen);
              }}
            >
              {isOpen ? <ChevronDownIcon size={12} /> : <ChevronRightIcon size={12} />}
            </button>
          ) : (
            <span className="fl-tree-chevron-spacer" />
          )}
          <span className="fl-tree-icon">
            {isSelected || node.isExpandedOnCanvas ? (
              <FolderOpenIcon size={13} />
            ) : (
              <FolderIcon size={13} />
            )}
          </span>
          <span className="fl-tree-label truncate">{node.title}</span>
          {node.childCount > 0 ? <span className="fl-tree-count">{node.childCount}</span> : null}
          {isSubfolder && node.parentFolderId ? (
            node.isExpandedOnCanvas ? (
              <button
                type="button"
                className="fl-tree-row-action is-visible"
                title="收起画布子文件夹"
                aria-label={`收起 ${node.title}`}
                onClick={(e) => {
                  e.stopPropagation();
                  onCollapseSubFolder(node.id);
                }}
              >
                <MinimizeIcon size={11} />
              </button>
            ) : (
              <button
                type="button"
                className="fl-tree-row-action"
                title="在画布中展开此子文件夹"
                aria-label={`展开 ${node.title}`}
                onClick={(e) => {
                  e.stopPropagation();
                  setCanvasSelectedKey(node.key);
                  onExpandSubFolder(node.parentFolderId!, node.item);
                }}
              >
                <CornerDownRightIcon size={11} />
              </button>
            )
          ) : null}
        </div>
        {isOpen ? (
          cachedDir?.loading && allChildren.length === 0 ? (
            <div className="fl-tree-status" style={{ paddingLeft: `${12 + (depth + 1) * 14}px` }}>
              加载子文件夹…
            </div>
          ) : allChildren.length > 0 ? (
            <div
              className="fl-tree-children"
              style={{ ['--tree-depth' as string]: depth }}
            >
              {allChildren.map((child) => renderCanvasNode(child, depth + 1))}
            </div>
          ) : cachedDir && !cachedDir.loading ? (
            <div className="fl-tree-status" style={{ paddingLeft: `${12 + (depth + 1) * 14}px` }}>
              无子文件夹
            </div>
          ) : null
        ) : null}
      </div>
    );
  };

  return (
    <aside className="fl-left-sidebar" aria-label="左侧目录树" data-testid="folder-tree-sidebar">
      <div className="fl-left-sidebar-tabs" role="tablist" aria-label="目录树分页">
        <button
          type="button"
          role="tab"
          aria-selected={activeTab === 'browser'}
          className={activeTab === 'browser' ? 'fl-left-tab is-active' : 'fl-left-tab'}
          onClick={() => setActiveTab('browser')}
        >
          浏览视图
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={activeTab === 'canvas'}
          className={activeTab === 'canvas' ? 'fl-left-tab is-active' : 'fl-left-tab'}
          onClick={() => setActiveTab('canvas')}
        >
          画布目录树
          {canvasRoots.length > 0 ? (
            <span className="fl-tree-count">{canvasRoots.length}</span>
          ) : null}
        </button>
        {extraTabs?.map((tab) => (
          <button
            key={tab.id}
            type="button"
            role="tab"
            aria-selected={activeTab === tab.id}
            className={activeTab === tab.id ? 'fl-left-tab is-active' : 'fl-left-tab'}
            onClick={() => setActiveTab(tab.id)}
          >
            {tab.label}
          </button>
        ))}
      </div>

      <div className="fl-left-sidebar-body" role="tabpanel">
        {(() => {
          const matchedExtra = extraTabs?.find((t) => t.id === activeTab);
          if (matchedExtra && pluginCtx) {
            const ExtraComponent = matchedExtra.component;
            return <ExtraComponent ctx={pluginCtx} />;
          }
          return null;
        })() ?? (activeTab === 'browser' ? (
          <>
            {drivesLoading ? (
              <div className="fl-left-sidebar-empty">正在读取驱动器…</div>
            ) : drivesError ? (
              <div className="fl-left-sidebar-empty">{drivesError}</div>
            ) : drives.length === 0 ? (
              <div className="fl-left-sidebar-empty">
                <div>当前未检测到驱动器或已挂载目录</div>
                {onPickLocalDirectory ? (
                  <button
                    type="button"
                    className="fl-btn fl-left-empty-btn"
                    onClick={onPickLocalDirectory}
                  >
                    <FolderPlusIcon size={12} />
                    选择本地目录
                  </button>
                ) : null}
              </div>
            ) : (
              drives.map((drive) => {
                const key = normalizePathKey(drive.path);
                const isOpen = browserExpanded.has(key);
                const isSelected = activeBrowserKey === key;
                const isOnCanvas = canvasIdByPath.has(key);

                return (
                  <div key={drive.path} className="fl-tree-group">
                    <div
                      className={[
                        'fl-tree-row',
                        isSelected ? 'is-selected' : '',
                        isOnCanvas ? 'is-on-canvas' : '',
                      ]
                        .filter(Boolean)
                        .join(' ')}
                      style={{ paddingLeft: '8px' }}
                      title={drive.path}
                      onClick={() => {
                        setBrowserSelectedPath(key);
                        onOpenSystemFolder({ name: drive.label || drive.name, path: drive.path });
                      }}
                      onDoubleClick={() => toggleBrowserExpand(drive.path)}
                    >
                      <button
                        type="button"
                        className="fl-tree-chevron"
                        aria-label={isOpen ? '折叠驱动器' : '展开驱动器'}
                        onClick={(e) => {
                          e.stopPropagation();
                          toggleBrowserExpand(drive.path);
                        }}
                      >
                        {isOpen ? <ChevronDownIcon size={12} /> : <ChevronRightIcon size={12} />}
                      </button>
                      <span className="fl-tree-icon">
                        <HardDriveIcon size={13} />
                      </span>
                      <span className="fl-tree-label truncate">{drive.label || drive.name}</span>
                      {isOnCanvas ? <span className="fl-tree-badge">画布</span> : null}
                    </div>
                    {isOpen ? renderBrowserChildren(drive.path, 1) : null}
                  </div>
                );
              })
            )}
          </>
        ) : canvasRoots.length === 0 ? (
          <div className="fl-left-sidebar-empty">
            暂无画布文件夹，可在「浏览视图」点击文件夹打开，或点击「新建文件夹」
          </div>
        ) : (
          canvasRoots.map((root) => renderCanvasNode(root, 0))
        ))}
      </div>

      <div className="fl-left-sidebar-legend" aria-label="格式色标图例">
        <div className="fl-legend-mini-title">格式色标</div>
        <div className="fl-legend-mini-grid">
          {FORMAT_LEGEND.map((item) => (
            <span key={item.label} className="fl-legend-mini-chip">
              <i style={{ background: item.color }} />
              {item.label}
            </span>
          ))}
        </div>
      </div>
    </aside>
  );
});
