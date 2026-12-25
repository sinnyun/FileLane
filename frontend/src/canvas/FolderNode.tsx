import { Handle, Position, type NodeProps } from '@xyflow/react';
import { memo, useMemo, useState } from 'react';
import type { FsEntry } from '../api/types';
import {
  ArchiveIcon,
  BracesIcon,
  ChevronRightIcon,
  CloseIcon,
  CollapseIcon,
  ExternalIcon,
  FileCodeIcon,
  FileIcon,
  FileTextIcon,
  FolderIcon,
  FolderOpenIcon,
  FolderPlusIcon,
  ImageIcon,
  LinkIcon,
  MusicIcon,
  PinIcon,
  RefreshIcon,
  SearchIcon,
} from '../components/icons';
import { formatFileSize, getFileCategory, pathKey } from '../lib/format';
import type { FolderCanvasNode } from './types';

function renderEntryIcon(entry: FsEntry, isExpanded: boolean) {
  if (entry.kind === 'dir') {
    return isExpanded ? <FolderOpenIcon size={15} /> : <FolderIcon size={15} />;
  }
  if (entry.kind === 'symlink') {
    return <LinkIcon size={14} />;
  }
  switch (getFileCategory(entry.extension)) {
    case 'code':
      return <FileCodeIcon size={14} />;
    case 'image':
      return <ImageIcon size={14} />;
    case 'data':
      return <BracesIcon size={14} />;
    case 'doc':
      return <FileTextIcon size={14} />;
    case 'archive':
      return <ArchiveIcon size={14} />;
    case 'media':
      return <MusicIcon size={14} />;
    default:
      return <FileIcon size={14} />;
  }
}

