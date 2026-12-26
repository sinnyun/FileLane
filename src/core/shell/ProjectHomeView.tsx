import { memo, useState } from 'react';
import CheckIcon from 'kubai-icons-react/line/icons/check';
import FolderKanbanIcon from 'kubai-icons-react/line/icons/folder-kanban';
import FolderOpenIcon from 'kubai-icons-react/line/icons/folder-open';
import FolderPlusIcon from 'kubai-icons-react/line/icons/folder-plus';
import PencilIcon from 'kubai-icons-react/line/icons/pencil';
import PinIcon from 'kubai-icons-react/line/icons/pin';
import PinOffIcon from 'kubai-icons-react/line/icons/pin-off';
import XIcon from 'kubai-icons-react/line/icons/x';
import type { ProjectRecord } from './projectStore';

export interface ProjectHomeViewProps {
  projects: readonly ProjectRecord[];
  openProjectIds: ReadonlySet<string>;
  currentBrowsePath: string | null;
  onOpenProject: (projectId: string) => void;
  onCreateFromPicker: () => void;
  onPromoteCurrentBrowse: () => void;
  onRenameProject: (projectId: string, nextName: string) => void;
  onTogglePinProject: (projectId: string) => void;
  onRemoveProject: (projectId: string) => void;
}

function formatDateTime(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) {
    return '';
  }
  const yyyy = d.getFullYear();
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  const dd = String(d.getDate()).padStart(2, '0');
  const hh = String(d.getHours()).padStart(2, '0');
  const min = String(d.getMinutes()).padStart(2, '0');
  return `${yyyy}-${mm}-${dd} ${hh}:${min}`;
}

/**
 * Full-area Project Home shown when entering Project Mode without selecting a
 * specific project tab. Supports opening multiple projects as independent
 * tabs, each persisting its layout and mirrored folder thumbnails under
 * `<projectRoot>/.filelane/`.
 */
export const ProjectHomeView = memo(function ProjectHomeView({
  projects,
  openProjectIds,
  currentBrowsePath,
  onOpenProject,
  onCreateFromPicker,
  onPromoteCurrentBrowse,
  onRenameProject,
  onTogglePinProject,
  onRemoveProject,
}: ProjectHomeViewProps) {
  const [editingId, setEditingId] = useState<string | null>(null);
  const [draftName, setDraftName] = useState('');

  const commitRename = (projectId: string) => {
    const trimmed = draftName.trim();
    if (trimmed) {
      onRenameProject(projectId, trimmed);
    }
    setEditingId(null);
  };

  return (
    <div className="fl-project-home" data-testid="project-home-view">
      <div className="fl-project-home-inner">
        <header className="fl-project-home-header">
          <div>
            <h1 className="fl-project-home-title">
              <FolderKanbanIcon size={20} />
              <span>项目主页</span>
            </h1>
            <p className="fl-project-home-subtitle">
              选择一个项目进入独立画布。每个项目的布局数据与缩略图均按实际文件夹结构持久化在项目内的{' '}
              <code>.filelane/</code> 目录中，切换项目无需重新生成缩略图。
            </p>
          </div>
          <div className="fl-project-home-cta">
            {currentBrowsePath ? (
              <button
                type="button"
                className="fl-btn"
                onClick={onPromoteCurrentBrowse}
                title={`将 ${currentBrowsePath} 设为项目`}
              >
                <FolderOpenIcon size={14} />
                将当前浏览目录设为项目
              </button>
            ) : null}
            <button type="button" className="fl-btn fl-btn-primary" onClick={onCreateFromPicker}>
              <FolderPlusIcon size={14} />
              新建 / 打开项目
            </button>
          </div>
        </header>

        {projects.length === 0 ? (
          <div className="fl-project-home-empty">
            <FolderKanbanIcon size={32} />
            <div className="fl-project-home-empty-title">还没有已创建的项目</div>
            <div className="fl-project-home-empty-desc">
              点击右上角「新建 / 打开项目」选择任意文件夹，或在「浏览模式」中点击「设为项目」。
            </div>
          </div>
        ) : (
          <div className="fl-project-home-grid">
            {projects.map((proj) => {
              const isOpen = openProjectIds.has(proj.id);
              const isEditing = editingId === proj.id;
              return (
                <article
                  key={proj.id}
                  className={isOpen ? 'fl-project-card is-open' : 'fl-project-card'}
                  onClick={() => {
                    if (!isEditing) {
                      onOpenProject(proj.id);
                    }
                  }}
                >
                  <div className="fl-project-card-top">
                    <div className="fl-project-card-icon">
                      <FolderKanbanIcon size={18} />
                    </div>
                    <div
                      className="fl-project-card-actions"
                      onClick={(e) => e.stopPropagation()}
                    >
                      <button
                        type="button"
                        className="fl-addr-icon-btn"
                        title={proj.pinned ? '取消置顶' : '置顶项目'}
                        aria-label={proj.pinned ? `取消置顶 ${proj.name}` : `置顶 ${proj.name}`}
                        onClick={() => onTogglePinProject(proj.id)}
                      >
                        {proj.pinned ? <PinOffIcon size={12} /> : <PinIcon size={12} />}
                      </button>
                      <button
                        type="button"
                        className="fl-addr-icon-btn"
                        title="重命名项目"
                        aria-label={`重命名 ${proj.name}`}
                        onClick={() => {
                          setEditingId(proj.id);
                          setDraftName(proj.name);
                        }}
                      >
                        <PencilIcon size={12} />
                      </button>
                      <button
                        type="button"
                        className="fl-addr-icon-btn"
                        title="从列表移除（不删除磁盘文件）"
                        aria-label={`移除 ${proj.name}`}
                        onClick={() => onRemoveProject(proj.id)}
                      >
                        <XIcon size={12} />
                      </button>
                    </div>
                  </div>

                  {isEditing ? (
                    <div
                      className="fl-project-rename-row"
                      onClick={(e) => e.stopPropagation()}
                    >
                      <input
                        type="text"
                        autoFocus
                        className="fl-addr-input"
                        value={draftName}
                        onChange={(e) => setDraftName(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter') {
                            e.preventDefault();
                            commitRename(proj.id);
                          } else if (e.key === 'Escape') {
                            e.preventDefault();
                            setEditingId(null);
                          }
                        }}
                      />
                      <button
                        type="button"
                        className="fl-addr-icon-btn"
                        aria-label="确认重命名"
                        onClick={() => commitRename(proj.id)}
                      >
                        <CheckIcon size={12} />
                      </button>
                    </div>
                  ) : (
                    <div className="fl-project-card-title-row">
                      <h2 className="fl-project-card-title truncate">{proj.name}</h2>
                      {proj.pinned ? <span className="fl-tree-badge">置顶</span> : null}
                      {isOpen ? <span className="fl-tree-badge">已打开</span> : null}
                    </div>
                  )}

                  <div className="fl-project-card-path truncate" title={proj.rootPath}>
                    {proj.rootPath}
                  </div>
                  <div className="fl-project-card-meta">
                    <span className="truncate" title={proj.workspaceFilePath}>
                      数据与缩略图: .filelane/
                    </span>
                    <span>{formatDateTime(proj.lastOpenedAt)}</span>
                  </div>
                </article>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
});
