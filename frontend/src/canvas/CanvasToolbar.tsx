import { useEffect, useRef, useState } from 'react';
import type { FsEntry } from '../api/types';
import {
  ChevronRightIcon,
  CloseIcon,
  ExternalIcon,
  FileIcon,
  FitViewIcon,
  FolderIcon,
  FolderPlusIcon,
  LayoutIcon,
  RefreshIcon,
  SearchIcon,
} from '../components/icons';
import { formatFileSize, splitPathSegments } from '../lib/format';

interface CanvasToolbarProps {
  currentPath: string;
  activeFolderPath: string;
  nodeCount: number;
  isSearching: boolean;
  searchResults: FsEntry[] | null;
  searchError: string | null;
  searchTruncated: boolean;
  onNavigatePath: (path: string) => void;
  onSearch: (query: string) => void;
  onClearSearch: () => void;
  onSelectSearchResult: (entry: FsEntry) => void;
  onNewFolder: () => void;
  onAutoLayout: () => void;
  onFitView: () => void;
  onRefreshAll: () => void;
  onOpenExternal: (path: string) => void;
}

export function CanvasToolbar({
  currentPath,
  activeFolderPath,
  nodeCount,
  isSearching,
  searchResults,
  searchError,
  searchTruncated,
  onNavigatePath,
  onSearch,
  onClearSearch,
  onSelectSearchResult,
  onNewFolder,
  onAutoLayout,
  onFitView,
  onRefreshAll,
  onOpenExternal,
}: CanvasToolbarProps) {
  const [editingPath, setEditingPath] = useState(false);
  const [pathDraft, setPathDraft] = useState(activeFolderPath || currentPath);
  const [query, setQuery] = useState('');
  const [searchFocused, setSearchFocused] = useState(false);
  const pathInputRef = useRef<HTMLInputElement>(null);
  const searchInputRef = useRef<HTMLInputElement>(null);
  const searchWrapRef = useRef<HTMLDivElement>(null);

  const segments = splitPathSegments(activeFolderPath || currentPath);

  useEffect(() => {
    if (editingPath) {
      pathInputRef.current?.focus();
      pathInputRef.current?.select();
    }
  }, [editingPath]);

  useEffect(() => {
    function handleKeyDown(event: KeyboardEvent) {
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'l') {
        event.preventDefault();
        setPathDraft(activeFolderPath || currentPath);
        setEditingPath(true);
      } else if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'k') {
        event.preventDefault();
        searchInputRef.current?.focus();
      }
    }
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [activeFolderPath, currentPath]);

  useEffect(() => {
    function handleClickOutside(event: MouseEvent) {
      if (searchWrapRef.current && !searchWrapRef.current.contains(event.target as Node)) {
        setSearchFocused(false);
      }
    }
    document.addEventListener('mousedown', handleClickOutside);
    return () => document.removeEventListener('mousedown', handleClickOutside);
  }, []);

  function submitPath(event: React.FormEvent) {
    event.preventDefault();
    const trimmed = pathDraft.trim();
    if (trimmed) {
      onNavigatePath(trimmed);
    }
    setEditingPath(false);
  }

  function submitSearch(event: React.FormEvent) {
    event.preventDefault();
    const trimmed = query.trim();
    if (trimmed) {
      onSearch(trimmed);
      setSearchFocused(true);
    }
  }

  const showDropdown = searchFocused && (isSearching || searchResults !== null || searchError !== null);

  return (
    <header className="fl-toolbar" aria-label="画布工具栏">
      <div className="fl-toolbar__path-area">
        {editingPath ? (
          <form className="fl-path-form" onSubmit={submitPath}>
            <input
              ref={pathInputRef}
              type="text"
              className="fl-path-input"
              value={pathDraft}
              onChange={(event) => setPathDraft(event.target.value)}
              onBlur={() => setEditingPath(false)}
              onKeyDown={(event) => {
                if (event.key === 'Escape') {
                  setPathDraft(activeFolderPath || currentPath);
                  setEditingPath(false);
                }
              }}
              aria-label="输入文件夹路径"
              placeholder="输入目录路径并回车…"
            />
          </form>
        ) : (
          <div className="fl-breadcrumbs" role="navigation" aria-label="当前路径">
            {segments.length === 0 ? (
              <span className="fl-breadcrumb-empty">未选择目录</span>
            ) : (
              segments.map((segment, index) => (
                <span className="fl-breadcrumb-item" key={segment.path}>
                  {index > 0 && <ChevronRightIcon size={12} className="fl-breadcrumb-sep" />}
                  <button
                    type="button"
                    className={`fl-breadcrumb-btn${index === segments.length - 1 ? ' is-current' : ''}`}
                    onClick={() => onNavigatePath(segment.path)}
                    title={segment.path}
                  >
                    {segment.label}
                  </button>
                </span>
              ))
            )}
            <button
              type="button"
              className="fl-breadcrumb-edit"
              onClick={() => {
                setPathDraft(activeFolderPath || currentPath);
                setEditingPath(true);
              }}
              title="编辑路径 (Ctrl+L)"
              aria-label="编辑路径"
            >
              Ctrl+L
            </button>
          </div>
        )}
      </div>

      <div className="fl-search" ref={searchWrapRef}>
        <form className="fl-search__form" onSubmit={submitSearch}>
          <SearchIcon size={14} />
          <input
            ref={searchInputRef}
            type="text"
            value={query}
            onFocus={() => setSearchFocused(true)}
            onChange={(event) => {
              const next = event.target.value;
              setQuery(next);
              if (!next.trim()) {
                onClearSearch();
              }
            }}
            placeholder="搜索当前根目录… (Ctrl+K)"
            aria-label="搜索文件或文件夹"
          />
          {query && (
            <button
              type="button"
              className="fl-filter-clear"
              onClick={() => {
                setQuery('');
                onClearSearch();
              }}
              aria-label="清除搜索"
            >
              <CloseIcon size={12} />
            </button>
          )}
        </form>

        {showDropdown && (
          <div className="fl-search__dropdown" role="listbox" aria-label="搜索结果">
            {isSearching ? (
              <div className="fl-search__state">正在搜索…</div>
            ) : searchError ? (
              <div className="fl-search__state is-error">{searchError}</div>
            ) : searchResults && searchResults.length === 0 ? (
              <div className="fl-search__state">未找到匹配项</div>
            ) : (
              <>
                <ul className="fl-search__list" role="list">
                  {searchResults?.map((entry) => (
                    <li key={entry.path}>
                      <button
                        type="button"
                        className="fl-search__result"
                        onClick={() => {
                          onSelectSearchResult(entry);
                          setSearchFocused(false);
                        }}
                      >
                        <span
                          className={`fl-entry__icon ${entry.kind === 'dir' ? 'fl-entry__icon--folder' : 'fl-entry__icon--generic'}`}
                        >
                          {entry.kind === 'dir' ? <FolderIcon size={14} /> : <FileIcon size={14} />}
                        </span>
                        <span className="fl-search__result-body">
                          <span className="fl-search__result-name">{entry.name}</span>
                          <span className="fl-search__result-path">{entry.path}</span>
                        </span>
                        {entry.kind !== 'dir' && (
                          <span className="fl-entry__meta">{formatFileSize(entry.size)}</span>
                        )}
                      </button>
                    </li>
                  ))}
                </ul>
                {searchTruncated && (
                  <div className="fl-search__hint">结果已截断，请输入更精确的关键词。</div>
                )}
              </>
            )}
          </div>
        )}
      </div>

      <div className="fl-toolbar__actions">
        <span className="fl-node-counter" title="当前画布节点数">
          {nodeCount} 节点
        </span>
        <button
          type="button"
          className="fl-tool-btn"
          onClick={onNewFolder}
          title="在当前目录新建文件夹"
          aria-label="新建文件夹"
          disabled={!activeFolderPath}
        >
          <FolderPlusIcon size={15} />
          <span>新建</span>
        </button>
        <button
          type="button"
          className="fl-tool-btn"
          onClick={onAutoLayout}
          title="自动排版所有节点"
          aria-label="自动排版"
        >
          <LayoutIcon size={15} />
          <span>排版</span>
        </button>
        <button
          type="button"
          className="fl-tool-icon-btn"
          onClick={onFitView}
          title="适应画布视野"
          aria-label="适应画布视野"
        >
          <FitViewIcon size={15} />
        </button>
        <button
          type="button"
          className="fl-tool-icon-btn"
          onClick={onRefreshAll}
          title="刷新全部节点"
          aria-label="刷新全部节点"
        >
          <RefreshIcon size={15} />
        </button>
        <button
          type="button"
          className="fl-tool-icon-btn"
          onClick={() => onOpenExternal(activeFolderPath || currentPath)}
          title="在系统资源管理器中打开"
          aria-label="在系统资源管理器中打开"
          disabled={!currentPath}
        >
          <ExternalIcon size={15} />
        </button>
      </div>
    </header>
  );
}
