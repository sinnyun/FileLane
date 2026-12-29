import { FolderKanbanIcon, SearchIcon } from '@shared/icons';
import type { Ref } from 'react';
import type { ProjectRecord } from '../../shell/projectStore';

export function BrowserHeaderSearch({
  inputRef,
  query,
  onChange,
  columns,
  pane,
}: {
  inputRef: Ref<HTMLInputElement>;
  query: string;
  onChange: (value: string) => void;
  columns: boolean;
  pane?: 'left' | 'right';
}) {
  const hint = columns ? '筛选当前列…' : '搜索文件、文件夹…';
  const scope = columns
    ? '当前列'
    : pane === 'right'
      ? '右窗格'
      : pane === 'left'
        ? '左窗格'
        : '当前目录';
  return (
    <label className="fl-bw-header-search" title={`搜索${scope} (Ctrl+F)`}>
      <SearchIcon size={15} />
      <input
        ref={inputRef}
        type="search"
        data-testid="browse-title-search"
        placeholder={hint}
        aria-label={`搜索${scope}`}
        value={query}
        onChange={(e) => onChange(e.currentTarget.value)}
        onKeyDown={(e) => {
          if (e.key === 'Escape' && query) {
            e.preventDefault();
            e.stopPropagation();
            onChange('');
          }
        }}
      />
      {pane && <small aria-hidden="true">{scope}</small>}
    </label>
  );
}

export function OpenFolderProjectButton({
  project,
  onOpen,
}: {
  project: ProjectRecord | null | undefined;
  onOpen?: (path: string) => void;
}) {
  if (!project || !onOpen) return null;
  return (
    <button
      type="button"
      className="fl-fb-icon-btn fl-bw-open-project"
      aria-label="在项目画布中打开"
      title={`在项目画布中打开「${project.name}」`}
      onClick={() => onOpen(project.rootPath)}
    >
      <FolderKanbanIcon size={15} />
    </button>
  );
}
