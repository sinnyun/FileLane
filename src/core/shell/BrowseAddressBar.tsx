import { memo } from 'react';
import FolderKanbanIcon from 'kubai-icons-react/line/icons/folder-kanban';
import FolderOpenIcon from 'kubai-icons-react/line/icons/folder-open';
import SaveIcon from 'kubai-icons-react/line/icons/save';
import type { ProjectRecord } from './projectStore';

export type ProjectSaveState = 'idle' | 'dirty' | 'saving' | 'saved';

export interface BrowseAddressBarProps {
  activeProject: ProjectRecord | null;
  projectSaveState: ProjectSaveState;
  onOpenProjectManager: () => void;
  onSaveProject: () => void;
  onBrowseProjectRoot: () => void;
}

/**
 * Project status bar directly above the canvas:
 * active project switcher, root path, auto-save status, and quick button
 * to open the project root folder in the Browse workspace.
 */
export const BrowseAddressBar = memo(function BrowseAddressBar({
  activeProject,
  projectSaveState,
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
    <div className="fl-address-bar" data-testid="project-status-bar">
      <button
        type="button"
        className="fl-addr-project-btn"
        onClick={onOpenProjectManager}
        title="打开项目管理面板"
      >
        <FolderKanbanIcon size={13} />
        <span>{activeProject ? activeProject.name : '选择项目…'}</span>
      </button>

      <div className="fl-addr-path-display" title={activeProject?.workspaceFilePath ?? ''}>
        <span className="truncate">
          {activeProject ? activeProject.rootPath : '尚未打开项目，点击左侧按钮创建或打开'}
        </span>
      </div>

      {activeProject ? (
        <>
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
      ) : null}
    </div>
  );
});
