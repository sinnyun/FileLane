import type { RootEntry } from '../api/types';
import type { PinnedFolder } from '../canvas/types';
import type { BackendStatus } from '../hooks/useBackendStatus';
import { pathKey } from '../lib/format';
import {
  CloseIcon,
  CollapseIcon,
  DriveIcon,
  EyeIcon,
  EyeOffIcon,
  FitViewIcon,
  FolderIcon,
  FolderOpenIcon,
  HomeIcon,
  InfoIcon,
  LayoutIcon,
  LogoMark,
  PinIcon,
  RefreshIcon,
} from './icons';

interface CanvasSidebarProps {
  roots: RootEntry[];
  activeRootPath: string;
  pinnedFolders: PinnedFolder[];
  showHidden: boolean;
  nodeCount: number;
  backend: BackendStatus;
  onSelectRoot: (path: string) => void;
  onUnpinFolder: (path: string) => void;
  onToggleHidden: () => void;
  onAutoLayout: () => void;
  onFitView: () => void;
  onCollapseAll: () => void;
  onOpenSystemModal: () => void;
}

function renderRootIcon(kind: RootEntry['kind']) {
  switch (kind) {
    case 'home':
      return <HomeIcon size={15} />;
    case 'drive':
      return <DriveIcon size={15} />;
    case 'workspace':
      return <FolderOpenIcon size={15} />;
    default:
      return <FolderIcon size={15} />;
  }
}

export function CanvasSidebar({
  roots,
  activeRootPath,
  pinnedFolders,
  showHidden,
  nodeCount,
  backend,
  onSelectRoot,
  onUnpinFolder,
  onToggleHidden,
  onAutoLayout,
  onFitView,
  onCollapseAll,
  onOpenSystemModal,
}: CanvasSidebarProps) {
  const activeKey = pathKey(activeRootPath || '');

  return (
    <aside className="fl-sidebar" aria-label="快速导航">
      <div className="fl-sidebar__brand">
        <LogoMark size={36} />
        <div className="fl-sidebar__brand-text">
          <span className="fl-sidebar__name">FileLane</span>
          <span className="fl-sidebar__tagline">CANVAS EXPLORER</span>
        </div>
      </div>

      <div className="fl-sidebar__scroll">
        <section className="fl-sidebar__section" aria-label="快速位置">
          <div className="fl-sidebar__label">快速位置</div>
          {roots.length === 0 ? (
            <div className="fl-sidebar__empty">
              {backend.status === 'offline' ? '后端未连接' : '正在发现位置…'}
            </div>
          ) : (
            <ul className="fl-sidebar__list" role="list">
              {roots.map((root) => {
                const isSelected = activeKey !== '' && pathKey(root.path) === activeKey;
                return (
                  <li key={root.id}>
                    <button
                      type="button"
                      className={`fl-side-item${isSelected ? ' is-active' : ''}`}
                      onClick={() => onSelectRoot(root.path)}
                      title={root.path}
                    >
                      <span className="fl-side-item__icon">{renderRootIcon(root.kind)}</span>
                      <span className="fl-side-item__label">{root.label}</span>
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
        </section>

        {pinnedFolders.length > 0 && (
          <section className="fl-sidebar__section" aria-label="收藏目录">
            <div className="fl-sidebar__label">收藏目录</div>
            <ul className="fl-sidebar__list" role="list">
              {pinnedFolders.map((item) => {
                const isSelected = activeKey !== '' && pathKey(item.path) === activeKey;
                return (
                  <li key={item.path} className="fl-side-pinned-row">
                    <button
                      type="button"
                      className={`fl-side-item${isSelected ? ' is-active' : ''}`}
                      onClick={() => onSelectRoot(item.path)}
                      title={item.path}
                    >
                      <span className="fl-side-item__icon">
                        <PinIcon size={14} />
                      </span>
                      <span className="fl-side-item__label">{item.name}</span>
                    </button>
                    <button
                      type="button"
                      className="fl-side-unpin"
                      onClick={() => onUnpinFolder(item.path)}
                      aria-label={`取消收藏 ${item.name}`}
                      title="取消收藏"
                    >
                      <CloseIcon size={12} />
                    </button>
                  </li>
                );
              })}
            </ul>
          </section>
        )}

        <section className="fl-sidebar__section" aria-label="画布控制">
          <div className="fl-sidebar__label">画布控制</div>
          <div className="fl-side-controls">
            <button
              type="button"
              className={`fl-side-control${showHidden ? ' is-on' : ''}`}
              onClick={onToggleHidden}
              aria-pressed={showHidden}
            >
              {showHidden ? <EyeIcon size={14} /> : <EyeOffIcon size={14} />}
              <span>{showHidden ? '隐藏文件：显示' : '隐藏文件：隐藏'}</span>
            </button>
            <button type="button" className="fl-side-control" onClick={onAutoLayout}>
              <LayoutIcon size={14} />
              <span>自动树状排版</span>
            </button>
            <button type="button" className="fl-side-control" onClick={onFitView}>
              <FitViewIcon size={14} />
              <span>适应全部节点</span>
            </button>
            <button
              type="button"
              className="fl-side-control"
              onClick={onCollapseAll}
              disabled={nodeCount <= 1}
            >
              <CollapseIcon size={14} />
              <span>收起至根目录</span>
            </button>
          </div>
        </section>
      </div>

      <div className="fl-sidebar__footer">
        <div className={`fl-status-card fl-status-card--${backend.status}`}>
          <button
            type="button"
            className="fl-status-card__main"
            onClick={onOpenSystemModal}
            aria-label="查看后端运行环境详情"
          >
            <span className={`status-dot status-dot--${backend.status}`} aria-hidden="true" />
            <span className="fl-status-card__text">
              <span className="fl-status-card__title">
                {backend.status === 'online'
                  ? '后端已连接'
                  : backend.status === 'checking'
                    ? '正在连接…'
                    : '后端未连接'}
              </span>
              <span className="fl-status-card__meta">
                {backend.status === 'online' && backend.latencyMs !== null
                  ? `${backend.latencyMs} ms · v${backend.health?.version ?? '0.1.0'}`
                  : '127.0.0.1:47821'}
              </span>
            </span>
            <InfoIcon size={14} className="fl-status-card__info" />
          </button>
          <button
            type="button"
            className="fl-status-card__refresh"
            onClick={() => void backend.refresh()}
            disabled={backend.isRefreshing}
            aria-label="重新检测后端连接"
            title="重新检测后端连接"
          >
            <RefreshIcon size={14} className={backend.isRefreshing ? 'is-spinning' : undefined} />
          </button>
        </div>
      </div>
    </aside>
  );
}
