import { LayersIcon, ChevronDownIcon, ChevronRightIcon, CornerDownRightIcon, FolderIcon, FolderOpenIcon, FolderPlusIcon, MinimizeIcon, SearchIcon, XIcon } from '@shared/icons';
import { MiddleEllipsis } from '@shared/MiddleEllipsis';
import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { Context } from 'cordis';
import type { CanvasItem, CanvasRelation, IndexedEntrySummary } from '@shared/domain';
import { IPC_COMMANDS } from '@shared/protocol';
import type { BridgeService } from '../services/bridge.service';
import type { FolderPlacementTarget } from '../services/folderPlacement.service';
import type { LeftTreeTabSlot } from '../services/ui.service';

export type LeftTreeTab = 'canvas' | (string & {});

export interface FolderTreeSidebarProps {
  bridge: BridgeService;
  items: ReadonlyMap<string, CanvasItem>;
  relations: ReadonlyMap<string, CanvasRelation>;
  selection: ReadonlySet<string>;
  activeTab?: LeftTreeTab;
  onTabChange?: (tab: LeftTreeTab) => void;
  extraTabs?: readonly LeftTreeTabSlot[];
  pluginCtx?: Context;
  placementKey?: string | null;
  placementTitle?: string | null;
  onPlaceFolder?: (target: FolderPlacementTarget) => void;
  onCancelFolderPlacement?: () => void;
  onLocateFolder: (folderId: string) => void;
  onExpandSubFolder: (parentFolderId: string, subFolder: CanvasItem, path?: CanvasItem[]) => void;
  onCollapseSubFolder: (subFolderId: string) => void;
}

const STUDIO_FORMAT_COLORS: ReadonlyArray<{ label: string; exts: readonly string[]; color: string }> = [
  { label: 'PSD/PSB', exts: ['psd', 'psb'], color: 'var(--fmt-psd, #2563eb)' },
  { label: 'CDR', exts: ['cdr'], color: 'var(--fmt-cdr, #15803d)' },
  { label: 'AI/EPS', exts: ['ai', 'eps', 'af', 'afdesign'], color: 'var(--fmt-ai, #c2410c)' },
  { label: 'TIF/PNG', exts: ['tif', 'tiff', 'png'], color: 'var(--fmt-img, #7c3aed)' },
  { label: 'JPG', exts: ['jpg', 'jpeg', 'webp'], color: '#b45309' },
  { label: 'PDF', exts: ['pdf'], color: 'var(--fmt-pdf, #dc2626)' },
  { label: 'ZIP/RAR', exts: ['zip', 'rar', '7z', 'zpaq'], color: 'var(--fmt-zip, #6d28d9)' },
  { label: 'DOC/XLS', exts: ['xlsx', 'xls', 'csv', 'docx', 'doc', 'md'], color: 'var(--fmt-doc, #0f766e)' },
];

function isInternalHiddenFolder(name: string): boolean {
  return name.startsWith('.');
}

const TREE_PAGE_LIMIT = 200;

function normalizePathKey(raw: string): string {
  return raw.replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();
}

function isFolderLike(item: CanvasItem | undefined): item is CanvasItem {
  return (
    item !== undefined &&
    (item.kind === 'folder' || item.kind === 'group') &&
    item.metadata.swimlane !== true &&
    !isInternalHiddenFolder(item.title)
  );
}

