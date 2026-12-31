import { useState } from 'react';
import type { AssetVaultFacets, AssetVaultQuery } from '@shared/protocol';
import { SlidersIcon, XIcon } from '@shared/icons';
import { ColorFilterBar } from './ColorFilterBar';

const MEDIA_CATEGORIES = [
  { key: '', label: '全部类型' },
  { key: 'image', label: '图片' },
  { key: 'video', label: '视频' },
  { key: 'audio', label: '音频' },
  { key: 'design', label: '设计稿' },
  { key: 'model', label: '3D 模型' },
  { key: 'pdf', label: 'PDF' },
  { key: 'palette', label: '配色' },
  { key: 'document', label: '文档' },
  { key: 'archive', label: '压缩包' },
  { key: 'other', label: '其他' },
];

export interface VaultFilterBarProps {
  query: AssetVaultQuery;
  facets: AssetVaultFacets | null;
  colorHex: string;
  colorTol: number;
  hasFilters: boolean;
  onColorChange: (hex: string, tol: number) => void;
  onUpdateQuery: (updater: (prev: AssetVaultQuery) => AssetVaultQuery) => void;
  onClear: () => void;
}

export function VaultFilterBar({
  query,
  facets,
  colorHex,
  colorTol,
  hasFilters,
  onColorChange,
  onUpdateQuery,
  onClear,
}: VaultFilterBarProps) {
  const [expanded, setExpanded] = useState(false);

  const hasAdvanced = Boolean(
    query.minWidthPx ||
      query.maxWidthPx ||
      query.minHeightPx ||
      query.minSizeBytes ||
      query.maxSizeBytes ||
      query.dateFrom ||
      query.dateTo ||
      query.sourceDomain ||
      query.hasNote,
  );

  const applyDatePreset = (days: number | null) => {
    if (days === null) {
      onUpdateQuery((q) => ({ ...q, dateFrom: null, dateTo: null }));
      return;
    }
    const d = new Date();
    d.setHours(0, 0, 0, 0);
    if (days > 0) d.setDate(d.getDate() - days);
    onUpdateQuery((q) => ({ ...q, dateFrom: d.toISOString(), dateTo: null }));
  };

  return (
    <div className="fl-vault-filter-wrap">
      <div className="fl-vault-filterbar">
        <span title="颜色筛选（OKLab）">颜色</span>
        <ColorFilterBar colorHex={colorHex} tolerance={colorTol} onChange={onColorChange} />

        <select
          aria-label="媒体类型筛选"
          value={query.mediaCategory ?? ''}
          onChange={(e) => onUpdateQuery((q) => ({ ...q, mediaCategory: e.target.value || null }))}
        >
          {MEDIA_CATEGORIES.map((c) => (
            <option key={c.key || 'all'} value={c.key}>
              {c.label}
            </option>
          ))}
        </select>

        <select
          aria-label="宽高比筛选"
          value={query.aspectFilter ?? ''}
          onChange={(e) =>
            onUpdateQuery((q) => ({
              ...q,
              aspectFilter: (e.target.value || null) as AssetVaultQuery['aspectFilter'],
            }))
          }
        >
          <option value="">全部比例</option>
          <option value="landscape">横图</option>
          <option value="portrait">竖图</option>
          <option value="square">方图</option>
        </select>

        <select
          aria-label="格式筛选"
          value={query.ext ?? ''}
          onChange={(e) => onUpdateQuery((q) => ({ ...q, ext: e.target.value || null }))}
        >
          <option value="">全部格式</option>
          {(facets?.exts ?? []).map((f) => (
            <option key={f.key} value={f.key}>
              {f.key.toUpperCase()} ({f.count})
            </option>
          ))}
        </select>

        <select
          aria-label="评分筛选"
          value={query.minRating ?? 0}
          onChange={(e) => {
            const val = Number(e.target.value);
            onUpdateQuery((q) => ({ ...q, minRating: val > 0 ? val : null }));
          }}
        >
          <option value={0}>全部评分</option>
          {[1, 2, 3, 4, 5].map((n) => (
            <option key={n} value={n}>
              {n} 星+
            </option>
          ))}
        </select>

        <select
          aria-label="排序方式"
          value={`${query.sortBy ?? 'updatedAt'}:${query.sortDir ?? 'desc'}`}
          onChange={(e) => {
            const [sortBy, sortDir] = e.target.value.split(':') as [
              NonNullable<AssetVaultQuery['sortBy']>,
              'asc' | 'desc',
            ];
            onUpdateQuery((q) => ({ ...q, sortBy, sortDir }));
          }}
        >
          <option value="updatedAt:desc">最近更新</option>
          <option value="createdAt:desc">最新入库</option>
          <option value="title:asc">名称 A-Z</option>
          <option value="sizeBytes:desc">文件大小</option>
          <option value="rating:desc">评分高低</option>
          {colorHex && <option value="color:asc">颜色相似度</option>}
        </select>

        <button
          type="button"
          className="fl-bw-btn"
          aria-pressed={expanded || hasAdvanced}
          onClick={() => setExpanded((v) => !v)}
          title="更多筛选条件（分辨率、大小、日期、域名、备注）"
        >
          <SlidersIcon size={13} />
          更多
        </button>

        {hasFilters && (
          <button type="button" className="fl-bw-btn" onClick={onClear}>
            <XIcon size={13} />
            清除
          </button>
        )}
      </div>

      {expanded && (
        <div className="fl-vault-filterbar fl-vault-filterbar-adv">
          <select
            aria-label="分辨率预设"
            value={query.minWidthPx ?? 0}
            onChange={(e) => {
              const v = Number(e.target.value);
              onUpdateQuery((q) => ({
                ...q,
                minWidthPx: v > 0 ? v : null,
              }));
            }}
          >
            <option value={0}>全部分辨率</option>
            <option value={1280}>宽度 ≥ 1280px</option>
            <option value={1920}>宽度 ≥ 1920px (1080p)</option>
            <option value={3840}>宽度 ≥ 3840px (4K)</option>
          </select>

          <select
            aria-label="文件大小筛选"
            value={query.minSizeBytes ?? 0}
            onChange={(e) => {
              const v = Number(e.target.value);
              onUpdateQuery((q) => ({
                ...q,
                minSizeBytes: v > 0 ? v : null,
              }));
            }}
          >
            <option value={0}>全部大小</option>
            <option value={1024 * 1024}>≥ 1 MB</option>
            <option value={10 * 1024 * 1024}>≥ 10 MB</option>
            <option value={100 * 1024 * 1024}>≥ 100 MB</option>
          </select>

          <div className="fl-vault-date-presets" role="group" aria-label="时间范围">
            <button type="button" className="fl-bw-btn" onClick={() => applyDatePreset(0)}>
              今天
            </button>
            <button type="button" className="fl-bw-btn" onClick={() => applyDatePreset(7)}>
              近 7 天
            </button>
            <button type="button" className="fl-bw-btn" onClick={() => applyDatePreset(30)}>
              近 30 天
            </button>
            {query.dateFrom && (
              <button type="button" className="fl-bw-btn" onClick={() => applyDatePreset(null)}>
                不限时间
              </button>
            )}
          </div>

          {(facets?.sourceDomains?.length ?? 0) > 0 && (
            <select
              aria-label="来源域名筛选"
              value={query.sourceDomain ?? ''}
              onChange={(e) =>
                onUpdateQuery((q) => ({ ...q, sourceDomain: e.target.value || null }))
              }
            >
              <option value="">全部来源域名</option>
              {facets!.sourceDomains.map((d) => (
                <option key={d.key} value={d.key}>
                  {d.key} ({d.count})
                </option>
              ))}
            </select>
          )}

          <button
            type="button"
            className="fl-bw-btn"
            aria-pressed={Boolean(query.hasNote)}
            onClick={() => onUpdateQuery((q) => ({ ...q, hasNote: q.hasNote ? null : true }))}
          >
            仅看有备注
          </button>
        </div>
      )}
    </div>
  );
}
