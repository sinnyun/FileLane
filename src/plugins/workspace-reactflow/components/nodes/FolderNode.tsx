import { useState, type DragEvent, type MouseEvent } from 'react';
import FolderIcon from 'kubai-icons-react/line/icons/folder';
import GridIcon from 'kubai-icons-react/line/icons/grid';
import LayersIcon from 'kubai-icons-react/line/icons/layers';
import ListIcon from 'kubai-icons-react/line/icons/list';
import type { CanvasItem } from '@shared/domain';
import type { LineageNodeRole } from '../../logic/lineage';
import { useWorkspaceActions } from '../../types/workspaceActions';
import { BaseCanvasNode, NodeKindIcon } from './BaseCanvasNode';
import { FILELANE_CHILD_DRAG_MIME, getFormatBadge, stopNodeEvent } from './helpers';

export type FolderViewMode = 'grid' | 'free' | 'stack' | 'list' | 'equal' | 'masonry';

const VIEW_MODES: ReadonlyArray<{ id: FolderViewMode; label: string; title: string }> = [
  { id: 'grid', label: '网格', title: '网格视图（方形等高）' },
  { id: 'free', label: '自由', title: '自由散落视图' },
  { id: 'stack', label: '堆叠', title: '堆叠视图（悬停扇形 / 点击旁展）' },
  { id: 'list', label: '列表', title: '列表视图（紧凑清单）' },
  { id: 'equal', label: '等高', title: '等高视图（自适应行）' },
  { id: 'masonry', label: '瀑布', title: '瀑布流视图' },
];

function isFolderViewMode(val: unknown): val is FolderViewMode {
  return (
    val === 'grid' ||
    val === 'free' ||
    val === 'stack' ||
    val === 'list' ||
    val === 'equal' ||
    val === 'masonry'
  );
}

export interface FolderNodeProps {
  item: CanvasItem;
  selected?: boolean;
  lineageRole?: LineageNodeRole;
  childCount?: number;
  childPreviews?: CanvasItem[];
  collapsed?: boolean;
  collapsedHiddenCount?: number;
}

/**
 * Lattice unified FolderBrowseFrame extending BaseCanvasNode:
 * - 6 view modes: grid / free / stack / list / equal / masonry
 * - Separate files section and nested subfolders section with in-place recursive expansion
 * - Proportional hero visual weight for primary assets
 * - Focus button (focuses container & recedes siblings)
 * - QuickPeek popover trigger + Stack side-by-side expansion trigger
 * - Drag-out creates an IndependentRefCard while preserving original inside folder
 */
