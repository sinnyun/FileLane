import { useEffect, useRef, useState } from 'react';
import { buildAssetThumbUrl } from '@shared/assetThumbUrl';
import {
  CheckIcon,
  ChevronRightIcon,
  FileIcon,
  FolderIcon,
  ListChecksIcon,
  PencilIcon,
  RotateCwIcon,
  TagIcon,
  XIcon,
} from '@shared/icons';
import type { AssetAiConfig, AssetAiReviewResponse, AssetAiSuggestion } from '@shared/protocol';
import type { AssetAiController } from '../logic/aiClient';
import { AssetThumbImage } from './AssetThumbImage';
import './AssetAiDetailReview.css';

const PAGE = 12;
const kinds = { tag: '标签', category: '分类', folder: '资料夹' } as const;
type Kind = keyof typeof kinds;
type Props = {
  ai: AssetAiController;
  entryId?: string;
  entryTitle?: string;
  organizeMode?: AssetAiConfig['organizeMode'];
  hasModel?: boolean;
  onEnableReview?: () => void;
  onGoOverview?: () => void;
  onGoConfig?: () => void;
};

export function AssetAiReviewPanel(props: Props) {
  return <ReviewList key={JSON.stringify([props.ai.vaultId, props.entryId])} {...props} />;
}

