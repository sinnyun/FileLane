import { useMemo, useState } from 'react';
import ChevronDownIcon from 'kubai-icons-react/line/icons/chevron-down';
import ChevronUpIcon from 'kubai-icons-react/line/icons/chevron-up';
import PencilIcon from 'kubai-icons-react/line/icons/pencil';
import PlusIcon from 'kubai-icons-react/line/icons/plus';
import TrashIcon from 'kubai-icons-react/line/icons/trash';
import XIcon from 'kubai-icons-react/line/icons/x';
import { defaultNormalizePath, getPathLeaf } from '../../file-browser';
import type { FavoriteFolder, FavoriteGroup } from '../types';

export interface FavoriteManagerModalProps {
  favorites: readonly FavoriteFolder[];
  favoriteGroups: readonly FavoriteGroup[];
  activePath: string;
  onClose: () => void;
  onAddFavorite: (path: string, label?: string, groupId?: string | null) => void;
  onRemoveFavorite: (path: string) => void;
  onRenameFavorite: (path: string, label: string) => void;
  onMoveFavoriteToGroup: (path: string, groupId: string | null) => void;
  onMoveFavorite: (path: string, direction: 'up' | 'down') => void;
  onCreateGroup: (name: string) => void;
  onRenameGroup: (groupId: string, name: string) => void;
  onDeleteGroup: (groupId: string) => void;
  onMoveGroup: (groupId: string, direction: 'up' | 'down') => void;
}

