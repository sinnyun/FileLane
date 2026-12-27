import { memo, useCallback, useEffect, useState } from 'react';
import ChevronDownIcon from 'kubai-icons-react/line/icons/chevron-down';
import ChevronRightIcon from 'kubai-icons-react/line/icons/chevron-right';
import FolderIcon from 'kubai-icons-react/line/icons/folder';
import FolderKanbanIcon from 'kubai-icons-react/line/icons/folder-kanban';
import HardDriveIcon from 'kubai-icons-react/line/icons/hard-drive';
import XIcon from 'kubai-icons-react/line/icons/x';
import type { DriveEntry, IndexedEntrySummary } from '@shared/domain';
import { IPC_COMMANDS } from '@shared/protocol';
import { defaultNormalizePath, getPathLeaf } from '../../file-browser';
import type { BridgeService } from '../../services/bridge.service';
import type { ProjectRecord } from '../../shell/projectStore';
import type { FavoriteFolder } from '../types';

export interface BrowserSidebarProps {
  bridge: BridgeService;
  activePath: string;
  favorites: readonly FavoriteFolder[];
  recents: readonly string[];
  projects: readonly ProjectRecord[];
  onNavigate: (path: string) => void;
  onOpenInNewTab: (path: string) => void;
  onRemoveFavorite: (path: string) => void;
  onPickDirectory?: () => void;
}

export const BrowserSidebar = memo(function BrowserSidebar({
  bridge,
  activePath,
  favorites,
  recents,
  projects,
  onNavigate,
  onOpenInNewTab,
  onRemoveFavorite,
  onPickDirectory,
}: BrowserSidebarProps) {
  const [drives, setDrives] = useState<DriveEntry[]>([]);
  const [expanded, setExpanded] = useState<Set<string>>(() => new Set());
  const [folderCache, setFolderCache] = useState<Map<string, IndexedEntrySummary[]>>(() => new Map());
  const [loadingPaths, setLoadingPaths] = useState<Set<string>>(() => new Set());

  const activeKey = activePath ? defaultNormalizePath(activePath) : '';

  useEffect(() => {
    let alive = true;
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
            >
              <FolderIcon size={13} />
              <span className="truncate">{dir.name}</span>
            </button>
          </div>
          {renderTreeNodes(dir.path, depth + 1)}
        </div>
      );
    });
  };

  return (
    <aside className="fl-bw-sidebar" aria-label="浏览导航栏">
      <section className="fl-bw-sidebar-section">
        <div className="fl-bw-sidebar-title">
          <span>收藏夹</span>
        </div>
        {favorites.length === 0 ? (
          <div className="fl-bw-tree-hint">点击地址栏 ☆ 收藏目录</div>
        ) : (
          favorites.map((fav) => {
            const isActive = defaultNormalizePath(fav.path) === activeKey;
            return (
              <div key={fav.path} className={isActive ? 'fl-bw-nav-row is-active' : 'fl-bw-nav-row'}>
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
                >
                  <span className="fl-bw-star-glyph">★</span>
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
          })
        )}
      </section>

      <section className="fl-bw-sidebar-section">
        <div className="fl-bw-sidebar-title">
          <span>驱动器</span>
          {onPickDirectory ? (
            <button type="button" className="fl-bw-sidebar-action" onClick={onPickDirectory}>
              打开…
            </button>
          ) : null}
        </div>
        {drives.length === 0 ? (
          <div className="fl-bw-tree-hint">无可用驱动器</div>
        ) : (
          drives.map((drive) => {
            const driveKey = defaultNormalizePath(drive.path);
            const isExp = expanded.has(driveKey);
            const isActive = driveKey === activeKey;
            return (
              <div key={drive.path}>
                <div className={isActive ? 'fl-bw-nav-row is-active' : 'fl-bw-nav-row'}>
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
                    title={drive.path}
                    onClick={() => onNavigate(drive.path)}
                    onAuxClick={(e) => {
                      if (e.button === 1) {
                        e.preventDefault();
                        onOpenInNewTab(drive.path);
                      }
                    }}
                  >
                    <HardDriveIcon size={13} />
                    <span className="truncate">{drive.label || drive.name}</span>
                  </button>
                </div>
                {renderTreeNodes(drive.path, 1)}
              </div>
            );
          })
        )}
      </section>

      {projects.length > 0 ? (
        <section className="fl-bw-sidebar-section">
          <div className="fl-bw-sidebar-title">
            <span>项目</span>
          </div>
          {projects.slice(0, 8).map((proj) => {
            const isActive = defaultNormalizePath(proj.rootPath) === activeKey;
            return (
              <div key={proj.id} className={isActive ? 'fl-bw-nav-row is-active' : 'fl-bw-nav-row'}>
                <button
                  type="button"
                  className="fl-bw-nav-item"
                  title={proj.rootPath}
                  onClick={() => onNavigate(proj.rootPath)}
                >
                  <FolderKanbanIcon size={13} />
                  <span className="truncate">{proj.name}</span>
                </button>
              </div>
            );
          })}
        </section>
      ) : null}

      {recents.length > 0 ? (
        <section className="fl-bw-sidebar-section">
          <div className="fl-bw-sidebar-title">
            <span>最近访问</span>
          </div>
          {recents.slice(0, 8).map((recentPath) => {
            const isActive = defaultNormalizePath(recentPath) === activeKey;
            return (
              <div key={recentPath} className={isActive ? 'fl-bw-nav-row is-active' : 'fl-bw-nav-row'}>
                <button
                  type="button"
                  className="fl-bw-nav-item"
                  title={recentPath}
                  onClick={() => onNavigate(recentPath)}
                >
                  <FolderIcon size={13} />
                  <span className="truncate">{getPathLeaf(recentPath)}</span>
                </button>
              </div>
            );
          })}
        </section>
      ) : null}
    </aside>
  );
});
