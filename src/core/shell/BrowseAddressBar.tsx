import { memo, useEffect, useRef, useState } from 'react';
import ArrowLeftIcon from 'kubai-icons-react/line/icons/arrow-left';
import ArrowRightIcon from 'kubai-icons-react/line/icons/arrow-right';
import ArrowUpIcon from 'kubai-icons-react/line/icons/arrow-up';
import ChevronRightIcon from 'kubai-icons-react/line/icons/chevron-right';
import FolderKanbanIcon from 'kubai-icons-react/line/icons/folder-kanban';
import FolderOpenIcon from 'kubai-icons-react/line/icons/folder-open';
import RotateCwIcon from 'kubai-icons-react/line/icons/rotate-cw';
import SaveIcon from 'kubai-icons-react/line/icons/save';
import {
  getParentPath,
  splitPathBreadcrumbs,
  type AppViewMode,
  type ProjectRecord,
} from './projectStore';

export type ProjectSaveState = 'idle' | 'dirty' | 'saving' | 'saved';

export interface BrowseAddressBarProps {
  mode: AppViewMode;
  currentPath: string | null;
  canGoBack: boolean;
  canGoForward: boolean;
  onGoBack: () => void;
  onGoForward: () => void;
  onGoUp: () => void;
  onRefresh: () => void;
  onNavigatePath: (path: string) => void;
  onPromoteToProject: (path: string) => void;
  activeProject: ProjectRecord | null;
  projectSaveState: ProjectSaveState;
  onOpenProjectManager: () => void;
  onSaveProject: () => void;
  onBrowseProjectRoot: () => void;
}

/**
 * Mode-aware address & project status bar directly above the canvas:
 * - Browse mode: Back / Forward / Up / Refresh, clickable breadcrumbs + editable
 *   path input, ephemeral cache hint, and a "设为项目" promote CTA.
 * - Project mode: Active project switcher, root path, auto-save status, and
 *   quick button to browse the project root folder.
 */
export const BrowseAddressBar = memo(function BrowseAddressBar({
  mode,
  currentPath,
  canGoBack,
  canGoForward,
  onGoBack,
  onGoForward,
  onGoUp,
  onRefresh,
  onNavigatePath,
  onPromoteToProject,
  activeProject,
  projectSaveState,
  onOpenProjectManager,
  onSaveProject,
  onBrowseProjectRoot,
}: BrowseAddressBarProps) {
  const [editing, setEditing] = useState(false);
  const [draftPath, setDraftPath] = useState('');
  const inputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (editing) {
      inputRef.current?.focus();
      inputRef.current?.select();
    }
  }, [editing]);

  const startEditing = () => {
    setDraftPath(currentPath ?? '');
    setEditing(true);
  };

  const commitPath = () => {
    const trimmed = draftPath.trim();
    setEditing(false);
    if (trimmed) {
      onNavigatePath(trimmed);
    }
  };

  const breadcrumbs = currentPath ? splitPathBreadcrumbs(currentPath) : [];
  const canGoUp = currentPath ? getParentPath(currentPath) !== null : false;

  if (mode === 'project') {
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
              title="在浏览模式中查看项目主目录"
            >
              <FolderOpenIcon size={12} />
              浏览
            </button>
          </>
        ) : null}
      </div>
    );
  }

  return (
    <div className="fl-address-bar" data-testid="browse-address-bar">
      <div className="fl-addr-nav-group">
        <button
          type="button"
          className="fl-addr-icon-btn"
          disabled={!canGoBack}
          onClick={onGoBack}
          title="返回上一页"
          aria-label="返回上一页"
        >
          <ArrowLeftIcon size={13} />
        </button>
        <button
          type="button"
          className="fl-addr-icon-btn"
          disabled={!canGoForward}
          onClick={onGoForward}
          title="前进到下一页"
          aria-label="前进"
        >
          <ArrowRightIcon size={13} />
        </button>
        <button
          type="button"
          className="fl-addr-icon-btn"
          disabled={!canGoUp}
          onClick={onGoUp}
          title="返回上级文件夹"
          aria-label="上级文件夹"
        >
          <ArrowUpIcon size={13} />
        </button>
        <button
          type="button"
          className="fl-addr-icon-btn"
          disabled={!currentPath}
          onClick={onRefresh}
          title="刷新当前文件夹"
          aria-label="刷新"
        >
          <RotateCwIcon size={12} />
        </button>
      </div>

      <div
        className="fl-addr-crumb-box"
        onClick={() => {
          if (!editing) {
            startEditing();
          }
        }}
        title={currentPath ?? '点击输入路径'}
      >
        {editing ? (
          <input
            ref={inputRef}
            type="text"
            className="fl-addr-input"
            value={draftPath}
            placeholder="输入文件夹路径后按回车…"
            onChange={(e) => setDraftPath(e.target.value)}
            onBlur={commitPath}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault();
                commitPath();
              } else if (e.key === 'Escape') {
                e.preventDefault();
                setEditing(false);
              }
            }}
          />
        ) : breadcrumbs.length > 0 ? (
          <nav className="fl-addr-crumbs" aria-label="地址面包屑">
            {breadcrumbs.map((seg, index) => (
              <span key={seg.path} className="fl-addr-crumb-item">
                {index > 0 ? <ChevronRightIcon size={11} /> : null}
                <button
                  type="button"
                  className={
                    index === breadcrumbs.length - 1
                      ? 'fl-addr-crumb-btn is-current'
                      : 'fl-addr-crumb-btn'
                  }
                  onClick={(e) => {
                    e.stopPropagation();
                    onNavigatePath(seg.path);
                  }}
                >
                  {seg.label}
                </button>
              </span>
            ))}
          </nav>
        ) : (
          <span className="fl-addr-placeholder">在左侧选择驱动器或文件夹进行浏览…</span>
        )}
      </div>

      <span className="fl-mode-cache-pill" title="浏览模式仅临时缓存，不会写入项目文件">
        仅缓存
      </span>

      <button
        type="button"
        className="fl-addr-promote-btn"
        disabled={!currentPath}
        onClick={() => {
          if (currentPath) {
            onPromoteToProject(currentPath);
          }
        }}
        title="将当前文件夹设为项目并保存布局到 .filelane/project.json"
      >
        <FolderKanbanIcon size={12} />
        设为项目
      </button>
    </div>
  );
});
