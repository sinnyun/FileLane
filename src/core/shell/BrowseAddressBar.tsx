import { FolderKanbanIcon, FolderOpenIcon, SaveIcon } from '@shared/icons';
import { memo } from 'react';
import type { ProjectRecord } from './projectStore';

export type ProjectSaveState = 'idle' | 'dirty' | 'saving' | 'saved';

export interface BrowseAddressBarProps {
  activeProject: ProjectRecord | null;
  projectSaveState: ProjectSaveState;
  compact?: boolean;
  onOpenProjectManager: () => void;
  onSaveProject: () => void;
  onBrowseProjectRoot: () => void;
}

/**
 * Project status strip:
 * root path, auto-save status, and quick buttons to save or open in Browse.
 * Renders inline inside the project tab bar when `compact` is set.
 */
export const BrowseAddressBar = memo(function BrowseAddressBar({
  activeProject,
  projectSaveState,
  compact = false,
  onOpenProjectManager,
  onSaveProject,
  onBrowseProjectRoot,
}: BrowseAddressBarProps) {
  const saveLabel =
    projectSaveState === 'saving'
      ? '保存中…'
      : projectSaveState === 'dirty'
        ? '未保存'
        : projectSaveState === 'saved'
          ? '已保存至项目'
          : '项目就绪';

  return (
    <div
      className={compact ? 'fl-address-bar is-compact' : 'fl-address-bar'}
      data-testid="project-status-bar"
    >
      {!compact && (
        <button
          type="button"
          className="fl-addr-project-btn"
          onClick={onOpenProjectManager}
          title="打开项目管理面板"
        >
          <FolderKanbanIcon size={13} />
          <span>{activeProject ? activeProject.name : '选择项目…'}</span>
        </button>
      )}

      {activeProject ? (
        <>
          <div className="fl-addr-path-display" title={activeProject.rootPath}>
            <span className="truncate">{activeProject.rootPath}</span>
          </div>
          <span className={`fl-save-pill is-${projectSaveState}`}>{saveLabel}</span>
          <button
            type="button"
            className="fl-addr-action-btn"
            onClick={onSaveProject}
            title={`保存项目到 ${activeProject.workspaceFilePath}`}
          >
            <SaveIcon size={12} />
            保存
          </button>
          <button
            type="button"
            className="fl-addr-action-btn"
            onClick={onBrowseProjectRoot}
            title="在浏览工作空间中查看项目主目录"
          >
            <FolderOpenIcon size={12} />
            浏览
          </button>
        </>
      ) : !compact ? (
        <div className="fl-addr-path-display">
          <span className="truncate">尚未打开项目，点击左侧按钮创建或打开</span>
        </div>
      ) : null}
    </div>
  );
});
