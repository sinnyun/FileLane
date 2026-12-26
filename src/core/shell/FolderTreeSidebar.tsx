import { memo, useMemo, useState } from 'react';
import ChevronDownIcon from 'kubai-icons-react/line/icons/chevron-down';
import ChevronRightIcon from 'kubai-icons-react/line/icons/chevron-right';
import FolderIcon from 'kubai-icons-react/line/icons/folder';
import FolderOpenIcon from 'kubai-icons-react/line/icons/folder-open';
import type { CanvasItem } from '@shared/domain';

export interface FolderTreeSidebarProps {
  items: ReadonlyMap<string, CanvasItem>;
  selection: ReadonlySet<string>;
  onSelectFolder: (folderId: string) => void;
}

const FORMAT_LEGEND = [
  { label: 'PSD', color: '#004369' },
  { label: 'PNG', color: '#1b6e4b' },
  { label: 'JPG', color: '#8e4e0c' },
  { label: 'DWG', color: '#5d5b7d' },
  { label: 'PDF', color: '#ba1a1a' },
  { label: 'MD', color: '#2e3039' },
] as const;

/**
 * Lattice left local directory tree sidebar (208px):
 * - Displays nested folder hierarchy with item counts
 * - Clicking a folder selects it on the canvas
 * - Compact fixed format color legend at the bottom
 */
export const FolderTreeSidebar = memo(function FolderTreeSidebar({
  items,
  selection,
  onSelectFolder,
}: FolderTreeSidebarProps) {
  const [collapsedIds, setCollapsedIds] = useState<Set<string>>(() => new Set());

  const { roots, childrenByParent, countByFolder } = useMemo(() => {
    const folders: CanvasItem[] = [];
    const childFolders = new Map<string, CanvasItem[]>();
    const counts = new Map<string, number>();

    for (const item of items.values()) {
      if (item.parentGroupId) {
        counts.set(item.parentGroupId, (counts.get(item.parentGroupId) ?? 0) + 1);
      }
      if ((item.kind === 'folder' || item.kind === 'group') && item.metadata.swimlane !== true) {
        folders.push(item);
      }
    }

    const rootList: CanvasItem[] = [];
    for (const folder of folders) {
      if (folder.parentGroupId && items.has(folder.parentGroupId)) {
        const list = childFolders.get(folder.parentGroupId) ?? [];
        list.push(folder);
        childFolders.set(folder.parentGroupId, list);
      } else {
        rootList.push(folder);
      }
    }

    rootList.sort((a, b) => a.title.localeCompare(b.title));
    return { roots: rootList, childrenByParent: childFolders, countByFolder: counts };
  }, [items]);

  const toggleExpand = (id: string) => {
    setCollapsedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) {
        next.delete(id);
      } else {
        next.add(id);
      }
      return next;
    });
  };

  const renderNode = (folder: CanvasItem, depth: number) => {
    const sub = childrenByParent.get(folder.id) ?? [];
    const isCollapsed = collapsedIds.has(folder.id);
    const isSelected = selection.has(folder.id);
    const count = countByFolder.get(folder.id) ?? 0;

    return (
      <div key={folder.id} className="fl-tree-group">
        <div
          className={isSelected ? 'fl-tree-row is-selected' : 'fl-tree-row'}
          style={{ paddingLeft: `${8 + depth * 14}px` }}
          onClick={() => onSelectFolder(folder.id)}
        >
          {sub.length > 0 ? (
            <button
              type="button"
              className="fl-tree-chevron"
              aria-label={isCollapsed ? '展开目录' : '折叠目录'}
              onClick={(e) => {
                e.stopPropagation();
                toggleExpand(folder.id);
              }}
            >
              {isCollapsed ? <ChevronRightIcon size={12} /> : <ChevronDownIcon size={12} />}
            </button>
          ) : (
            <span className="fl-tree-chevron-spacer" />
          )}
          <span className="fl-tree-icon">
            {isSelected ? <FolderOpenIcon size={13} /> : <FolderIcon size={13} />}
          </span>
          <span className="fl-tree-label truncate" title={folder.title}>
            {folder.title}
          </span>
          {count > 0 ? <span className="fl-tree-count">{count}</span> : null}
        </div>
        {sub.length > 0 && !isCollapsed ? (
          <div className="fl-tree-children">{sub.map((child) => renderNode(child, depth + 1))}</div>
        ) : null}
      </div>
    );
  };

  return (
    <aside className="fl-left-sidebar" aria-label="本地目录树" data-testid="folder-tree-sidebar">
      <div className="fl-left-sidebar-header">
        <span>目录树</span>
        <span className="fl-tree-count">{roots.length}</span>
      </div>

      <div className="fl-left-sidebar-body">
        {roots.length === 0 ? (
          <div className="fl-left-sidebar-empty">暂无文件夹，点击「新建文件夹」或加载示例画布</div>
        ) : (
          roots.map((folder) => renderNode(folder, 0))
        )}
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
