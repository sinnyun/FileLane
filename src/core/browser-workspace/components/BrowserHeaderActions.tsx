import { FolderKanbanIcon } from '@shared/icons';
import { FileBrowserSearchField } from '../../file-browser/components/FileBrowserSearchField';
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
    <FileBrowserSearchField
      inputRef={inputRef}
      query={query}
      onChange={onChange}
      inTitleBar
      placeholder={hint}
      name={`搜索${scope}`}
      testId="browse-title-search"
      scopeLabel={pane ? scope : undefined}
      title={`搜索${scope} (Ctrl+F)`}
    />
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
