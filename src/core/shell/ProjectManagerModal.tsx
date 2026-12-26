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

export interface ProjectManagerModalProps {
  open: boolean;
  projects: readonly ProjectRecord[];
  activeProjectId: string | null;
  currentBrowsePath: string | null;
  onClose: () => void;
  onOpenProject: (projectId: string) => void;
  onCreateFromPicker: () => void;
  onPromoteCurrentBrowse: () => void;
  onRenameProject: (projectId: string, nextName: string) => void;
  onTogglePinProject: (projectId: string) => void;
  onRemoveProject: (projectId: string) => void;
}

function formatLastOpened(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) {
    return '';
  }
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  const dd = String(d.getDate()).padStart(2, '0');
  const hh = String(d.getHours()).padStart(2, '0');
  const min = String(d.getMinutes()).padStart(2, '0');
  return `${mm}-${dd} ${hh}:${min}`;
}

export const ProjectManagerModal = memo(function ProjectManagerModal({
  open,
  projects,
  activeProjectId,
  currentBrowsePath,
  onClose,
  onOpenProject,
  onCreateFromPicker,
  onPromoteCurrentBrowse,
  onRenameProject,
  onTogglePinProject,
  onRemoveProject,
}: ProjectManagerModalProps) {
  const [editingId, setEditingId] = useState<string | null>(null);
  const [draftName, setDraftName] = useState('');

  if (!open) {
    return null;
  }

  const commitRename = (projectId: string) => {
    const trimmed = draftName.trim();
    if (trimmed) {
      onRenameProject(projectId, trimmed);
    }
    setEditingId(null);
  };

  return (
    <div
      className="fl-modal-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label="项目管理"
      onClick={onClose}
    >
      <div
        className="fl-modal fl-project-modal"
        onClick={(e) => {
          e.stopPropagation();
        }}
      >
        <div className="fl-modal-header">
          <div style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}>
            <FolderKanbanIcon size={15} />
            <span>项目管理</span>
          </div>
          <button type="button" className="fl-btn" onClick={onClose} aria-label="关闭项目管理">
            <XIcon size={13} />
          </button>
        </div>

        <div className="fl-project-modal-actions">
          <button type="button" className="fl-btn fl-btn-primary" onClick={onCreateFromPicker}>
            <FolderPlusIcon size={13} />
            选择文件夹创建 / 打开项目
          </button>
          {currentBrowsePath ? (
            <button type="button" className="fl-btn" onClick={onPromoteCurrentBrowse}>
              <FolderOpenIcon size={13} />
              将当前浏览目录设为项目
            </button>
          ) : null}
        </div>

        <div className="fl-project-modal-hint">
          项目模式下，所有文件夹排布、子文件夹展开与连线关系会自动保存在项目目录内的{' '}
          <code>.filelane/project.json</code>。
        </div>

        <div className="fl-project-list">
          {projects.length === 0 ? (
            <div className="fl-left-sidebar-empty">
              暂无已保存的项目。点击上方按钮选择文件夹，或在「浏览模式」中点击「设为项目」。
            </div>
          ) : (
            projects.map((proj) => {
              const isActive = proj.id === activeProjectId;
              const isEditing = editingId === proj.id;
              return (
                <div
                  key={proj.id}
                  className={isActive ? 'fl-project-row is-active' : 'fl-project-row'}
                >
                  <div className="fl-project-row-main">
                    {isEditing ? (
                      <div className="fl-project-rename-row">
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
                      <div className="fl-project-title-line">
                        <span className="fl-project-name truncate">{proj.name}</span>
                        {proj.pinned ? <span className="fl-tree-badge">置顶</span> : null}
                        {isActive ? <span className="fl-tree-badge">当前</span> : null}
                        <span className="fl-project-time">
                          {formatLastOpened(proj.lastOpenedAt)}
                        </span>
                      </div>
                    )}
                    <div className="fl-project-path truncate" title={proj.workspaceFilePath}>
                      {proj.rootPath}
                    </div>
                  </div>

                  <div className="fl-project-row-actions">
                    <button
                      type="button"
                      className="fl-btn"
                      onClick={() => {
                        onOpenProject(proj.id);
                        onClose();
                      }}
                    >
                      {isActive ? '进入' : '打开'}
                    </button>
                    <button
                      type="button"
                      className="fl-addr-icon-btn"
                      title={proj.pinned ? '取消置顶' : '置顶项目'}
                      aria-label={proj.pinned ? '取消置顶' : '置顶项目'}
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
              );
            })
          )}
        </div>
      </div>
    </div>
  );
});
