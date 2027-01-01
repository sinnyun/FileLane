import type { AssetParsedFilter, AssetVaultQuery } from '@shared/protocol';
import {
  CubeIcon,
  FileTextIcon,
  GridIcon,
  ImageIcon,
  MoreHorizontalIcon,
  PaletteIcon,
  PlayIcon,
  XIcon,
} from '@shared/icons';
import { removeParsedFilter } from '../logic/assetSearch';

const QUICK = [
  ['', '全部', GridIcon],
  ['image', '图片', ImageIcon],
  ['video', '视频', PlayIcon],
  ['document', '文档', FileTextIcon],
  ['model', '3D', CubeIcon],
  ['palette', '配色', PaletteIcon],
] as const;
const OTHER = [
  ['audio', '音频'],
  ['design', '设计稿'],
  ['pdf', 'PDF'],
  ['archive', '压缩包'],
  ['other', '其他'],
] as const;
export function AssetSearchTypes({
  value,
  onChange,
}: {
  value: string;
  onChange: (type: string) => void;
}) {
  const more = OTHER.find(([key]) => key === value);
  return (
    <div role="group" aria-label="快捷媒体类型" className="fl-asset-types">
      {QUICK.map(([key, label, Icon]) => (
        <button
          key={key}
          type="button"
          className="fl-asset-type"
          aria-pressed={value === key}
          onClick={() => onChange(key)}
        >
          <Icon size={14} />
          {label}
        </button>
      ))}
      <label className="fl-asset-type fl-asset-more" data-active={Boolean(more)}>
        <MoreHorizontalIcon size={14} />
        <span>{more?.[1] ?? '更多'}</span>
        <select
          aria-label="更多媒体类型"
          value={more?.[0] ?? ''}
          onChange={(e) => onChange(e.target.value)}
        >
          <option value="">全部类型</option>
          {OTHER.map(([key, label]) => (
            <option key={key} value={key}>
              {label}
            </option>
          ))}
        </select>
      </label>
    </div>
  );
}

const TITLES = { aspect: '比例', color: '颜色偏好', format: '格式', size: '尺寸' } as const;
const STATUS: Record<string, string> = {
  indexed: '已识别',
  image_ready: '有图片向量',
  text_ready: '有文本向量',
  ocr_ready: '有详细 OCR',
  review: '有待审核建议',
  stale: '素材变更待更新',
  l2_ready: 'L2 精标',
  l1_only: '仅 L1',
  unindexed: '未识别',
  failed: '有失败阶段',
};
const SIZES: Record<string, string> = { landscape: '横图', portrait: '竖图', square: '方图' };
type ManualChip = [label: string, remove: Partial<AssetVaultQuery>];
function manualChips(q: AssetVaultQuery): ManualChip[] {
  const chips: ManualChip[] = [];
  if (q.confirmedOnly) chips.push(['仅已确认标签和分组', { confirmedOnly: false }]);
  if (q.aiStatus) chips.push([STATUS[q.aiStatus] ?? q.aiStatus, { aiStatus: null }]);
  if (q.aiAttribute) chips.push(['属性：' + q.aiAttribute, { aiAttribute: null }]);
  if (q.aspectFilter && q.aspectFilter !== 'any')
    chips.push(['比例：' + (SIZES[q.aspectFilter] ?? q.aspectFilter), { aspectFilter: null }]);
  if (q.ext) chips.push(['格式：' + q.ext.toUpperCase(), { ext: null }]);
  if (q.colorHex)
    chips.push([
      '颜色：' + q.colorHex,
      {
        colorHex: null,
        colorTolerance: null,
        ...(q.sortBy === 'color' ? { sortBy: 'updatedAt' as const, sortDir: 'desc' as const } : {}),
      },
    ]);
  if (q.minRating) chips.push([q.minRating + ' 星以上', { minRating: null }]);
  if (q.minWidthPx || q.minHeightPx || q.maxWidthPx || q.maxHeightPx)
    chips.push([
      '分辨率限制',
      { minWidthPx: null, maxWidthPx: null, minHeightPx: null, maxHeightPx: null },
    ]);
  if (q.minSizeBytes || q.maxSizeBytes)
    chips.push(['文件大小限制', { minSizeBytes: null, maxSizeBytes: null }]);
  if (q.dateFrom || q.dateTo) chips.push(['时间范围', { dateFrom: null, dateTo: null }]);
  if (q.sourceDomain) chips.push(['来源：' + q.sourceDomain, { sourceDomain: null }]);
  if (q.hasNote) chips.push(['有备注', { hasNote: null }]);
  if (q.searchMode && q.searchMode !== 'hybrid')
    chips.push([
      q.searchMode === 'keyword' ? '关键词模式' : '纯语义模式',
      { searchMode: 'hybrid' },
    ]);
  if (q.sortBy && q.sortBy !== 'updatedAt' && q.sortBy !== 'color') {
    const names = {
      createdAt: '最新入库',
      title: '名称',
      sizeBytes: '文件大小',
      rating: '评分',
    } as const;
    chips.push(['排序：' + names[q.sortBy], { sortBy: 'updatedAt', sortDir: 'desc' }]);
  }
  return chips;
}

export function AssetSearchChips({
  query,
  parsed,
  onText,
  onPatch,
  onClear,
}: {
  query: AssetVaultQuery;
  parsed: AssetParsedFilter[];
  onText: (text: string) => void;
  onPatch: (patch: Partial<AssetVaultQuery>) => void;
  onClear: () => void;
}) {
  const chips = manualChips(query);
  const active =
    chips.length ||
    parsed.length ||
    query.query ||
    query.mediaCategory ||
    query.tags?.length ||
    query.excludeTags?.length ||
    query.imageSimilarToEntryId ||
    query.semanticSimilarToEntryId ||
    query.styleSimilarToEntryId ||
    query.referenceImageBase64 ||
    query.similarToEntryId;
  if (!active) return null;
  return (
    <div role="group" aria-label="已应用搜索条件" className="fl-search-chips">
      {parsed.map((f) => {
        const title =
          TITLES[f.kind] + '：' + (f.kind === 'format' ? f.label.toUpperCase() : f.label);
        return (
          <button
            key={f.kind + f.label + JSON.stringify(f.ranges)}
            type="button"
            className="fl-search-chip"
            aria-label={'移除' + title}
            title={'移除此识别条件：' + title}
            onClick={() => onText(removeParsedFilter(query.query ?? '', f))}
          >
            {title}
            <XIcon size={11} />
          </button>
        );
      })}
      {chips.map(([title, patch]) => (
        <button
          key={title}
          type="button"
          className="fl-search-chip"
          aria-label={'移除' + title}
          onClick={() => onPatch(patch)}
        >
          {title}
          <XIcon size={11} />
        </button>
      ))}
      <button type="button" className="fl-search-reset" onClick={onClear}>
        <XIcon size={12} />
        清空搜索条件
      </button>
    </div>
  );
}
