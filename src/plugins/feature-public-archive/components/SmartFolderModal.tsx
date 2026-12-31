import { useState } from 'react';
import type { SmartFolder } from '@shared/domain';
import { XIcon } from '@shared/icons';

export interface SmartFolderModalProps {
  initial?: SmartFolder | null;
  onSave: (name: string, filter: Record<string, unknown>, id?: string) => Promise<void>;
  onClose: () => void;
}

export function SmartFolderModal({ initial, onSave, onClose }: SmartFolderModalProps) {
  const f = (initial?.filter ?? {}) as Record<string, unknown>;
  const [name, setName] = useState(initial?.name ?? '');
  const [query, setQuery] = useState(String(f.query ?? ''));
  const [ext, setExt] = useState(String(f.ext ?? ''));
  const [tags, setTags] = useState(Array.isArray(f.tags) ? f.tags.join(', ') : '');
  const [tagMode, setTagMode] = useState<'and' | 'or'>(f.tagMode === 'or' ? 'or' : 'and');
  const [minRating, setMinRating] = useState(Number(f.minRating ?? 0));
  const [storageMode, setStorageMode] = useState(String(f.storageMode ?? ''));
  const [status, setStatus] = useState(String(f.status ?? ''));
  const [colorHex, setColorHex] = useState(String(f.colorHex ?? ''));
  const [mediaCategory, setMediaCategory] = useState(String(f.mediaCategory ?? ''));
  const [aspectFilter, setAspectFilter] = useState(String(f.aspectFilter ?? ''));
  const [minWidthPx, setMinWidthPx] = useState(Number(f.minWidthPx ?? 0));
  const [hasNote, setHasNote] = useState(Boolean(f.hasNote));
  const [sourceDomain, setSourceDomain] = useState(String(f.sourceDomain ?? ''));
  const [saving, setSaving] = useState(false);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!name.trim() || saving) return;
    setSaving(true);
    try {
      const filter: Record<string, unknown> = {};
      if (query.trim()) filter.query = query.trim();
      if (ext.trim()) filter.ext = ext.trim().toLowerCase().replace(/^\./, '');
      const tagList = tags
        .split(/[,，、]/)
        .map((t) => t.trim())
        .filter(Boolean);
      if (tagList.length) {
        filter.tags = tagList;
        filter.tagMode = tagMode;
      }
      if (minRating > 0) filter.minRating = minRating;
      if (storageMode) filter.storageMode = storageMode;
      if (status) filter.status = status;
      if (colorHex) filter.colorHex = colorHex;
      if (mediaCategory) filter.mediaCategory = mediaCategory;
      if (aspectFilter) filter.aspectFilter = aspectFilter;
      if (minWidthPx > 0) filter.minWidthPx = minWidthPx;
      if (hasNote) filter.hasNote = true;
      if (sourceDomain.trim()) filter.sourceDomain = sourceDomain.trim();
      await onSave(name.trim(), filter, initial?.id);
      onClose();
    } finally {
      setSaving(false);
    }
  };

  return (
    <div
      className="fl-vault-modal-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label={initial ? '编辑智能文件夹' : '新建智能文件夹'}
      onKeyDown={(e) => {
        if (e.key === 'Escape') {
          e.stopPropagation();
          onClose();
        }
      }}
      onClick={onClose}
    >
      <form
        className="fl-vault-modal"
        onSubmit={(e) => void handleSubmit(e)}
        onClick={(e) => e.stopPropagation()}
      >
        <div className="fl-vault-modal-header">
          <strong>{initial ? '编辑智能文件夹' : '新建智能文件夹'}</strong>
          <button type="button" className="fl-bw-btn" aria-label="关闭" onClick={onClose}>
            <XIcon size={14} />
          </button>
        </div>

        <label className="fl-vault-field">
          <span>名称</span>
          <input
            required
            autoFocus
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="例如：高分参考图 / 离线素材"
          />
        </label>

        <label className="fl-vault-field">
          <span>关键词（FTS5 全文检索）</span>
          <input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="可选" />
        </label>

        <div className="fl-vault-field-row">
          <label className="fl-vault-field">
            <span>格式扩展名</span>
            <input value={ext} onChange={(e) => setExt(e.target.value)} placeholder="如 png / psd / mp4" />
          </label>
          <label className="fl-vault-field">
            <span>最低评分</span>
            <select value={minRating} onChange={(e) => setMinRating(Number(e.target.value))}>
              <option value={0}>不限</option>
              {[1, 2, 3, 4, 5].map((n) => (
                <option key={n} value={n}>
                  {n} 星及以上
                </option>
              ))}
            </select>
          </label>
        </div>

        <div className="fl-vault-field-row">
          <label className="fl-vault-field">
            <span>标签（逗号分隔）</span>
            <input value={tags} onChange={(e) => setTags(e.target.value)} placeholder="如 UI, 参考" />
          </label>
          <label className="fl-vault-field">
            <span>标签逻辑</span>
            <select value={tagMode} onChange={(e) => setTagMode(e.target.value as 'and' | 'or')}>
              <option value="and">全部满足 (AND)</option>
              <option value="or">任一满足 (OR)</option>
            </select>
          </label>
        </div>

        <div className="fl-vault-field-row">
          <label className="fl-vault-field">
            <span>存储方式</span>
            <select value={storageMode} onChange={(e) => setStorageMode(e.target.value)}>
              <option value="">不限</option>
              <option value="indexed">仅索引式</option>
              <option value="managed">仅托管拷贝式</option>
            </select>
          </label>
          <label className="fl-vault-field">
            <span>在线状态</span>
            <select value={status} onChange={(e) => setStatus(e.target.value)}>
              <option value="">不限</option>
              <option value="online">在线</option>
              <option value="offline">离线</option>
              <option value="missing">缺失</option>
            </select>
          </label>
        </div>

        <div className="fl-vault-field-row">
          <label className="fl-vault-field">
            <span>媒体类型</span>
            <select value={mediaCategory} onChange={(e) => setMediaCategory(e.target.value)}>
              <option value="">不限</option>
              <option value="image">图片</option>
              <option value="video">视频</option>
              <option value="audio">音频</option>
              <option value="design">设计稿</option>
              <option value="model">3D 模型</option>
              <option value="pdf">PDF</option>
              <option value="palette">配色</option>
            </select>
          </label>
          <label className="fl-vault-field">
            <span>宽高比</span>
            <select value={aspectFilter} onChange={(e) => setAspectFilter(e.target.value)}>
              <option value="">不限</option>
              <option value="landscape">横图</option>
              <option value="portrait">竖图</option>
              <option value="square">方图</option>
            </select>
          </label>
        </div>

        <div className="fl-vault-field-row">
          <label className="fl-vault-field">
            <span>最小宽度 (px)</span>
            <input
              type="number"
              min={0}
              value={minWidthPx || ''}
              onChange={(e) => setMinWidthPx(Math.max(0, Number(e.target.value) || 0))}
              placeholder="如 1920"
            />
          </label>
          <label className="fl-vault-field">
            <span>来源域名</span>
            <input
              value={sourceDomain}
              onChange={(e) => setSourceDomain(e.target.value)}
              placeholder="如 pinterest.com"
            />
          </label>
        </div>

        <label className="fl-vault-checkbox">
          <input type="checkbox" checked={hasNote} onChange={(e) => setHasNote(e.target.checked)} />
          <span>仅包含有备注的资产</span>
        </label>

        <label className="fl-vault-field">
          <span>相近颜色（可选）</span>
          <div className="fl-archive-row">
            <input
              type="color"
              value={colorHex || '#3b82f6'}
              onChange={(e) => setColorHex(e.target.value)}
            />
            <input
              value={colorHex}
              onChange={(e) => setColorHex(e.target.value)}
              placeholder="#3b82f6"
            />
            {colorHex && (
              <button type="button" className="fl-bw-btn" onClick={() => setColorHex('')}>
                清除
              </button>
            )}
          </div>
        </label>

        <div className="fl-vault-modal-footer">
          <button type="button" className="fl-bw-btn" onClick={onClose}>
            取消
          </button>
          <button type="submit" className="fl-bw-btn fl-bw-btn-accent" disabled={saving || !name.trim()}>
            保存
          </button>
        </div>
      </form>
    </div>
  );
}
