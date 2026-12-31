import { useMemo, useState } from 'react';
import type { TagGroup } from '@shared/domain';
import type { ManageTagGroupsRequest } from '@shared/protocol';
import {
  FilterIcon,
  PencilIcon,
  PlusIcon,
  SearchIcon,
  TagIcon,
  TrashIcon,
  XIcon,
} from '@shared/icons';
import { buildTagColorMap, filterAndSortTags } from '../logic/tagHelpers';

export interface TagManagerModalProps {
  tagGroups: readonly TagGroup[];
  allTags: ReadonlyArray<{ key: string; count: number }>;
  onManage: (req: ManageTagGroupsRequest) => Promise<{ tagGroups: TagGroup[]; affected: number }>;
  onFilterTag?: (tag: string) => void;
  onNotify: (msg: string, level?: 'info' | 'success' | 'warning' | 'error') => void;
  onClose: () => void;
}

const GROUP_COLORS = ['#3b82f6', '#8b5cf6', '#ec4899', '#ef4444', '#f59e0b', '#22c55e', '#06b6d4'];

export function TagManagerModal({
  tagGroups,
  allTags,
  onManage,
  onFilterTag,
  onNotify,
  onClose,
}: TagManagerModalProps) {
  const [view, setView] = useState<string>('__all__');
  const [search, setSearch] = useState('');
  const [sortBy, setSortBy] = useState<'count' | 'name'>('count');
  const [checked, setChecked] = useState<Set<string>>(new Set());
  const [mergeTarget, setMergeTarget] = useState('');
  const [moveTarget, setMoveTarget] = useState('');

  const [newGroupName, setNewGroupName] = useState('');
  const [newGroupColor, setNewGroupColor] = useState(GROUP_COLORS[0]!);
  const [editingGroup, setEditingGroup] = useState<{ id: string; name: string; color: string } | null>(null);
  const [renamingTag, setRenamingTag] = useState<{ oldTag: string; value: string } | null>(null);
  const [busy, setBusy] = useState(false);

  const colorMap = useMemo(() => buildTagColorMap(tagGroups), [tagGroups]);
  const assignedSet = useMemo(() => {
    const s = new Set<string>();
    for (const g of tagGroups) for (const t of g.tags) s.add(t);
    return s;
  }, [tagGroups]);

  const ungroupedCount = useMemo(
    () => allTags.filter((t) => !assignedSet.has(t.key)).length,
    [allTags, assignedSet],
  );

  const visibleTags = useMemo(() => {
    let base = allTags;
    if (view === '__ungrouped__') {
      base = allTags.filter((t) => !assignedSet.has(t.key));
    } else if (view !== '__all__') {
      const grp = tagGroups.find((g) => g.id === view);
      const countMap = new Map(allTags.map((t) => [t.key, t.count]));
      base = (grp?.tags ?? []).map((k) => ({ key: k, count: countMap.get(k) ?? 0 }));
    }
    return filterAndSortTags(base, { search, sortBy });
  }, [allTags, assignedSet, tagGroups, view, search, sortBy]);

  const run = async (fn: () => Promise<void>) => {
    if (busy) return;
    setBusy(true);
    try {
      await fn();
    } catch (e) {
      onNotify(e instanceof Error ? e.message : String(e), 'error');
    } finally {
      setBusy(false);
    }
  };

  const toggleCheck = (tag: string) => {
    setChecked((prev) => {
      const next = new Set(prev);
      if (next.has(tag)) next.delete(tag);
      else next.add(tag);
      return next;
    });
  };

  const checkedList = [...checked];

  return (
    <div
      className="fl-vault-modal-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label="标签群组与维护"
      onClick={onClose}
      onKeyDown={(e) => {
        if (e.key === 'Escape') {
          e.stopPropagation();
          onClose();
        }
      }}
    >
      <div className="fl-vault-modal fl-vault-tm-modal" onClick={(e) => e.stopPropagation()}>
        <div className="fl-vault-modal-header">
          <strong>
            <TagIcon size={15} /> 标签管理（{allTags.length} 个标签 · {tagGroups.length} 个群组）
          </strong>
          <button type="button" className="fl-bw-btn" aria-label="关闭" onClick={onClose}>
            <XIcon size={14} />
          </button>
        </div>

        <div className="fl-vault-tm-body">
          {/* Left Pane: Groups */}
          <aside className="fl-vault-tm-left">
            <button
              type="button"
              className={`fl-vault-quick-item${view === '__all__' ? ' is-active' : ''}`}
              onClick={() => { setView('__all__'); setChecked(new Set()); }}
            >
              <span>全部标签</span>
              <small>{allTags.length}</small>
            </button>
            <button
              type="button"
              className={`fl-vault-quick-item${view === '__ungrouped__' ? ' is-active' : ''}`}
              onClick={() => { setView('__ungrouped__'); setChecked(new Set()); }}
            >
              <span>未分组标签</span>
              <small>{ungroupedCount}</small>
            </button>

            <div className="fl-vault-tm-sep">标签群组</div>
            <div className="fl-vault-tm-groups">
              {tagGroups.map((g) => (
                <div key={g.id}>
                  <div className="fl-vault-sidebar-row">
                    <button
                      type="button"
                      className={`fl-vault-quick-item${view === g.id ? ' is-active' : ''}`}
                      onClick={() => { setView(g.id); setChecked(new Set()); }}
                    >
                      <span className="fl-vault-quick-label">
                        <span className="fl-vault-dot" style={{ backgroundColor: g.color ?? '#3b82f6' }} />
                        {g.name}
                      </span>
                      <small>{g.tags.length}</small>
                    </button>
                    <button
                      type="button"
                      className="fl-vault-mini-btn"
                      aria-label={`编辑群组 ${g.name}`}
                      onClick={() =>
                        setEditingGroup(
                          editingGroup?.id === g.id
                            ? null
                            : { id: g.id, name: g.name, color: g.color ?? '#3b82f6' },
                        )
                      }
                    >
                      <PencilIcon size={11} />
                    </button>
                    <button
                      type="button"
                      className="fl-vault-mini-btn"
                      aria-label={`删除群组 ${g.name}`}
                      disabled={busy}
                      onClick={() =>
                        void run(async () => {
                          await onManage({ action: 'delete', id: g.id });
                          if (view === g.id) setView('__all__');
                          onNotify(`已删除群组「${g.name}」`, 'info');
                        })
                      }
                    >
                      <TrashIcon size={11} />
                    </button>
                  </div>
                  {editingGroup?.id === g.id && (
                    <div className="fl-vault-folder-edit">
                      <div className="fl-archive-row">
                        <input
                          type="color"
                          aria-label="修改群组颜色"
                          value={editingGroup.color}
                          onChange={(e) => setEditingGroup({ ...editingGroup, color: e.target.value })}
                        />
                        <input
                          aria-label="修改群组名称"
                          value={editingGroup.name}
                          onChange={(e) => setEditingGroup({ ...editingGroup, name: e.target.value })}
                        />
                      </div>
                      <div className="fl-archive-row">
                        <button
                          type="button"
                          className="fl-bw-btn fl-bw-btn-accent"
                          disabled={busy || !editingGroup.name.trim()}
                          onClick={() =>
                            void run(async () => {
                              await onManage({
                                action: 'update',
                                id: g.id,
                                name: editingGroup.name.trim(),
                                color: editingGroup.color,
                              });
                              setEditingGroup(null);
                              onNotify('已更新标签群组', 'success');
                            })
                          }
                        >
                          保存
                        </button>
                        <button type="button" className="fl-bw-btn" onClick={() => setEditingGroup(null)}>
                          取消
                        </button>
                      </div>
                    </div>
                  )}
                </div>
              ))}
            </div>

            <div className="fl-vault-tm-create">
              <div className="fl-archive-row">
                <input
                  type="color"
                  aria-label="新群组颜色"
                  value={newGroupColor}
                  onChange={(e) => setNewGroupColor(e.target.value)}
                />
                <input
                  aria-label="新标签群组名称"
                  placeholder="新建群组…"
                  value={newGroupName}
                  onChange={(e) => setNewGroupName(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' && newGroupName.trim()) {
                      void run(async () => {
                        await onManage({ action: 'create', name: newGroupName.trim(), color: newGroupColor });
                        setNewGroupName('');
                        onNotify('已创建标签群组', 'success');
                      });
                    }
                  }}
                />
                <button
                  type="button"
                  className="fl-bw-btn fl-bw-btn-accent"
                  aria-label="创建群组"
                  disabled={busy || !newGroupName.trim()}
                  onClick={() =>
                    void run(async () => {
                      await onManage({ action: 'create', name: newGroupName.trim(), color: newGroupColor });
                      setNewGroupName('');
                      onNotify('已创建标签群组', 'success');
                    })
                  }
                >
                  <PlusIcon size={13} />
                </button>
              </div>
            </div>
          </aside>

          {/* Right Pane: Tag List & Batch Ops */}
          <section className="fl-vault-tm-right">
            <div className="fl-vault-tm-toolbar">
              <div className="fl-vault-search">
                <SearchIcon size={13} />
                <input
                  type="search"
                  aria-label="搜索标签"
                  placeholder="搜索标签…"
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                />
              </div>
              <button
                type="button"
                className="fl-bw-btn"
                onClick={() => setSortBy((s) => (s === 'count' ? 'name' : 'count'))}
              >
                排序：{sortBy === 'count' ? '使用次数' : '名称'}
              </button>
              <button
                type="button"
                className="fl-bw-btn"
                disabled={busy}
                onClick={() =>
                  void run(async () => {
                    const res = await onManage({ action: 'prune_unused' });
                    onNotify(`已清理 ${res.affected} 个未使用标签引用`, 'info');
                  })
                }
              >
                清理未使用
              </button>
            </div>

            {checkedList.length > 0 && (
              <div className="fl-vault-tm-batch">
                <strong>已选 {checkedList.length} 个</strong>
                <select
                  aria-label="移动到群组"
                  value={moveTarget}
                  onChange={(e) => {
                    const val = e.target.value;
                    if (!val) return;
                    setMoveTarget('');
                    void run(async () => {
                      await onManage({
                        action: 'set_group',
                        id: val === '__none__' ? undefined : val,
                        tags: checkedList,
                      });
                      setChecked(new Set());
                      onNotify(`已移动 ${checkedList.length} 个标签`, 'success');
                    });
                  }}
                >
                  <option value="">移动到群组…</option>
                  <option value="__none__">（移出群组 / 未分组）</option>
                  {tagGroups.map((g) => (
                    <option key={g.id} value={g.id}>{g.name}</option>
                  ))}
                </select>
                <div className="fl-archive-row">
                  <input
                    aria-label="合并目标标签"
                    placeholder="合并为目标标签…"
                    value={mergeTarget}
                    onChange={(e) => setMergeTarget(e.target.value)}
                  />
                  <button
                    type="button"
                    className="fl-bw-btn fl-bw-btn-accent"
                    disabled={busy || !mergeTarget.trim()}
                    onClick={() =>
                      void run(async () => {
                        await onManage({
                          action: 'merge_tags',
                          tags: checkedList,
                          targetTag: mergeTarget.trim(),
                        });
                        setChecked(new Set());
                        setMergeTarget('');
                        onNotify(`已合并为「${mergeTarget.trim()}」`, 'success');
                      })
                    }
                  >
                    合并
                  </button>
                </div>
                <button
                  type="button"
                  className="fl-bw-btn is-danger"
                  disabled={busy}
                  onClick={() =>
                    void run(async () => {
                      await onManage({ action: 'delete_tag', tags: checkedList });
                      setChecked(new Set());
                      onNotify(`已删除 ${checkedList.length} 个标签`, 'info');
                    })
                  }
                >
                  <TrashIcon size={12} /> 删除所选
                </button>
              </div>
            )}

            <div className="fl-vault-tm-list">
              {visibleTags.map((t) => {
                const dotColor = colorMap.get(t.key);
                const isRenaming = renamingTag?.oldTag === t.key;
                return (
                  <div key={t.key} className="fl-vault-tm-row">
                    <input
                      type="checkbox"
                      aria-label={`选择标签 ${t.key}`}
                      checked={checked.has(t.key)}
                      onChange={() => toggleCheck(t.key)}
                    />
                    {dotColor && (
                      <span className="fl-vault-dot" style={{ backgroundColor: dotColor }} />
                    )}
                    {isRenaming ? (
                      <form
                        className="fl-vault-tm-rename-form"
                        onSubmit={(e) => {
                          e.preventDefault();
                          const next = renamingTag.value.trim();
                          if (!next || next === t.key) {
                            setRenamingTag(null);
                            return;
                          }
                          void run(async () => {
                            await onManage({
                              action: 'rename_tag',
                              tags: [t.key],
                              targetTag: next,
                            });
                            setRenamingTag(null);
                            onNotify(`已将「${t.key}」重命名为「${next}」`, 'success');
                          });
                        }}
                      >
                        <input
                          autoFocus
                          aria-label="新标签名称"
                          value={renamingTag.value}
                          onChange={(e) => setRenamingTag({ oldTag: t.key, value: e.target.value })}
                        />
                        <button type="submit" className="fl-bw-btn fl-bw-btn-accent" disabled={busy}>
                          确定
                        </button>
                        <button type="button" className="fl-bw-btn" onClick={() => setRenamingTag(null)}>
                          取消
                        </button>
                      </form>
                    ) : (
                      <>
                        <span className="fl-vault-tm-name">{t.key}</span>
                        <small className="fl-vault-tm-count">{t.count}</small>
                        {onFilterTag && (
                          <button
                            type="button"
                            className="fl-vault-mini-btn"
                            title={`按「${t.key}」筛选`}
                            aria-label={`按标签 ${t.key} 筛选`}
                            onClick={() => {
                              onFilterTag(t.key);
                              onClose();
                            }}
                          >
                            <FilterIcon size={12} />
                          </button>
                        )}
                        <button
                          type="button"
                          className="fl-vault-mini-btn"
                          title="重命名标签"
                          aria-label={`重命名标签 ${t.key}`}
                          onClick={() => setRenamingTag({ oldTag: t.key, value: t.key })}
                        >
                          <PencilIcon size={12} />
                        </button>
                        <button
                          type="button"
                          className="fl-vault-mini-btn"
                          title="删除标签"
                          aria-label={`删除标签 ${t.key}`}
                          disabled={busy}
                          onClick={() =>
                            void run(async () => {
                              await onManage({ action: 'delete_tag', tags: [t.key] });
                              onNotify(`已删除标签「${t.key}」`, 'info');
                            })
                          }
                        >
                          <TrashIcon size={12} />
                        </button>
                      </>
                    )}
                  </div>
                );
              })}
              {visibleTags.length === 0 && (
                <p className="fl-vault-muted">当前视图下没有标签。</p>
              )}
            </div>
          </section>
        </div>
      </div>
    </div>
  );
}