function entryToSubFolderItem(entry: IndexedEntrySummary): CanvasItem {
  return {
    id: `lazy-sub-${Array.from(normalizePathKey(entry.path), (char) => char.codePointAt(0)!.toString(16)).join('-')}`,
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
 * Left directory tree sidebar:
 * Displays canvas folders and their internal subfolders (both materialized
 * children and lazy disk subfolders). Clicking a folder arms quick placement
 * (canvas click or main workbench drop); the trailing locate button fits the
 * existing canvas node. Also hosts plugin-registered `extraTabs`.
 */
export const FolderTreeSidebar = memo(function FolderTreeSidebar({
  bridge,
  items,
  relations,
  selection,
  activeTab: controlledTab,
  onTabChange,
  extraTabs,
  pluginCtx,
  placementKey = null,
  placementTitle = null,
  onPlaceFolder,
  onCancelFolderPlacement,
  onLocateFolder,
  onExpandSubFolder,
  onCollapseSubFolder,
}: FolderTreeSidebarProps) {
  const [internalTab, setInternalTab] = useState<LeftTreeTab>('canvas');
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

  // ── Directory cache for lazy canvas subfolders ──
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
  const { canvasRoots, canvasChildrenByParent, countByFolder, expandedByParentPath } =
    useMemo(() => {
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
    const pending:string[]=[];
    for (const root of canvasRoots) {
      const sourcePath = root.item.sourcePath;
      if (!sourcePath) {
        continue;
      }
      const key = normalizePathKey(sourcePath);
      if (!dirCache.has(key)) {
        pending.push(sourcePath);
      }
    }
    if (!pending.length)return;
    const frame=requestAnimationFrame(()=>{for(const path of pending)void loadDirectory(path);});
    return ()=>cancelAnimationFrame(frame);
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

  // ── Render Canvas Directory Tree Node ──
  const renderCanvasNode = (node: CanvasTreeNode, depth: number, ancestors: CanvasItem[] = []) => {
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
    const isOpen = !isCollapsed && (defaultOpen ? true : canvasExpandedIds.has(node.id));
    const isSelected = selection.has(node.id) || canvasSelectedKey === node.key;
    const isSubfolder = node.parentFolderId !== null;
    const isOnCanvas = items.has(node.item.id);
    const isPlacing = placementKey === node.key;
    const expandOnCanvas = () => {
      if (!node.parentFolderId) return;
      const path = [...ancestors, node.item];
      if (path.length > 2) onExpandSubFolder(node.parentFolderId, node.item, path);
      else onExpandSubFolder(node.parentFolderId, node.item);
      setCanvasCollapsedIds((prev) => {
        const next = new Set(prev);
        next.delete(node.id);
        return next;
      });
      setCanvasExpandedIds((prev) => new Set(prev).add(node.id));
      if (sourcePath && !dirCache.has(normalizePathKey(sourcePath))) void loadDirectory(sourcePath);
    };

    return (
      <div key={node.key} className="fl-tree-group">
        <div
          className={[
            'fl-tree-row',
            isSelected ? 'is-selected' : '',
            isPlacing ? 'is-placing' : '',
            node.isExpandedOnCanvas ? 'is-expanded-canvas' : '',
          ]
            .filter(Boolean)
            .join(' ')}
          style={{ paddingLeft: `${8 + depth * 14}px` }}
          data-project-folder={node.item.kind === 'folder' && !node.item.archiveSource ? sourcePath ?? undefined : undefined}
          data-placing={isPlacing ? 'true' : undefined}
          title={node.item.sourcePath ?? node.title}
          onClick={() => {
            setCanvasSelectedKey(node.key);
            if (sourcePath && onPlaceFolder) {
              if (placementKey === node.key) {
                onCancelFolderPlacement?.();
                return;
              }
              onPlaceFolder({
                key: node.key,
                title: node.title,
                sourcePath,
                canvasItemId: isOnCanvas ? node.item.id : null,
              });
              return;
            }
            if (isSubfolder && node.parentFolderId) {
              // Fallback for callers without placement wiring.
              expandOnCanvas();
            } else {
              onLocateFolder(node.id);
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
                if (!isOpen && isSubfolder) expandOnCanvas();
              }}
            >
              {isOpen ? <ChevronDownIcon size={12} /> : <ChevronRightIcon size={12} />}
            </button>
          ) : (
            <span className="fl-tree-chevron-spacer" />
          )}
          <span className="fl-tree-icon">
            {isPlacing ? (
              <FolderPlusIcon size={13} />
            ) : isSelected || node.isExpandedOnCanvas ? (
              <FolderOpenIcon size={13} />
            ) : (
              <FolderIcon size={13} />
            )}
          </span>
          <MiddleEllipsis className="fl-tree-label truncate" text={node.title} title={node.item.sourcePath??node.title}/>
          {node.childCount > 0 ? <span className="fl-tree-count">{node.childCount}</span> : null}
          {isOnCanvas ? (
            <button
              type="button"
              className="fl-tree-row-action fl-tree-row-action--locate"
              title={`定位到画布中的 ${node.title}`}
              aria-label={`定位 ${node.title}`}
              onClick={(e) => {
                e.stopPropagation();
                setCanvasSelectedKey(node.key);
                onLocateFolder(node.item.id);
              }}
            >
              <SearchIcon size={11} />
            </button>
          ) : null}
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
                  expandOnCanvas();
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
            <div className="fl-tree-children" style={{ ['--tree-depth' as string]: depth }}>
              {allChildren.map((child) =>
                renderCanvasNode(child, depth + 1, [...ancestors, node.item]),
              )}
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
          aria-selected={activeTab === 'canvas'}
          className={activeTab === 'canvas' ? 'fl-left-tab is-active' : 'fl-left-tab'}
          onClick={() => setActiveTab('canvas')}
        >
          <LayersIcon size={14} />画布目录树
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
            {tab.icon && <tab.icon size={14} />}{tab.label}
          </button>
        ))}
      </div>

      <div className="fl-left-sidebar-body" role="tabpanel">
        {activeTab === 'canvas' && placementKey ? (
          <div className="fl-tree-placement-hint" role="status" data-testid="folder-placement-hint">
            <FolderPlusIcon size={12} aria-hidden="true" />
            <span className="fl-tree-placement-hint-text" title={placementTitle ?? undefined}>
              {placementTitle
                ? `放置「${placementTitle}」：点击画布或主容器`
                : '点击画布或主容器放置文件夹'}
            </span>
            <button
              type="button"
              className="fl-tree-row-action is-visible fl-tree-placement-cancel"
              title="取消放置 (Esc)"
              aria-label="取消放置文件夹"
              onClick={() => onCancelFolderPlacement?.()}
            >
              <XIcon size={11} />
            </button>
          </div>
        ) : null}
        {(() => {
          const matchedExtra = extraTabs?.find((t) => t.id === activeTab);
          if (matchedExtra && pluginCtx) {
            const ExtraComponent = matchedExtra.component;
            return <ExtraComponent ctx={pluginCtx} />;
          }
          return null;
        })() ??
          (canvasRoots.length === 0 ? (
            <div className="fl-left-sidebar-empty">
              暂无画布文件夹，可在项目管理中打开项目，或点击工具栏「导入目录」
            </div>
          ) : (
            canvasRoots.map((root) => renderCanvasNode(root, 0))
          ))}
      </div>

      <div className="fl-left-sidebar-legend" aria-label="格式色标图例">
        <div className="fl-legend-mini-title">格式色标</div>
        <div className="fl-legend-mini-grid">
          {(() => {
            const seen = new Set<string>();
            for (const item of items.values()) {
              const name = item.sourcePath || item.title;
              const dot = name.lastIndexOf('.');
              if (dot > 0) seen.add(name.slice(dot + 1).toLowerCase());
            }
            const matched = STUDIO_FORMAT_COLORS.filter((f) => f.exts.some((e) => seen.has(e)));
            const list = matched.length > 0 ? matched : STUDIO_FORMAT_COLORS.slice(0, 6);
            return list.map((item) => (
              <span key={item.label} className="fl-legend-mini-chip">
                <i style={{ background: item.color }} />
                {item.label}
              </span>
            ));
          })()}
        </div>
      </div>
    </aside>
  );
});
