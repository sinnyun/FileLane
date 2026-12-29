import { FolderOpenIcon, ChevronDownIcon, ChevronRightIcon, DesktopIcon, DownloadIcon, FolderIcon, FolderKanbanIcon, HardDriveIcon, ImageIcon, LayersIcon, NetworkIcon, PlusIcon, SettingsIcon, StarIcon, UsbIcon, XIcon } from '@shared/icons';
import { WorkspaceOutlet } from '@core/shell/WorkspaceScope';
import { MiddleEllipsis } from '@shared/MiddleEllipsis';
import { memo, useCallback, useEffect, useState, type MouseEvent } from 'react';
import type { DriveCategory, DriveEntry, IndexedEntrySummary, QuickAccessEntry, QuickAccessKind } from '@shared/domain';
import { IPC_COMMANDS } from '@shared/protocol';
import { defaultNormalizePath, getPathLeaf } from '../../file-browser';
import type { BridgeService } from '../../services/bridge.service';
import type { ProjectRecord } from '../../shell/projectStore';
import type { FavoriteFolder, FavoriteGroup, SidebarSection } from '../types';

const FAV_DRAG_MIME = 'application/x-filelane-fav-path';

export interface BrowserSidebarProps {
  collapsedSections?: SidebarSection[];
  onSectionsChange?: (sections: SidebarSection[]) => void;
  bridge: BridgeService;
  activePath: string;
  favorites: readonly FavoriteFolder[];
  favoriteGroups?: readonly FavoriteGroup[];
  recents: readonly string[];
  projects: readonly ProjectRecord[];
  onNavigate: (path: string) => void;
  onOpenInNewTab: (path: string) => void;
  onRemoveFavorite: (path: string) => void;
  onAddFavoriteToGroup?: (path: string, groupId: string | null) => void;
  onCreateFavoriteGroup?: (name: string) => void;
  onToggleFavoriteGroupCollapsed?: (groupId: string) => void;
  onMoveFavoriteToGroup?: (path: string, groupId: string | null) => void;
  onOpenFavoriteManager?: () => void;
  onPickDirectory?: () => void;
  onPathContextMenu?: (path: string, label: string, event: MouseEvent<HTMLElement>) => void;
}

const DRIVE_GROUPS: readonly { kind: DriveCategory; label: string }[] = [
  { kind: 'local', label: '本地' },
  { kind: 'network', label: '网络' },
  { kind: 'virtual', label: '虚拟' },
];

function renderDriveIcon(drive: DriveEntry, category: DriveCategory) {
  switch (category) {
    case 'network':
      return <NetworkIcon size={13} />;
    case 'virtual':
      return <LayersIcon size={13} />;
    case 'local':
      return drive.removable ? <UsbIcon size={13} /> : <HardDriveIcon size={13} />;
  }
}

function renderQuickAccessIcon(id: QuickAccessKind) {
  switch (id) {
    case 'desktop':
      return <DesktopIcon size={14} />;
    case 'pictures':
      return <ImageIcon size={14} />;
    case 'downloads':
      return <DownloadIcon size={14} />;
  }
}