function ReviewList({
  ai,
  entryId,
  entryTitle,
  organizeMode,
  hasModel,
  onEnableReview,
  onGoOverview,
  onGoConfig,
}: Props) {
  const { review, vaultId } = ai;
  const [kind, setKind] = useState<Kind | ''>('');
  const [minimum, setMinimum] = useState(0);
  const [offset, setOffset] = useState(0);
  const [result, setResult] = useState<AssetAiReviewResponse>({ items: [], total: 0 });
  const [selected, setSelected] = useState<Set<number>>(new Set());
  const [editing, setEditing] = useState<number | null>(null);
  const [draft, setDraft] = useState('');
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [editedAtThreshold, setEditedAtThreshold] = useState(false);
  const [loading, setLoading] = useState(true);
  const [mutating, setMutating] = useState(false);
  const [reload, setReload] = useState(0);
  const alive = useRef(false);
  const mutation = useRef(false);

  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);
  useEffect(() => {
    let active = true;
    setSelected(new Set());
    setEditing(null);
    setError('');
    setResult({ items: [], total: 0 });
    setLoading(true);
    if (!vaultId) {
      setLoading(false);
      return;
    }
    void review('list', undefined, entryId, {
      kind: kind || undefined,
      minConfidence: minimum || undefined,
      offset,
      limit: PAGE,
    })
      .then((data) => {
        if (!active) return;
        // When the last row on a page disappears, return to the new last page.
        if (offset && offset >= data.total) {
          setOffset(Math.max(0, Math.floor((data.total - 1) / PAGE) * PAGE));
          return;
        }
        setResult(data);
        setLoading(false);
      })
      .catch((err: unknown) => {
        if (active) {
          setError(String(err));
          setLoading(false);
        }
      });
    return () => {
      active = false;
    };
  }, [review, vaultId, entryId, kind, minimum, offset, reload]);
  const { items, total, folderChoices = [] } = result;
  const chosen = items.filter((i) => selected.has(i.id));
  const known = new Set(result.tagChoices);
  const newTags = new Set(
    chosen.filter((i) => i.kind === 'tag' && !known.has(i.value)).map((i) => i.value),
  );
  const conflicts = chosen.filter(
    (i) => i.kind === 'category' && i.currentCategory && i.currentCategory !== i.value,
  );
  const apply = async (
    action: 'accept' | 'reject' | 'edit',
    ids: number[],
    editedValue?: string,
  ) => {
    if (loading || mutation.current || !ids.length || !vaultId) return;
    mutation.current = true;
    setEditedAtThreshold(false);
    setMutating(true);
    setError('');
    setNotice('');
    try {
      await review(action, ids, entryId, action === 'edit' ? { editedValue } : undefined);
      if (!alive.current) return;
      setEditedAtThreshold(action === 'edit' && minimum > 0);
      setNotice(
        action === 'edit'
          ? '已保存建议，尚未应用到素材。'
          : (action === 'accept' ? '已接受 ' : '已拒绝 ') + ids.length + ' 条建议。',
      );
      setLoading(true);
      setReload((n) => n + 1);
    } catch (err) {
      if (alive.current) setError(String(err));
    } finally {
      mutation.current = false;
      if (alive.current) setMutating(false);
    }
  };
  const busy = loading || mutating;
  const select = (id: number) =>
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  const changeFilter = (fn: () => void) => {
    setOffset(0);
    setSelected(new Set());
    setNotice('');
    fn();
  };
  const disabledEdit = (item: AssetAiSuggestion) => item.kind === 'folder' && !folderChoices.length;

  return (
    <section className="ai-review" aria-label="整理建议审核">
      <header className="ai-review-header">
        <strong>{entryId ? (entryTitle || '当前素材') + ' · 整理建议' : '待审核建议'}</strong>
        <span>接受后才会更新素材</span>
      </header>
      <div className="ai-review-filters">
        <label>
          建议类型{' '}
          <select
            value={kind}
            disabled={mutating}
            onChange={(e) => changeFilter(() => setKind(e.target.value as Kind | ''))}
          >
            <option value="">全部类型</option>
            {Object.entries(kinds).map(([k, name]) => (
              <option key={k} value={k}>
                {name}
              </option>
            ))}
          </select>
        </label>
        <label>
          置信度{' '}
          <select
            value={minimum}
            disabled={mutating}
            onChange={(e) => changeFilter(() => setMinimum(Number(e.target.value)))}
          >
            <option value={0}>不限</option>
            <option value={0.7}>70% 及以上</option>
            <option value={0.9}>90% 及以上</option>
          </select>
        </label>
      </div>
      {error && (
        <div className="ai-review-feedback" role="alert">
          {error}
          <button
            className="archive-ai-mini-btn"
            type="button"
            disabled={busy}
            onClick={() => setReload((n) => n + 1)}
          >
            <RotateCwIcon size={13} /> 刷新列表
          </button>
        </div>
      )}
      {notice && (
        <p className="ai-review-feedback" role="status">
          {notice}
          {editedAtThreshold && minimum > 0 && (
            <>
              <span>改写后的建议不沿用原评分。</span>
              <button
                type="button"
                className="archive-ai-mini-btn"
                disabled={busy}
                onClick={() => changeFilter(() => setMinimum(0))}
              >
                <ListChecksIcon size={13} />
                查看不限置信度的建议
              </button>
            </>
          )}
        </p>
      )}
      {loading && (
        <p className="archive-ai-muted" role="status">
          正在读取建议…
        </p>
      )}
      {!loading && !error && !items.length && (
        <div className="ai-review-empty-box">
          <p className="ai-review-empty">
            <ListChecksIcon size={20} />
            {kind || minimum ? '当前筛选下没有待审核建议' : '暂无待审核建议'}
          </p>
          {!kind && !minimum && !entryId && (
            <>
              {hasModel === false ? (
                <>
                  <p className="ai-assist-footnote">
                    尚未配置 AI 模型，连接本地模型并开启「人工审核后整理」后，AI 会在这里推荐标签和分组。
                  </p>
                  {onGoConfig && (
                    <button type="button" className="archive-ai-mini-btn" onClick={onGoConfig}>
                      前往模型设置
                    </button>
                  )}
                </>
              ) : organizeMode === 'search' ? (
                <>
                  <p className="ai-assist-footnote">
                    当前整理方式为「仅用于搜索」，AI 只会建立搜索索引，不会生成标签或分组建议。开启审核模式后，后续识别素材时将在这里列出建议供你逐条确认。
                  </p>
                  {onEnableReview && (
                    <button type="button" className="ai-assist-cta" onClick={onEnableReview}>
                      开启「人工审核后整理」
                    </button>
                  )}
                </>
              ) : organizeMode === 'auto' ? (
                <>
                  <p className="ai-assist-footnote">
                    当前整理方式为「自动整理」，符合条件的标签和分类会直接写入素材（可在概览的维护记录中撤销）。如果想先审核再写入，可切换为审核模式。
                  </p>
                  {onEnableReview && (
                    <button type="button" className="archive-ai-mini-btn" onClick={onEnableReview}>
                      切换为「人工审核后整理」
                    </button>
                  )}
                </>
              ) : organizeMode === 'review' ? (
                <>
                  <p className="ai-assist-footnote">
                    当 AI 为未处理素材建立内容识别索引后，推荐的标签、分组或资料夹会出现在这里等待你的确认。
                  </p>
                  {onGoOverview && (
                    <button type="button" className="archive-ai-mini-btn" onClick={onGoOverview}>
                      前往概览建立索引
                    </button>
                  )}
                </>
              ) : null}
            </>
          )}
        </div>
      )}
      {items.length > 0 && (
        <>
          {chosen.length > 0 && (
            <p className="archive-ai-muted">
              涉及 {new Set(chosen.map((i) => i.entryId)).size} 项素材 · 新标签 {newTags.size} 个 ·
              已有其他分组 {conflicts.length} 项{!!newTags.size && ' · ' + [...newTags].join('、')}
            </p>
          )}
          {editing !== null && (
            <datalist id="ai-existing-tags">
              {result.tagChoices?.map((t) => (
                <option key={t} value={t} />
              ))}
            </datalist>
          )}
          <div className="ai-review-bulk">
            <label>
              <input
                type="checkbox"
                aria-label="全选当前页"
                checked={selected.size === items.length}
                ref={(el) => {
                  if (el) el.indeterminate = selected.size > 0 && selected.size < items.length;
                }}
                disabled={busy}
                onChange={(e) =>
                  setSelected(e.target.checked ? new Set(items.map((i) => i.id)) : new Set())
                }
              />{' '}
              全选当前页
            </label>
            <span>{selected.size ? '已选 ' + selected.size + ' 条' : '共 ' + total + ' 条'}</span>
            <button
              type="button"
              className="archive-ai-mini-btn"
              disabled={busy || !selected.size}
              onClick={() => void apply('accept', [...selected])}
            >
              <CheckIcon size={13} />
              确认所选
            </button>
            <button
              type="button"
              className="archive-ai-mini-btn"
              disabled={busy || !selected.size}
              onClick={() => void apply('reject', [...selected])}
            >
              <XIcon size={13} />
              拒绝所选
            </button>
          </div>
          <ul className="ai-review-cards" aria-busy={mutating}>
            {items.map((item) => {
              const isEditing = editing === item.id;
              const label = kinds[item.kind as Kind] || item.kind;
              const value = item.kind === 'folder' ? item.label || item.value : item.value;
              const oldTags = item.currentTags;
              const oldSpecific =
                item.kind === 'category'
                  ? item.currentCategory
                  : item.kind === 'folder'
                    ? item.currentFolderLabels?.join('、')
                    : null;
              return (
                <li
                  key={item.id}
                  className="ai-review-card"
                  aria-label={item.title + ' · ' + label}
                >
                  <div className="ai-review-card-top">
                    <input
                      type="checkbox"
                      aria-label={'选择建议：' + item.title + ' · ' + value}
                      checked={selected.has(item.id)}
                      disabled={busy}
                      onChange={() => select(item.id)}
                    />
                    <strong title={item.title}>{item.title}</strong>
                    <span className="ai-review-score" title="模型建议的置信度">
                      {item.modelConfidence != null && Number.isFinite(item.modelConfidence)
                        ? Math.round(item.modelConfidence * 100) + '%'
                        : '未提供置信度'}
                    </span>
                  </div>
                  <div className="ai-review-card-body">
                    <div className="ai-review-thumbnail">
                      {vaultId && (item.thumbState === 'ready' || item.thumbState === 'pending') ? (
                        <AssetThumbImage
                          src={buildAssetThumbUrl(
                            vaultId,
                            item.entryId,
                            160,
                            item.thumbRevision ?? '',
                          )}
                          alt={item.title + ' 缩略图'}
                          fallback={<FileIcon size={24} />}
                        />
                      ) : (
                        <FileIcon size={24} />
                      )}
                    </div>
                    <div className="ai-review-compare">
                      <div>
                        <span>已有标签</span>
                        <p>{oldTags ? oldTags.join('、') || '无' : '未提供'}</p>
                      </div>
                      {oldSpecific != null && (
                        <div>
                          <span>已有{label}</span>
                          <p>{oldSpecific || '无'}</p>
                        </div>
                      )}
                      <div>
                        <span>建议{label}</span>
                        <p className="ai-review-proposed">
                          {item.kind === 'folder' ? (
                            <FolderIcon size={13} />
                          ) : (
                            <TagIcon size={13} />
                          )}{' '}
                          {value}
                        </p>
                      </div>
                    </div>
                  </div>
                  {isEditing ? (
                    <form
                      className="ai-review-editor"
                      onSubmit={(e) => {
                        e.preventDefault();
                        if (draft.trim() && draft.trim() !== item.value)
                          void apply('edit', [item.id], draft.trim());
                      }}
                    >
                      <label>
                        修改建议{label}
                        {item.kind === 'folder' ? (
                          <select
                            autoFocus
                            value={draft}
                            disabled={busy}
                            onChange={(e) => setDraft(e.target.value)}
                          >
                            {folderChoices.map((f) => (
                              <option key={f.id} value={f.id}>
                                {f.label}
                              </option>
                            ))}
                          </select>
                        ) : (
                          <input
                            autoFocus
                            type="text"
                            list={item.kind === 'tag' ? 'ai-existing-tags' : undefined}
                            placeholder={
                              item.kind === 'tag' ? '选择已有标签合并或输入名称' : undefined
                            }
                            maxLength={160}
                            value={draft}
                            disabled={busy}
                            onChange={(e) => setDraft(e.target.value)}
                          />
                        )}
                      </label>
                      <div className="ai-review-card-actions">
                        <button
                          type="submit"
                          className="archive-ai-mini-btn"
                          disabled={busy || !draft.trim() || draft.trim() === item.value}
                        >
                          <CheckIcon size={13} />
                          保存建议
                        </button>
                        <button
                          type="button"
                          className="archive-ai-mini-btn"
                          disabled={busy}
                          onClick={() => setEditing(null)}
                        >
                          <XIcon size={13} />
                          取消
                        </button>
                      </div>
                    </form>
                  ) : (
                    <div className="ai-review-card-actions">
                      <button
                        type="button"
                        className="archive-ai-mini-btn"
                        disabled={busy}
                        onClick={() => void apply('accept', [item.id])}
                      >
                        <CheckIcon size={13} />
                        接受
                      </button>
                      <button
                        type="button"
                        className="archive-ai-mini-btn"
                        disabled={busy || disabledEdit(item)}
                        title={
                          disabledEdit(item) ? '暂无可选择的资料夹' : '只修改建议，不直接写入素材'
                        }
                        onClick={() => {
                          setEditing(item.id);
                          setDraft(item.value);
                          setEditedAtThreshold(false);
                          setNotice('');
                        }}
                      >
                        <PencilIcon size={13} />
                        编辑
                      </button>
                      <button
                        type="button"
                        className="archive-ai-mini-btn"
                        disabled={busy}
                        onClick={() => void apply('reject', [item.id])}
                      >
                        <XIcon size={13} />
                        拒绝
                      </button>
                    </div>
                  )}
                </li>
              );
            })}
          </ul>
          {total > PAGE && (
            <div className="ai-review-pages">
              <button
                type="button"
                className="archive-ai-mini-btn"
                disabled={busy || !offset}
                onClick={() => setOffset((n) => Math.max(0, n - PAGE))}
              >
                <ChevronRightIcon size={13} style={{ transform: 'rotate(180deg)' }} />
                上一页
              </button>
              <span>
                {offset + 1}–{Math.min(total, offset + items.length)} / {total}
              </span>
              <button
                type="button"
                className="archive-ai-mini-btn"
                disabled={busy || offset + PAGE >= total}
                onClick={() => setOffset((n) => n + PAGE)}
              >
                下一页
                <ChevronRightIcon size={13} />
              </button>
            </div>
          )}
        </>
      )}
    </section>
  );
}