export function FavoriteManagerModal({
  favorites,
  favoriteGroups,
  activePath,
  onClose,
  onAddFavorite,
  onRemoveFavorite,
  onRenameFavorite,
  onMoveFavoriteToGroup,
  onMoveFavorite,
  onCreateGroup,
  onRenameGroup,
  onDeleteGroup,
  onMoveGroup,
}: FavoriteManagerModalProps) {
  const [newGroupName, setNewGroupName] = useState('');
  const [addTargetGroupId, setAddTargetGroupId] = useState<string>('');
  const [editingGroupId, setEditingGroupId] = useState<string | null>(null);
  const [editingGroupDraft, setEditingGroupDraft] = useState('');
  const [editingFavPath, setEditingFavPath] = useState<string | null>(null);
  const [editingFavDraft, setEditingFavDraft] = useState('');

  const groupCounts = useMemo(() => {
    const counts = new Map<string, number>();
    for (const fav of favorites) {
      const gid = fav.groupId ?? null;
      if (gid) {
        counts.set(gid, (counts.get(gid) ?? 0) + 1);
      }
    }
    return counts;
  }, [favorites]);

  const orderedByGroup = useMemo(() => {
    const map = new Map<string, FavoriteFolder[]>();
    for (const fav of favorites) {
      const key = fav.groupId ?? '__ungrouped__';
      const list = map.get(key) ?? [];
      list.push(fav);
      map.set(key, list);
    }
    return map;
  }, [favorites]);

  const activePathFavorited = useMemo(() => {
    if (!activePath) return true;
    const key = defaultNormalizePath(activePath);
    return favorites.some((f) => defaultNormalizePath(f.path) === key);
  }, [activePath, favorites]);

  const handleCreateGroupSubmit = () => {
    const trimmed = newGroupName.trim();
    if (!trimmed) return;
    onCreateGroup(trimmed);
    setNewGroupName('');
  };

  const commitGroupRename = () => {
    if (!editingGroupId) return;
    const trimmed = editingGroupDraft.trim();
    if (trimmed) {
      onRenameGroup(editingGroupId, trimmed);
    }
    setEditingGroupId(null);
    setEditingGroupDraft('');
  };

  const commitFavRename = () => {
    if (!editingFavPath) return;
    const trimmed = editingFavDraft.trim();
    if (trimmed) {
      onRenameFavorite(editingFavPath, trimmed);
    }
    setEditingFavPath(null);
    setEditingFavDraft('');
  };

  const effectiveAddGroupId =
    addTargetGroupId && favoriteGroups.some((g) => g.id === addTargetGroupId)
      ? addTargetGroupId
      : '';

  return (
    <div
      className="fl-bw-modal-backdrop"
      onClick={onClose}
      onKeyDown={(e) => {
        if (e.key === 'Escape' && !editingGroupId && !editingFavPath) {
          onClose();
        }
      }}
    >
      <div
        className="fl-bw-modal fl-bw-fav-modal"
        role="dialog"
        aria-modal="true"
        aria-label="管理收藏夹"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="fl-bw-fav-modal-header">
          <h3>管理收藏夹与分组</h3>
          <button
            type="button"
            className="fl-bw-icon-btn"
            aria-label="关闭"
            onClick={onClose}
          >
            <XIcon size={14} />
          </button>
        </div>

        <section className="fl-bw-fav-modal-section" aria-label="分组管理">
          <div className="fl-bw-fav-modal-subtitle">分组</div>
          <form
            className="fl-bw-fav-create-row"
            onSubmit={(e) => {
              e.preventDefault();
              handleCreateGroupSubmit();
            }}
          >
            <input
              type="text"
              placeholder="输入新分组名称…"
              value={newGroupName}
              onChange={(e) => setNewGroupName(e.target.value)}
            />
            <button
              type="submit"
              className="fl-bw-btn"
              disabled={!newGroupName.trim()}
            >
              <PlusIcon size={12} />
              新建分组
            </button>
          </form>

          {favoriteGroups.length === 0 ? (
            <div className="fl-bw-tree-hint">暂无分组，新建后可将收藏夹归类整理。</div>
          ) : (
            <div className="fl-bw-fav-list">
              {favoriteGroups.map((group, idx) => {
                const isEditing = editingGroupId === group.id;
                const count = groupCounts.get(group.id) ?? 0;
                return (
                  <div key={group.id} className="fl-bw-fav-manage-row">
                    {isEditing ? (
                      <input
                        autoFocus
                        type="text"
                        className="fl-bw-fav-inline-input"
                        value={editingGroupDraft}
                        aria-label={`编辑分组 ${group.name}`}
                        onChange={(e) => setEditingGroupDraft(e.target.value)}
                        onBlur={commitGroupRename}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter') {
                            e.preventDefault();
                            commitGroupRename();
                          } else if (e.key === 'Escape') {
                            e.stopPropagation();
                            setEditingGroupId(null);
                            setEditingGroupDraft('');
                          }
                        }}
                      />
                    ) : (
                      <span className="fl-bw-fav-manage-name truncate">
                        {group.name}
                        <small className="fl-bw-fav-count">{count}</small>
                      </span>
                    )}
                    <div className="fl-bw-fav-manage-actions">
                      <button
                        type="button"
                        className="fl-bw-icon-btn"
                        title="上移分组"
                        aria-label={`上移分组 ${group.name}`}
                        disabled={idx === 0}
                        onClick={() => onMoveGroup(group.id, 'up')}
                      >
                        <ChevronUpIcon size={12} />
                      </button>
                      <button
                        type="button"
                        className="fl-bw-icon-btn"
                        title="下移分组"
                        aria-label={`下移分组 ${group.name}`}
                        disabled={idx === favoriteGroups.length - 1}
                        onClick={() => onMoveGroup(group.id, 'down')}
                      >
                        <ChevronDownIcon size={12} />
                      </button>
                      <button
                        type="button"
                        className="fl-bw-icon-btn"
                        title="重命名分组"
                        aria-label={`重命名分组 ${group.name}`}
                        onClick={() => {
                          setEditingGroupId(group.id);
                          setEditingGroupDraft(group.name);
                        }}
                      >
                        <PencilIcon size={12} />
                      </button>
                      <button
                        type="button"
                        className="fl-bw-icon-btn is-danger"
                        title="删除分组（组内收藏会移至未分组）"
                        aria-label={`删除分组 ${group.name}`}
                        onClick={() => onDeleteGroup(group.id)}
                      >
                        <TrashIcon size={12} />
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </section>

        <section className="fl-bw-fav-modal-section" aria-label="收藏项目管理">
          <div className="fl-bw-fav-modal-subtitle">
            <span>收藏项 ({favorites.length})</span>
            {activePath && !activePathFavorited ? (
              <div className="fl-bw-fav-quick-add">
                {favoriteGroups.length > 0 ? (
                  <select
                    aria-label="收藏目标分组"
                    value={effectiveAddGroupId}
                    onChange={(e) => setAddTargetGroupId(e.target.value)}
                  >
                    <option value="">未分组</option>
                    {favoriteGroups.map((g) => (
                      <option key={g.id} value={g.id}>
                        {g.name}
                      </option>
                    ))}
                  </select>
                ) : null}
                <button
                  type="button"
                  className="fl-bw-btn"
                  onClick={() =>
                    onAddFavorite(
                      activePath,
                      getPathLeaf(activePath),
                      effectiveAddGroupId || null,
                    )
                  }
                >
                  <PlusIcon size={12} />
                  收藏当前目录
                </button>
              </div>
            ) : null}
          </div>

          {favorites.length === 0 ? (
            <div className="fl-bw-tree-hint">暂无收藏目录，可点击上方「收藏当前目录」或从左侧分组的 + 添加。</div>
          ) : (
            <div className="fl-bw-fav-list fl-bw-fav-list-tall">
              {favorites.map((fav) => {
                const isEditing = editingFavPath === fav.path;
                const groupKey = fav.groupId ?? '__ungrouped__';
                const siblings = orderedByGroup.get(groupKey) ?? [];
                const sibIdx = siblings.findIndex(
                  (item) => defaultNormalizePath(item.path) === defaultNormalizePath(fav.path),
                );
                return (
                  <div key={fav.path} className="fl-bw-fav-item-row">
                    <div className="fl-bw-fav-item-main">
                      {isEditing ? (
                        <input
                          autoFocus
                          type="text"
                          className="fl-bw-fav-inline-input"
                          value={editingFavDraft}
                          aria-label={`编辑收藏名称 ${fav.label}`}
                          onChange={(e) => setEditingFavDraft(e.target.value)}
                          onBlur={commitFavRename}
                          onKeyDown={(e) => {
                            if (e.key === 'Enter') {
                              e.preventDefault();
                              commitFavRename();
                            } else if (e.key === 'Escape') {
                              e.stopPropagation();
                              setEditingFavPath(null);
                              setEditingFavDraft('');
                            }
                          }}
                        />
                      ) : (
                        <span className="fl-bw-fav-item-label truncate">{fav.label}</span>
                      )}
                      <small className="fl-bw-fav-item-path truncate" title={fav.path}>
                        {fav.path}
                      </small>
                    </div>
                    <div className="fl-bw-fav-manage-actions">
                      <select
                        className="fl-bw-fav-group-select"
                        aria-label={`${fav.label} 所属分组`}
                        value={fav.groupId ?? ''}
                        onChange={(e) =>
                          onMoveFavoriteToGroup(fav.path, e.target.value || null)
                        }
                      >
                        <option value="">未分组</option>
                        {favoriteGroups.map((g) => (
                          <option key={g.id} value={g.id}>
                            {g.name}
                          </option>
                        ))}
                      </select>
                      <button
                        type="button"
                        className="fl-bw-icon-btn"
                        title="上移"
                        aria-label={`上移收藏 ${fav.label}`}
                        disabled={sibIdx <= 0}
                        onClick={() => onMoveFavorite(fav.path, 'up')}
                      >
                        <ChevronUpIcon size={12} />
                      </button>
                      <button
                        type="button"
                        className="fl-bw-icon-btn"
                        title="下移"
                        aria-label={`下移收藏 ${fav.label}`}
                        disabled={sibIdx < 0 || sibIdx >= siblings.length - 1}
                        onClick={() => onMoveFavorite(fav.path, 'down')}
                      >
                        <ChevronDownIcon size={12} />
                      </button>
                      <button
                        type="button"
                        className="fl-bw-icon-btn"
                        title="重命名收藏"
                        aria-label={`重命名收藏 ${fav.label}`}
                        onClick={() => {
                          setEditingFavPath(fav.path);
                          setEditingFavDraft(fav.label);
                        }}
                      >
                        <PencilIcon size={12} />
                      </button>
                      <button
                        type="button"
                        className="fl-bw-icon-btn is-danger"
                        title="取消收藏"
                        aria-label={`移除收藏 ${fav.label}`}
                        onClick={() => onRemoveFavorite(fav.path)}
                      >
                        <TrashIcon size={12} />
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </section>

        <div className="fl-bw-modal-actions">
          <button type="button" className="is-primary" onClick={onClose}>
            完成
          </button>
        </div>
      </div>
    </div>
  );
}