export const BrowserSidebar = memo(function BrowserSidebar({
  bridge,
  collapsedSections,
  onSectionsChange,
  activePath,
  favorites,
  favoriteGroups = [],
  recents,
  projects,
  onNavigate,
  onOpenInNewTab,
  onRemoveFavorite,
  onAddFavoriteToGroup,
  onCreateFavoriteGroup,
  onToggleFavoriteGroupCollapsed,
  onMoveFavoriteToGroup,
  onOpenFavoriteManager,
  onPickDirectory,
  onPathContextMenu,
}: BrowserSidebarProps) {
  const [localSections, setLocalSections] = useState<SidebarSection[]>([]);
  const collapsed = collapsedSections ?? localSections;
  function setSectionExpanded(id: SidebarSection, isOpen: boolean) {
    const next = isOpen ? collapsed.filter((key) => key !== id) : [...collapsed, id];
    if (!collapsedSections) setLocalSections(next);
    onSectionsChange?.(next);
  }
  function sectionToggle(id: SidebarSection, label: string) {
    const open = !collapsed.includes(id);
    return (
      <button type="button" className="fl-bw-section-toggle" aria-expanded={open}
        onClick={() => setSectionExpanded(id, !open)}>
        {open ? <ChevronDownIcon size={12} /> : <ChevronRightIcon size={12} />}
        {label}
      </button>
    );
  }
  const [quickAccess, setQuickAccess] = useState<QuickAccessEntry[]>([]);
  const [drives, setDrives] = useState<DriveEntry[]>([]);
  const [expanded, setExpanded] = useState<Set<string>>(() => new Set());
  const [folderCache, setFolderCache] = useState<Map<string, IndexedEntrySummary[]>>(() => new Map());
  const [loadingPaths, setLoadingPaths] = useState<Set<string>>(() => new Set());
  const [creatingGroup, setCreatingGroup] = useState(false);
  const [newGroupName, setNewGroupName] = useState('');
  const [ungroupedCollapsed, setUngroupedCollapsed] = useState(false);
  const [dragOverGroupKey, setDragOverGroupKey] = useState<string | null>(null);

  const activeKey = activePath ? defaultNormalizePath(activePath) : '';

  useEffect(() => {
    let alive = true;
    void bridge
      .invoke(IPC_COMMANDS.HOST_LIST_QUICK_ACCESS, {})
      .then((res) => {
        if (alive) setQuickAccess(res.entries);
      })
      .catch(() => {
        if (alive) setQuickAccess([]);
      });
    void bridge
      .invoke(IPC_COMMANDS.FS_LIST_DRIVES, {})
      .then((res) => {
        if (alive) setDrives(res.drives);
      })
      .catch(() => {
        if (alive) setDrives([]);
      });
    return () => {
      alive = false;
    };
  }, [bridge]);

  const loadSubfolders = useCallback(
    async (parentPath: string) => {
      const key = defaultNormalizePath(parentPath);
      setLoadingPaths((prev) => new Set(prev).add(key));
      try {
        const res = await bridge.invoke(IPC_COMMANDS.FS_LIST_CHILDREN, {
          parentPath,
          offset: 0,
          limit: 200,
        });
        const dirs = res.entries.filter((e) => e.kind === 'folder');
        setFolderCache((prev) => {
          const next = new Map(prev);
          next.set(key, dirs);
          return next;
        });
      } catch {
        setFolderCache((prev) => {
          const next = new Map(prev);
          next.set(key, []);
          return next;
        });
      } finally {
        setLoadingPaths((prev) => {
          const next = new Set(prev);
          next.delete(key);
          return next;
        });
      }
    },
    [bridge],
  );

  const toggleExpand = (path: string) => {
    const key = defaultNormalizePath(path);
    setExpanded((prev) => {
      const next = new Set(prev);
      if (next.has(key)) {
        next.delete(key);
      } else {
        next.add(key);
        if (!folderCache.has(key)) {
          void loadSubfolders(path);
        }
      }
      return next;
    });
  };

  const renderTreeNodes = (parentPath: string, depth: number) => {
    const key = defaultNormalizePath(parentPath);
    if (!expanded.has(key)) {
      return null;
    }
    if (loadingPaths.has(key)) {
      return (
        <div className="fl-bw-tree-hint" style={{ paddingLeft: 14 + depth * 14 }}>
          加载中…
        </div>
      );
    }
    const children = folderCache.get(key) ?? [];
    if (children.length === 0) {
      return null;
    }
    return children.map((dir) => {
      const dirKey = defaultNormalizePath(dir.path);
      const isExp = expanded.has(dirKey);
      const isActive = dirKey === activeKey;
      return (
        <div key={dir.path}>
          <div
            data-drop-dir={dir.path}
            data-drop-expand={!isExp ? 'true' : undefined}
            className={isActive ? 'fl-bw-nav-row is-active' : 'fl-bw-nav-row'}
            style={{ paddingLeft: 8 + depth * 14 }}
          >
            <button
              type="button"
              className="fl-bw-tree-caret"
              aria-label={isExp ? `折叠 ${dir.name}` : `展开 ${dir.name}`}
              onClick={() => toggleExpand(dir.path)}
            >
              {isExp ? <ChevronDownIcon size={11} /> : <ChevronRightIcon size={11} />}
            </button>
            <button
              type="button"
              className="fl-bw-nav-item"
              title={dir.path}
              onClick={() => onNavigate(dir.path)}
              onAuxClick={(e) => {
                if (e.button === 1) {
                  e.preventDefault();
                  onOpenInNewTab(dir.path);
                }
              }}
              onContextMenu={(e) => {
                if (!onPathContextMenu) return;
                e.preventDefault();
                e.stopPropagation();
                onPathContextMenu(dir.path, dir.name, e);
              }}
            >
              <FolderIcon size={13} />
              <MiddleEllipsis className="truncate" text={dir.name} title={dir.path} style={{flex:"1 1 0"}}/>
            </button>
          </div>
          {renderTreeNodes(dir.path, depth + 1)}
        </div>
      );
    });
  };

  const renderFavoriteRow = (fav: FavoriteFolder, indented = false) => {
    const isActive = defaultNormalizePath(fav.path) === activeKey;
    return (
      <div
        key={fav.path}
        data-drop-dir={fav.path}
        className={isActive ? 'fl-bw-nav-row is-active' : 'fl-bw-nav-row'}
        style={indented ? { paddingLeft: 18 } : undefined}
        draggable={Boolean(onMoveFavoriteToGroup)}
        onDragStart={(e) => {
          if (!onMoveFavoriteToGroup) return;
          e.dataTransfer.setData(FAV_DRAG_MIME, fav.path);
          e.dataTransfer.effectAllowed = 'move';
        }}
        onDragEnd={() => setDragOverGroupKey(null)}
      >
        <button
          type="button"
          className="fl-bw-nav-item"
          title={fav.path}
          onClick={() => onNavigate(fav.path)}
          onAuxClick={(e) => {
            if (e.button === 1) {
              e.preventDefault();
              onOpenInNewTab(fav.path);
            }
          }}
          onContextMenu={(e) => {
            if (!onPathContextMenu) return;
            e.preventDefault();
            e.stopPropagation();
            onPathContextMenu(fav.path, fav.label, e);
          }}
        >
          <span className="fl-bw-star-glyph"><StarIcon size={12} active /></span>
          <span className="truncate">{fav.label}</span>
        </button>
        <button
          type="button"
          className="fl-bw-nav-remove"
          title={`取消收藏 ${fav.label}`}
          aria-label={`取消收藏 ${fav.label}`}
          onClick={() => onRemoveFavorite(fav.path)}
        >
          <XIcon size={11} />
        </button>
      </div>
    );
  };

  const handleGroupDrop = (e: React.DragEvent, targetGroupId: string | null) => {
    const favPath = e.dataTransfer.getData(FAV_DRAG_MIME);
    setDragOverGroupKey(null);
    if (!favPath || !onMoveFavoriteToGroup) return;
    e.preventDefault();
    onMoveFavoriteToGroup(favPath, targetGroupId);
  };

  const activeFavorite = activeKey
    ? favorites.find((fav) => defaultNormalizePath(fav.path) === activeKey)
    : undefined;
  const activeFavoriteGroupId = activeFavorite ? (activeFavorite.groupId ?? null) : undefined;

  const validGroupIds = new Set(favoriteGroups.map((g) => g.id));
  const ungroupedFavorites = favorites.filter(
    (fav) => !fav.groupId || !validGroupIds.has(fav.groupId),
  );

  const commitNewGroup = () => {
    const trimmed = newGroupName.trim();
    if (trimmed && onCreateFavoriteGroup) {
      onCreateFavoriteGroup(trimmed);
    }
    setCreatingGroup(false);
    setNewGroupName('');
  };

  return (
    <aside className="fl-bw-sidebar" aria-label="浏览导航栏">
      {quickAccess.length > 0 ? (
        <section className="fl-bw-sidebar-section" aria-label="快捷入口">
          <div className="fl-bw-sidebar-title">
            {sectionToggle('quick', '快捷入口')}
          </div>
          <div className="fl-bw-section-items" hidden={collapsed.includes('quick')}>
          <div className="fl-bw-quick-grid">
            {quickAccess.map((entry) => {
              const isActive = defaultNormalizePath(entry.path) === activeKey;
              return (
                <button
                  key={entry.id}
                  type="button"
                  data-drop-dir={entry.path}
                  className={isActive ? 'fl-bw-quick-btn is-active' : 'fl-bw-quick-btn'}
                  title={entry.path}
                  aria-label={entry.label}
                  onClick={() => onNavigate(entry.path)}
                  onAuxClick={(e) => {
                    if (e.button === 1) {
                      e.preventDefault();
                      onOpenInNewTab(entry.path);
                    }
                  }}
                  onContextMenu={(e) => {
                    if (!onPathContextMenu) return;
                    e.preventDefault();
                    e.stopPropagation();
                    onPathContextMenu(entry.path, entry.label, e);
                  }}
                >
                  {renderQuickAccessIcon(entry.id)}
                  <span className="truncate">{entry.label}</span>
                </button>
              );
            })}
          </div>
          </div>
        </section>
      ) : null}

      <section className="fl-bw-sidebar-section" aria-label="收藏夹" data-drop-fav="">
        <div className="fl-bw-sidebar-title">
          {sectionToggle('favorites', '收藏夹')}
          {(onCreateFavoriteGroup || onOpenFavoriteManager) ? (
            <div className="fl-bw-sidebar-title-actions">
              {onCreateFavoriteGroup ? (
                <button
                  type="button"
                  className="fl-bw-sidebar-action-icon"
                  title="新建收藏分组"
                  aria-label="新建收藏分组"
                  onClick={() => {
                    if (collapsed.includes('favorites')) setSectionExpanded('favorites', true);
                    setCreatingGroup(true);
                    setNewGroupName('');
                  }}
                >
                  <PlusIcon size={12} />
                </button>
              ) : null}
              {onOpenFavoriteManager ? (
                <button
                  type="button"
                  className="fl-bw-sidebar-action-icon"
                  title="管理收藏夹与分组"
                  aria-label="管理收藏夹与分组"
                  onClick={onOpenFavoriteManager}
                >
                  <SettingsIcon size={12} />
                </button>
              ) : null}
            </div>
          ) : null}
        </div>
        <div className="fl-bw-section-items" hidden={collapsed.includes('favorites')}>
        {creatingGroup ? (
          <form
            className="fl-bw-fav-inline-create"
            onSubmit={(e) => {
              e.preventDefault();
              commitNewGroup();
            }}
          >
            <input
              autoFocus
              type="text"
              placeholder="输入分组名称…"
              aria-label="新分组名称"
              value={newGroupName}
              onChange={(e) => setNewGroupName(e.target.value)}
              onBlur={commitNewGroup}
              onKeyDown={(e) => {
                if (e.key === 'Escape') {
                  e.preventDefault();
                  setCreatingGroup(false);
                  setNewGroupName('');
                }
              }}
            />
          </form>
        ) : null}
        {favoriteGroups.length === 0 ? (
          favorites.length === 0 ? (
            <div className="fl-bw-fav-empty">
              <div className="fl-bw-tree-hint">暂无收藏，可先新建分组后点 + 添加</div>
              {onAddFavoriteToGroup && activePath ? (
                <button
                  type="button"
                  className="fl-bw-fav-empty-add"
                  onClick={() => onAddFavoriteToGroup(activePath, null)}
                >
                  <PlusIcon size={11} />
                  <span>收藏当前目录</span>
                </button>
              ) : null}
            </div>
          ) : (
            favorites.map((fav) => renderFavoriteRow(fav, false))
          )
        ) : (
          <div className="fl-bw-fav-groups">
            {favoriteGroups.map((group) => {
              const items = favorites.filter((fav) => fav.groupId === group.id);
              const isCollapsed = Boolean(group.collapsed);
              const isDropTarget = dragOverGroupKey === group.id;
              const alreadyInGroup = activeFavoriteGroupId === group.id;
              const addDisabled = !activePath || alreadyInGroup;
              const addLabel = !activePath
                ? '当前没有可收藏的文件夹'
                : alreadyInGroup
                  ? `当前文件夹已在分组 ${group.name}`
                  : `将当前文件夹加入分组 ${group.name}`;
              return (
                <div key={group.id} className="fl-bw-fav-group">
                  <div
                    data-drop-fav={group.id}
                    className={
                      isDropTarget
                        ? 'fl-bw-fav-group-header is-drop-target'
                        : 'fl-bw-fav-group-header'
                    }
                    onDragOver={(e) => {
                      if (!onMoveFavoriteToGroup) return;
                      if (!e.dataTransfer.types.includes(FAV_DRAG_MIME)) return;
                      e.preventDefault();
                      e.dataTransfer.dropEffect = 'move';
                      setDragOverGroupKey(group.id);
                    }}
                    onDragLeave={() => {
                      setDragOverGroupKey((cur) => (cur === group.id ? null : cur));
                    }}
                    onDrop={(e) => handleGroupDrop(e, group.id)}
                  >
                    <button
                      type="button"
                      className="fl-bw-fav-group-toggle"
                      aria-expanded={!isCollapsed}
                      onClick={() => onToggleFavoriteGroupCollapsed?.(group.id)}
                    >
                      {isCollapsed ? <ChevronRightIcon size={11} /> : <ChevronDownIcon size={11} />}
                      <span className="truncate">{group.name}</span>
                      <span className="fl-bw-fav-group-count">{items.length}</span>
                    </button>
                    {onAddFavoriteToGroup ? (
                      <button
                        type="button"
                        className="fl-bw-fav-group-add"
                        title={addLabel}
                        aria-label={addLabel}
                        disabled={addDisabled}
                        onClick={() => onAddFavoriteToGroup(activePath, group.id)}
                      >
                        <PlusIcon size={11} />
                      </button>
                    ) : null}
                  </div>
                  {!isCollapsed ? (
                    items.length === 0 ? (
                      <div className="fl-bw-tree-hint" style={{ paddingLeft: 20 }}>
                        暂无收藏
                      </div>
                    ) : (
                      items.map((fav) => renderFavoriteRow(fav, true))
                    )
                  ) : null}
                </div>
              );
            })}
            {ungroupedFavorites.length > 0 ? (
              <div className="fl-bw-fav-group">
                <div
                  className={
                    dragOverGroupKey === '__ungrouped__'
                      ? 'fl-bw-fav-group-header is-drop-target'
                      : 'fl-bw-fav-group-header'
                  }
                  onDragOver={(e) => {
                    if (!onMoveFavoriteToGroup) return;
                    if (!e.dataTransfer.types.includes(FAV_DRAG_MIME)) return;
                    e.preventDefault();
                    e.dataTransfer.dropEffect = 'move';
                    setDragOverGroupKey('__ungrouped__');
                  }}
                  onDragLeave={() => {
                    setDragOverGroupKey((cur) => (cur === '__ungrouped__' ? null : cur));
                  }}
                  onDrop={(e) => handleGroupDrop(e, null)}
                >
                  <button
                    type="button"
                    className="fl-bw-fav-group-toggle"
                    aria-expanded={!ungroupedCollapsed}
                    onClick={() => setUngroupedCollapsed((prev) => !prev)}
                  >
                    {ungroupedCollapsed ? (
                      <ChevronRightIcon size={11} />
                    ) : (
                      <ChevronDownIcon size={11} />
                    )}
                    <span className="truncate">未分组</span>
                    <span className="fl-bw-fav-group-count">{ungroupedFavorites.length}</span>
                  </button>
                  {onAddFavoriteToGroup ? (
                    <button
                      type="button"
                      className="fl-bw-fav-group-add"
                      title={
                        !activePath
                          ? '当前没有可收藏的文件夹'
                          : activeFavoriteGroupId === null
                            ? '当前文件夹已在未分组'
                            : '将当前文件夹加入未分组'
                      }
                      aria-label={
                        !activePath
                          ? '当前没有可收藏的文件夹'
                          : activeFavoriteGroupId === null
                            ? '当前文件夹已在未分组'
                            : '将当前文件夹加入未分组'
                      }
                      disabled={!activePath || activeFavoriteGroupId === null}
                      onClick={() => onAddFavoriteToGroup(activePath, null)}
                    >
                      <PlusIcon size={11} />
                    </button>
                  ) : null}
                </div>
                {!ungroupedCollapsed
                  ? ungroupedFavorites.map((fav) => renderFavoriteRow(fav, true))
                  : null}
              </div>
            ) : null}
          </div>
        )}
        </div>
      </section>

      <section className="fl-bw-sidebar-section" aria-label="驱动器">
        <div className="fl-bw-sidebar-title">
          {sectionToggle('drives', '驱动器')}
          {onPickDirectory ? (
            <button type="button" className="fl-bw-sidebar-action" onClick={onPickDirectory}>
              <FolderOpenIcon size={14} aria-hidden="true" /> 打开…
            </button>
          ) : null}
        </div>
        <div className="fl-bw-section-items" hidden={collapsed.includes('drives')}>
        {drives.length === 0 ? (
          <div className="fl-bw-tree-hint">无可用驱动器</div>
        ) : (
          <div className="fl-bw-drive-groups">
            {DRIVE_GROUPS.map((group) => {
              const groupDrives = drives.filter((d) => (d.kind ?? 'local') === group.kind);
              if (groupDrives.length === 0) {
                return null;
              }
              return (
                <div key={group.kind} className="fl-bw-drive-group" role="group" aria-label={`${group.label}驱动器`}>
                  <div className="fl-bw-drive-group-label">{group.label}</div>
                  {groupDrives.map((drive) => {
                    const driveKey = defaultNormalizePath(drive.path);
                    const isExp = expanded.has(driveKey);
                    const isActive = driveKey === activeKey;
                    const tooltip = [
                      drive.label || drive.name,
                      drive.fs ? `${drive.path} · ${group.label} · ${drive.fs}` : `${drive.path} · ${group.label}`,
                    ].join('\n');
                    return (
                      <div key={drive.path}>
                        <div
                          data-drop-dir={drive.path}
                          data-drop-expand={!isExp ? 'true' : undefined}
                          className={isActive ? 'fl-bw-nav-row is-active' : 'fl-bw-nav-row'}
                        >
                          <button
                            type="button"
                            className="fl-bw-tree-caret"
                            aria-label={isExp ? `折叠 ${drive.name}` : `展开 ${drive.name}`}
                            onClick={() => toggleExpand(drive.path)}
                          >
                            {isExp ? <ChevronDownIcon size={11} /> : <ChevronRightIcon size={11} />}
                          </button>
                          <button
                            type="button"
                            className="fl-bw-nav-item"
                            title={tooltip}
                            onClick={() => onNavigate(drive.path)}
                            onAuxClick={(e) => {
                              if (e.button === 1) {
                                e.preventDefault();
                                onOpenInNewTab(drive.path);
                              }
                            }}
                            onContextMenu={(e) => {
                              if (!onPathContextMenu) return;
                              e.preventDefault();
                              e.stopPropagation();
                              onPathContextMenu(drive.path, drive.label || drive.name, e);
                            }}
                          >
                            <span className={`fl-bw-drive-icon is-${group.kind}`}>
                              {renderDriveIcon(drive, group.kind)}
                            </span>
                            <span className="truncate">{drive.label || drive.name}</span>
                          </button>
                        </div>
                        {renderTreeNodes(drive.path, 1)}
                      </div>
                    );
                  })}
                </div>
              );
            })}
          </div>
        )}
        </div>
      </section>

      {projects.length > 0 ? (
        <section className="fl-bw-sidebar-section" aria-label="项目">
          <div className="fl-bw-sidebar-title">
            {sectionToggle('projects', '项目')}
          </div>
          <div className="fl-bw-section-items" hidden={collapsed.includes('projects')}>
          {projects.slice(0, 8).map((proj) => {
            const isActive = defaultNormalizePath(proj.rootPath) === activeKey;
            return (
              <div key={proj.id} data-drop-dir={proj.rootPath} className={isActive ? 'fl-bw-nav-row is-active' : 'fl-bw-nav-row'}>
                <button
                  type="button"
                  className="fl-bw-nav-item"
                  title={proj.rootPath}
                  onClick={() => onNavigate(proj.rootPath)}
                  onContextMenu={(e) => {
                    if (!onPathContextMenu) return;
                    e.preventDefault();
                    e.stopPropagation();
                    onPathContextMenu(proj.rootPath, proj.name, e);
                  }}
                >
                  <FolderKanbanIcon size={13} />
                  <span className="truncate">{proj.name}</span>
                </button>
              </div>
            );
          })}
          </div>
        </section>
      ) : null}

      {(() => {
        const pinnedKeys = new Set([
          ...projects.slice(0, 8).map((proj) => defaultNormalizePath(proj.rootPath)),
          ...favorites.map((fav) => defaultNormalizePath(fav.path)),
        ]);
        const filteredRecents = recents
          .filter((recentPath) => !pinnedKeys.has(defaultNormalizePath(recentPath)))
          .slice(0, 6);
        if (filteredRecents.length === 0) return null;
        return (
          <section className="fl-bw-sidebar-section" aria-label="最近访问">
            <div className="fl-bw-sidebar-title">
              {sectionToggle('recents', '最近访问')}
            </div>
            <div className="fl-bw-section-items" hidden={collapsed.includes('recents')}>
            {filteredRecents.map((recentPath) => {
              const isActive = defaultNormalizePath(recentPath) === activeKey;
              return (
                <div key={recentPath} data-drop-dir={recentPath} className={isActive ? 'fl-bw-nav-row is-active' : 'fl-bw-nav-row'}>
                  <button
                    type="button"
                    className="fl-bw-nav-item"
                    title={recentPath}
                    onClick={() => onNavigate(recentPath)}
                    onContextMenu={(e) => {
                      if (!onPathContextMenu) return;
                      e.preventDefault();
                      e.stopPropagation();
                      onPathContextMenu(recentPath, getPathLeaf(recentPath), e);
                    }}
                  >
                    <FolderIcon size={13} />
                    <MiddleEllipsis className="truncate" text={getPathLeaf(recentPath)} title={recentPath} style={{flex:"1 1 0"}}/>
                  </button>
                </div>
              );
            })}
            </div>
          </section>
        );
      })()}
    <WorkspaceOutlet region="left" /></aside>
  );
});
