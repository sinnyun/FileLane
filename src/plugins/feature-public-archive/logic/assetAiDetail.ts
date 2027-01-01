import type { AssetAiEntryDetail, AssetAiStage } from '@shared/protocol';

export const stageLabels = {
  l1: '快速识别',
  l2: '深度分析',
  image: '图片相似度',
  text: '语义索引',
  ocr: '图片文字',
} as const;
export const stateLabels = {
  ready: '就绪',
  stale: '待更新',
  failed: '失败',
  skipped: '已跳过',
} as const;
const labels: Record<string, string> = {
  subject: '主体',
  subjects: '主体',
  style: '风格',
  styles: '风格',
  composition: '构图',
  layout: '版式',
  useCase: '适用场景',
  useCases: '适用场景',
  use_case: '适用场景',
  use_cases: '适用场景',
  mood: '氛围',
  materials: '材质',
  palette: '配色',
  typography: '字体',
  lighting: '光线',
  keywords: '关键词',
  negativeSpace: '留白',
  details: '细节',
  category: '分类',
  assetType: '素材类型',
};
const styleKeys = new Set([
  'style',
  'styles',
  'mood',
  'materials',
  'composition',
  'lighting',
  'typography',
]);

function readable(v: unknown): string {
  if (v == null) return '';
  if (Array.isArray(v)) return v.map(readable).filter(Boolean).join('、');
  if (typeof v === 'object')
    return Object.entries(v)
      .map(([k, x]) => {
        const text = readable(x);
        return text ? (labels[k] || k) + '：' + text : '';
      })
      .filter(Boolean)
      .join('；');
  return typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean'
    ? String(v).trim()
    : '';
}

export function describeAiEntry(detail: AssetAiEntryDetail | null, stages: AssetAiStage[]) {
  const effective = new Map<string, string>();
  if (detail?.l1Status) effective.set('l1', detail.l1Status);
  if (detail?.l2Status) effective.set('l2', detail.l2Status);
  for (const s of stages) effective.set(s.stage, s.status);
  const states = [...effective.values()];
  const anyReady = states.includes('ready');
  const status = states.includes('failed')
    ? anyReady
      ? '部分失败'
      : '识别失败'
    : states.includes('stale')
      ? '待更新'
      : effective.get('l2') === 'ready'
        ? '已深度分析'
        : effective.get('l1') === 'ready'
          ? '已快速识别'
          : anyReady
            ? '已建立索引'
            : states.includes('skipped')
              ? '已跳过'
              : detail?.errorMsg
                ? '识别失败'
                : '未建立索引';
  const attrs = Object.entries(detail?.structured || {})
    .map(([key, val]) => ({ key, label: labels[key] || key, value: readable(val) }))
    .filter((f) => !!f.value);
  const hasImage = effective.get('image') === 'ready';
  const hasText = effective.has('text')
    ? effective.get('text') === 'ready'
    : Boolean(detail?.hasEmbedding);
  return {
    status,
    attrs,
    hasImage,
    hasText,
    hasStyle: hasImage || attrs.some((f) => styleKeys.has(f.key)),
  };
}