function FolderNodeComponent({ id, data, selected }: NodeProps<FolderCanvasNode>) {
  const [filter, setFilter] = useState('');

  const expandedSet = useMemo(() => new Set(data.expandedPaths.map(pathKey)), [data.expandedPaths]);
  const previewSet = useMemo(() => new Set(data.previewPaths.map(pathKey)), [data.previewPaths]);

  const filteredEntries = useMemo(() => {
    const query = filter.trim().toLowerCase();
    if (!query) {
      return data.entries;
    }
    return data.entries.filter((entry) => entry.name.toLowerCase().includes(query));
  }, [data.entries, filter]);

  const showFilter = data.entries.length > 6;
  const folderCount = data.entries.filter((entry) => entry.kind === 'dir').length;
  const fileCount = data.entries.length - folderCount;

  return (
    <div
      className={`fl-node fl-folder-node${selected ? ' is-selected' : ''}${data.isActive ? ' is-active' : ''}${data.isRoot ? ' is-root' : ''}`}
      onContextMenu={(event) => {
        event.preventDefault();
        event.stopPropagation();
        data.callbacks.onContextMenu(event, { kind: 'folder', nodeId: id, path: data.path });
      }}
    >
      {!data.isRoot && (
        <Handle
          type="target"
          position={Position.Left}
          className="fl-handle fl-handle--target"
          isConnectable={false}
        />
      )}

      <div className="fl-node__header">
        <div className="fl-node__title-group">
          <span className="fl-node__badge-icon" aria-hidden="true">
            {data.isRoot ? <FolderOpenIcon size={16} /> : <FolderIcon size={16} />}
          </span>
          <div className="fl-node__titles">
            <div className="fl-node__name" title={data.path}>
              {data.name}
            </div>
            <div className="fl-node__sub">
              <span>{data.loading ? '加载中…' : `${folderCount} 文件夹 · ${fileCount} 文件`}</span>
              {data.depth > 0 && <span className="fl-node__depth">L{data.depth}</span>}
            </div>
          </div>
        </div>

        <div className="fl-node__actions nodrag">
          <button
            type="button"
            className={`fl-mini-btn${data.isPinned ? ' is-pinned' : ''}`}
            title={data.isPinned ? '取消收藏' : '收藏到侧栏'}
            aria-label={data.isPinned ? '取消收藏' : '收藏到侧栏'}
            onClick={() => data.callbacks.onTogglePin(data.path, data.name)}
          >
            <PinIcon size={13} />
          </button>
          <button
            type="button"
            className="fl-mini-btn"
            title="新建子文件夹"
            aria-label="新建子文件夹"
            onClick={() => data.callbacks.onNewFolder(data.path)}
          >
            <FolderPlusIcon size={13} />
          </button>
          <button
            type="button"
            className="fl-mini-btn"
            title="刷新目录"
            aria-label="刷新目录"
            onClick={() => data.callbacks.onRefreshFolder(id)}
          >
            <RefreshIcon size={13} className={data.loading ? 'is-spinning' : undefined} />
          </button>
          {data.hasOutgoingChildren && (
            <button
              type="button"
              className="fl-mini-btn"
              title="收起子级节点"
              aria-label="收起子级节点"
              onClick={() => data.callbacks.onCollapseChildren(id)}
            >
              <CollapseIcon size={13} />
            </button>
          )}
          <button
            type="button"
            className="fl-mini-btn"
            title="在系统资源管理器中打开"
            aria-label="在系统资源管理器中打开"
            onClick={() => data.callbacks.onOpenExternal(data.path)}
          >
            <ExternalIcon size={13} />
          </button>
          {!data.isRoot && (
            <button
              type="button"
              className="fl-mini-btn fl-mini-btn--danger"
              title="关闭节点"
              aria-label="关闭节点"
              onClick={() => data.callbacks.onCloseNode(id)}
            >
              <CloseIcon size={13} />
            </button>
          )}
        </div>
      </div>

      {showFilter && (
        <div className="fl-node__filter nodrag nopan">
          <SearchIcon size={13} />
          <input
            type="text"
            value={filter}
            onChange={(event) => setFilter(event.target.value)}
            placeholder="筛选当前目录…"
            aria-label={`筛选 ${data.name}`}
          />
          {filter && (
            <button
              type="button"
              className="fl-filter-clear"
              onClick={() => setFilter('')}
              aria-label="清空筛选"
            >
              <CloseIcon size={11} />
            </button>
          )}
        </div>
      )}

      <div className="fl-node__body nodrag nopan nowheel">
        {data.loading && data.entries.length === 0 ? (
          <div className="fl-node__state">
            <span className="fl-spinner" aria-hidden="true" />
            <span>正在读取目录内容…</span>
          </div>
        ) : data.error ? (
          <div className="fl-node__state fl-node__state--error" role="alert">
            <span>{data.error}</span>
            <button
              type="button"
              className="fl-text-btn"
              onClick={() => data.callbacks.onRefreshFolder(id)}
            >
              重试
            </button>
          </div>
        ) : filteredEntries.length === 0 ? (
          <div className="fl-node__state">
            <span>{filter.trim() ? '没有匹配的项目' : '空文件夹'}</span>
          </div>
        ) : (
          <ul className="fl-entry-list" role="list">
            {filteredEntries.map((entry) => {
              const key = pathKey(entry.path);
              const isDir = entry.kind === 'dir';
              const isExpanded = isDir && expandedSet.has(key);
              const isPreviewed = !isDir && previewSet.has(key);
              const category = isDir ? 'folder' : getFileCategory(entry.extension);

              return (
                <li
                  key={entry.path}
                  className={`fl-entry${entry.isHidden ? ' is-hidden' : ''}${isExpanded ? ' is-expanded' : ''}${isPreviewed ? ' is-previewed' : ''}`}
                  onContextMenu={(event) => {
                    event.preventDefault();
                    event.stopPropagation();
                    data.callbacks.onContextMenu(event, {
                      kind: 'entry',
                      nodeId: id,
                      path: entry.path,
                      entry,
                    });
                  }}
                >
                  <button
                    type="button"
                    className="fl-entry__main"
                    onClick={() =>
                      isDir
                        ? data.callbacks.onToggleFolder(id, entry)
                        : data.callbacks.onPreviewFile(id, entry)
                    }
                    title={
                      isDir
                        ? isExpanded
                          ? `收起或聚焦 ${entry.name}`
                          : `在画布右侧展开 ${entry.name}`
                        : `在画布右侧预览 ${entry.name}`
                    }
                  >
                    <span className={`fl-entry__icon fl-entry__icon--${category}`}>
                      {renderEntryIcon(entry, isExpanded)}
                    </span>
                    <span className="fl-entry__name">{entry.name}</span>
                    {!isDir && (
                      <span className="fl-entry__meta">{formatFileSize(entry.size)}</span>
                    )}
                    {isDir && (
                      <span
                        className={`fl-entry__chevron${isExpanded ? ' is-expanded' : ''}${entry.hasChildren === false ? ' is-empty' : ''}`}
                      >
                        <ChevronRightIcon size={13} />
                      </span>
                    )}
                    {(isExpanded || isPreviewed) && (
                      <span
                        className={`fl-entry__link-dot${isPreviewed ? ' is-preview' : ''}`}
                        aria-hidden="true"
                      />
                    )}
                  </button>
                </li>
              );
            })}
          </ul>
        )}
      </div>

      {(data.truncated || data.hiddenCount > 0) && (
        <div className="fl-node__footer">
          {data.truncated && (
            <span>
              已显示前 {data.entries.length} / {data.totalCount} 项
            </span>
          )}
          {!data.truncated && data.hiddenCount > 0 && (
            <span>含 {data.hiddenCount} 个隐藏项目</span>
          )}
        </div>
      )}

      <Handle
        type="source"
        position={Position.Right}
        className="fl-handle fl-handle--source"
        isConnectable={false}
      />
    </div>
  );
}

export const FolderNode = memo(FolderNodeComponent);