export function FolderNode({
  item,
  selected,
  lineageRole,
  childCount,
  childPreviews,
  collapsed = false,
  collapsedHiddenCount,
}: FolderNodeProps) {
  const actions = useWorkspaceActions();
  const initialMode: FolderViewMode = isFolderViewMode(item.metadata.viewMode)
    ? item.metadata.viewMode
    : 'grid';
  const [viewMode, setViewMode] = useState<FolderViewMode>(initialMode);
  const [expandedSubIds, setExpandedSubIds] = useState<Set<string>>(() => new Set());
  const previewList = childPreviews ?? [];
  const totalCount = childCount ?? collapsedHiddenCount ?? 0;
  const overflowCount = Math.max(0, totalCount - previewList.length);

  // Partition direct children into subfolders vs files for clean Lattice separation.
  const subFolders = previewList.filter((c) => c.kind === 'folder' || c.kind === 'group');
  const fileChildren = previewList.filter((c) => c.kind !== 'folder' && c.kind !== 'group');
  const heroChild =
    item.metadata.proportional === true
      ? fileChildren.find((c) => c.metadata.hero === true) ??
        fileChildren.find((c) => c.kind === 'image') ??
        null
      : fileChildren.find((c) => c.metadata.hero === true) ?? null;
  const secondaryFiles = heroChild
    ? fileChildren.filter((c) => c.id !== heroChild.id)
    : fileChildren;

  const isFocused = actions.focusedContainerId === item.id;

  const handleToggleCollapse = (event: MouseEvent<HTMLButtonElement>): void => {
    stopNodeEvent(event);
    actions.toggleCollapse(item.id);
  };

  const handleToggleFocus = (event: MouseEvent<HTMLButtonElement>): void => {
    stopNodeEvent(event);
    if (isFocused) {
      actions.exitFocus();
    } else {
      actions.focusContainer(item.id);
    }
  };

  const handleQuickPeek = (event: MouseEvent<HTMLButtonElement>): void => {
    stopNodeEvent(event);
    const rect = event.currentTarget.getBoundingClientRect();
    actions.openQuickPeek({
      itemId: item.id,
      mode: 'folder',
      anchorX: rect.right + 10,
      anchorY: rect.top,
    });
  };

  const handleSideExpand = (event: MouseEvent<HTMLButtonElement>): void => {
    stopNodeEvent(event);
    actions.toggleSideExpand(item.id);
  };

  const handleSwitchView = (mode: FolderViewMode, event: MouseEvent<HTMLButtonElement>): void => {
    stopNodeEvent(event);
    setViewMode(mode);
    actions.updateItemMetadata(item.id, { viewMode: mode });
  };

  const handleToggleSubFolder = (subId: string, event: MouseEvent<HTMLButtonElement>): void => {
    stopNodeEvent(event);
    setExpandedSubIds((prev) => {
      const next = new Set(prev);
      if (next.has(subId)) {
        next.delete(subId);
      } else {
        next.add(subId);
      }
      return next;
    });
  };

  const handleChildDragStart = (child: CanvasItem, event: DragEvent<HTMLElement>): void => {
    event.stopPropagation();
    event.dataTransfer.effectAllowed = 'copyMove';
    event.dataTransfer.setData(
      FILELANE_CHILD_DRAG_MIME,
      JSON.stringify({ childId: child.id, sourceFolderId: item.id, createRef: true }),
    );
    event.dataTransfer.setData('text/plain', child.title);
    // Lattice_4 rule: dragging out from a focused folder auto-restores global view.
    if (isFocused) {
      actions.exitFocus();
    }
  };

  const renderTile = (child: CanvasItem, extraClass = '') => {
    const badge = getFormatBadge(child);
    return (
      <div
        key={child.id}
        className={`fl-rf-folder-tile ${extraClass}`}
        title={`${child.title}（拖出至画布创建独立引用，双击预览）`}
        draggable
        onDragStart={(event) => handleChildDragStart(child, event)}
        onDoubleClick={(event) => {
          event.stopPropagation();
          actions.openLightbox(child);
        }}
      >
        <div className="fl-rf-folder-tile-thumb">
          {child.kind === 'image' && child.displayUrl ? (
            <img src={child.displayUrl} alt={child.title} loading="lazy" draggable={false} />
          ) : (
            <span className={`fl-rf-folder-tile-icon fl-rf-folder-tile-icon--${child.kind}`}>
              <NodeKindIcon kind={child.kind} size={16} />
            </span>
          )}
          {badge ? (
            <span
              className="fl-rf-folder-tile-badge"
              style={{ background: badge.bg, color: badge.fg }}
            >
              {badge.label}
            </span>
          ) : null}
        </div>
        <span className="fl-rf-folder-tile-name">{child.title}</span>
      </div>
    );
  };

  return (
    <BaseCanvasNode
      item={item}
      selected={selected}
      lineageRole={lineageRole}
      showFormatBadge={false}
      className={collapsed ? 'fl-rf-node--collapsed' : undefined}
      toolbarActions={
        <>
          <button
            type="button"
            className="fl-rf-toolbar-btn"
            title={isFocused ? '退出聚焦' : '聚焦此文件夹（其余退后）'}
            aria-label={isFocused ? `退出聚焦 ${item.title}` : `聚焦 ${item.title}`}
            onMouseDown={(event) => event.stopPropagation()}
            onClick={handleToggleFocus}
          >
            {isFocused ? '退出聚焦' : '聚焦'}
          </button>
          <button
            type="button"
            className="fl-rf-toolbar-btn"
            title="悬浮速览"
            onMouseDown={(event) => event.stopPropagation()}
            onClick={handleQuickPeek}
          >
            速览
          </button>
          <button
            type="button"
            className="fl-rf-toolbar-btn"
            title="在右侧旁展独立文件夹框"
            onMouseDown={(event) => event.stopPropagation()}
            onClick={handleSideExpand}
          >
            旁展
          </button>
          <button
            type="button"
            className="fl-rf-toolbar-btn fl-rf-toolbar-btn--collapse"
            title={collapsed ? '展开容器' : '折叠容器'}
            aria-label={collapsed ? `展开 ${item.title}` : `折叠 ${item.title}`}
            data-collapsed={collapsed ? 'true' : 'false'}
            onMouseDown={(event) => event.stopPropagation()}
            onClick={handleToggleCollapse}
          >
            {collapsed ? '展开' : '折叠'}
          </button>
        </>
      }
    >
      <div className="fl-rf-folder-body">
        <div className="fl-rf-folder-header">
          <span className="fl-rf-folder-icon">
            <FolderIcon size={15} />
          </span>
          <span className="fl-rf-folder-title" title={item.title}>
            {item.title}
          </span>
          {totalCount > 0 ? (
            <span className="fl-rf-folder-count" title={`${totalCount} 个子项`}>
              {totalCount}
            </span>
          ) : null}
          {collapsed && collapsedHiddenCount !== undefined ? (
            <span className="fl-rf-collapsed-badge" title="已隐藏子项">
              已折叠
            </span>
          ) : null}

          <div className="fl-rf-folder-header-actions nodrag nopan">
            <button
              type="button"
              className="fl-rf-folder-mode-btn"
              title="悬浮速览"
              aria-label="悬浮速览"
              onMouseDown={(event) => event.stopPropagation()}
              onClick={handleQuickPeek}
            >
              速览
            </button>
            <button
              type="button"
              className={isFocused ? 'fl-rf-folder-mode-btn is-active' : 'fl-rf-folder-mode-btn'}
              title={isFocused ? '退出聚焦' : '聚焦'}
              aria-label={isFocused ? '退出聚焦' : '聚焦'}
              onMouseDown={(event) => event.stopPropagation()}
              onClick={handleToggleFocus}
            >
              {isFocused ? '退出' : '聚焦'}
            </button>
          </div>
        </div>

        {previewList.length > 0 ? (
          <div className="fl-rf-folder-modes-bar nodrag nopan" role="group" aria-label="文件夹视图模式">
            {VIEW_MODES.map((m) => (
              <button
                key={m.id}
                type="button"
                className={
                  viewMode === m.id ? 'fl-rf-folder-mode-pill is-active' : 'fl-rf-folder-mode-pill'
                }
                title={m.title}
                aria-label={`${m.label}视图`}
                onMouseDown={(event) => event.stopPropagation()}
                onClick={(event) => handleSwitchView(m.id, event)}
              >
                {m.id === 'grid' ? <GridIcon size={10} /> : null}
                {m.id === 'list' ? <ListIcon size={10} /> : null}
                {m.id === 'stack' ? <LayersIcon size={10} /> : null}
                <span>{m.label}</span>
              </button>
            ))}
          </div>
        ) : null}

        {previewList.length === 0 ? (
          <div className="fl-rf-folder-empty">
            {item.sourcePath ? (
              <span className="truncate" title={item.sourcePath}>
                {item.sourcePath}
              </span>
            ) : (
              <span>拖入文件或展开查看</span>
            )}
          </div>
        ) : (
          <div className="fl-rf-folder-content nodrag nowheel">
            {/* Proportional Hero Asset */}
            {heroChild ? (
              <div className="fl-rf-folder-hero">
                {renderTile(heroChild, 'fl-rf-folder-tile--hero')}
              </div>
            ) : null}

            {/* Primary File Area */}
            {secondaryFiles.length > 0 ? (
              viewMode === 'list' ? (
                <div className="fl-rf-folder-list">
                  {secondaryFiles.map((child) => {
                    const badge = getFormatBadge(child);
                    return (
                      <div
                        key={child.id}
                        className="fl-rf-folder-list-row"
                        title={`${child.title}（拖出创建引用）`}
                        draggable
                        onDragStart={(event) => handleChildDragStart(child, event)}
                        onDoubleClick={(event) => {
                          event.stopPropagation();
                          actions.openLightbox(child);
                        }}
                      >
                        <span className="fl-rf-folder-list-thumb">
                          {child.kind === 'image' && child.displayUrl ? (
                            <img src={child.displayUrl} alt={child.title} loading="lazy" draggable={false} />
                          ) : (
                            <span className={`fl-rf-folder-tile-icon fl-rf-folder-tile-icon--${child.kind}`}>
                              <NodeKindIcon kind={child.kind} size={12} />
                            </span>
                          )}
                        </span>
                        <span className="fl-rf-folder-list-name">{child.title}</span>
                        {badge ? (
                          <span
                            className="fl-rf-folder-list-badge"
                            style={{ background: badge.bg, color: badge.fg }}
                          >
                            {badge.label}
                          </span>
                        ) : null}
                      </div>
                    );
                  })}
                </div>
              ) : viewMode === 'stack' ? (
                <div
                  className="fl-rf-folder-stack"
                  title="点击旁展独立文件夹框"
                  onClick={(event) => {
                    event.stopPropagation();
                    actions.toggleSideExpand(item.id);
                  }}
                >
                  {secondaryFiles.slice(0, 3).map((child, index) => (
                    <div
                      key={child.id}
                      className={`fl-rf-folder-stack-card fl-rf-folder-stack-card--${index}`}
                      title={`${child.title}（拖出创建引用 / 点击旁展）`}
                      draggable
                      onDragStart={(event) => handleChildDragStart(child, event)}
                    >
                      {child.kind === 'image' && child.displayUrl ? (
                        <img src={child.displayUrl} alt={child.title} loading="lazy" draggable={false} />
                      ) : (
                        <div className="fl-rf-folder-stack-placeholder">
                          <span className={`fl-rf-folder-tile-icon fl-rf-folder-tile-icon--${child.kind}`}>
                            <NodeKindIcon kind={child.kind} size={20} />
                          </span>
                          <span className="fl-rf-folder-tile-name">{child.title}</span>
                        </div>
                      )}
                    </div>
                  ))}
                  <span className="fl-rf-folder-stack-hint">点击旁展 ({secondaryFiles.length})</span>
                </div>
              ) : viewMode === 'free' ? (
                <div className="fl-rf-folder-free">
                  {secondaryFiles.map((child, idx) =>
                    renderTile(
                      child,
                      idx % 3 === 1
                        ? 'fl-rf-folder-tile--free-tilt-a'
                        : idx % 3 === 2
                          ? 'fl-rf-folder-tile--free-tilt-b'
                          : 'fl-rf-folder-tile--free-flat',
                    ),
                  )}
                </div>
              ) : viewMode === 'equal' ? (
                <div className="fl-rf-folder-equal">
                  {secondaryFiles.map((child) => renderTile(child, 'fl-rf-folder-tile--equal'))}
                </div>
              ) : viewMode === 'masonry' ? (
                <div className="fl-rf-folder-masonry">
                  {secondaryFiles.map((child, idx) =>
                    renderTile(
                      child,
                      idx % 2 === 0 ? 'fl-rf-folder-tile--tall' : 'fl-rf-folder-tile--short',
                    ),
                  )}
                </div>
              ) : (
                <div className="fl-rf-folder-grid">
                  {secondaryFiles.map((child) => renderTile(child))}
                </div>
              )
            ) : null}

            {/* Separated Nested Subfolders Section with In-Place Recursive Expansion */}
            {subFolders.length > 0 ? (
              <div className="fl-rf-folder-subfolders">
                <div className="fl-rf-folder-subfolders-label">子文件夹 ({subFolders.length})</div>
                <div className="fl-rf-folder-subfolders-grid">
                  {subFolders.map((sub) => {
                    const isSubExpanded = expandedSubIds.has(sub.id);
                    const subChildren = isSubExpanded ? actions.getChildItems(sub.id) : [];
                    return (
                      <div
                        key={sub.id}
                        className={
                          isSubExpanded
                            ? 'fl-rf-subfolder-card is-expanded'
                            : 'fl-rf-subfolder-card'
                        }
                      >
                        <button
                          type="button"
                          className="fl-rf-subfolder-header"
                          onMouseDown={(event) => event.stopPropagation()}
                          onClick={(event) => handleToggleSubFolder(sub.id, event)}
                        >
                          <FolderIcon size={12} />
                          <span className="truncate">{sub.title}/</span>
                          <span className="fl-rf-subfolder-action">
                            {isSubExpanded ? '收起' : '展开'}
                          </span>
                        </button>
                        {isSubExpanded ? (
                          <div className="fl-rf-subfolder-body">
                            {subChildren.length === 0 ? (
                              <span className="fl-rf-subfolder-empty">空子目录</span>
                            ) : (
                              subChildren.slice(0, 6).map((gc) => (
                                <div
                                  key={gc.id}
                                  className="fl-rf-subfolder-chip"
                                  draggable
                                  onDragStart={(event) => handleChildDragStart(gc, event)}
                                >
                                  <NodeKindIcon kind={gc.kind} size={10} />
                                  <span className="truncate">{gc.title}</span>
                                </div>
                              ))
                            )}
                          </div>
                        ) : null}
                      </div>
                    );
                  })}
                </div>
              </div>
            ) : null}
          </div>
        )}

        {overflowCount > 0 ? (
          <div className="fl-rf-folder-more">还有 {overflowCount} 项未显示</div>
        ) : null}
      </div>
    </BaseCanvasNode>
  );
}
