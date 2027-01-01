import type {
  AssetAiConfig,
  AssetAiCounts,
  AssetAiIndexMode,
  AssetAiProbeResponse,
} from '@shared/protocol';

export const LOCAL_MODEL_SERVICE = 'http://127.0.0.1:1234/v1';
export const resourceChoices = [
  ['eco', '节能'],
  ['balanced', '均衡'],
  ['fast', '高速'],
  ['idle', '空闲时处理'],
] as const;
export function isLoopbackService(value: string) {
  try {
    const u = new URL(value);
    return (
      ['http:', 'https:'].includes(u.protocol) &&
      !u.username &&
      !u.password &&
      ['localhost', '127.0.0.1', '[::1]'].includes(u.hostname.toLowerCase())
    );
  } catch {
    return false;
  }
}

// Stored credentials belong to an origin, never to a newly typed service.
export function keepServiceKey(oldUrl: string, newUrl: string, key: string) {
  try {
    const from = new URL(oldUrl),
      to = new URL(newUrl);
    return from.origin === to.origin &&
      ['https:', 'http:'].includes(to.protocol) &&
      !to.username &&
      !to.password
      ? key
      : '';
  } catch {
    return '';
  }
}
export function validModelService(value: string) {
  try {
    const u = new URL(value);
    return !u.username && !u.password && (u.protocol === 'https:' || isLoopbackService(value));
  } catch {
    return false;
  }
}

/** Candidates are capability advertisements, not inference tests. Never guess from a filename. */
export function modelRecommendation(probe: AssetAiProbeResponse) {
  const installed = new Set(probe.serverReachable ? probe.models : []);
  const first = (items?: string[]) => items?.find((id) => id.trim() && installed.has(id)) ?? '';
  return {
    vision: first(probe.visionCandidates),
    text: first(probe.embeddingCandidates),
    image: first(probe.imageEmbeddingCandidates),
  };
}
export type Recommendation = ReturnType<typeof modelRecommendation>;
export function hasAiModel(c: AssetAiConfig) {
  return [c.lightVisionModel, c.fullVisionModel, c.embeddingModel, c.imageModel].some(
    (v) => !!v?.trim(),
  );
}
export function canRunStage(c: AssetAiConfig, mode: AssetAiIndexMode) {
  if (mode === 'light') return !!c.lightVisionModel.trim();
  if (mode === 'favorites' || mode === 'full') return !!c.fullVisionModel.trim();
  if (mode === 'ocr') return !!(c.lightVisionModel.trim() || c.fullVisionModel.trim());
  if (mode === 'reembed') return !!c.embeddingModel.trim();
  if (mode === 'image') return !!c.imageModel.trim();
  return mode === 'cleanup' || mode === 'resume' || hasAiModel(c);
}
export function coverage(c: AssetAiConfig, n: AssetAiCounts) {
  const total = Math.max(0, n.totalEntries);
  // unindexed counts entries without L1 or L2; it is NOT a union over all index stages.
  const visionCount = Math.min(total, Math.max(0, total - (n.unindexed ?? total)));
  const [label, count] = c.imageModel
    ? (['以图搜图', n.imageReady ?? 0] as const)
    : c.lightVisionModel || c.fullVisionModel
      ? (['内容识别', visionCount] as const)
      : (['语义搜索', n.embeddingReady] as const);
  const ready = Math.min(total, Math.max(0, count || 0));
  return {
    label,
    ready,
    total,
    visionCount,
    percent: total ? Math.round((100 * ready) / total) : 0,
  };
}
export const stageNames: Record<AssetAiIndexMode, string> = {
  incremental: '补齐未处理素材',
  retry: '重试失败阶段',
  image: '以图搜图',
  reembed: '语义搜索',
  light: '快速识别',
  full: '深度分析',
  ocr: '图片文字提取',
  both: '分阶段补齐全库',
  favorites: '高评分素材深度分析',
  cleanup: '清理旧向量',
  resume: '恢复未完成任务',
};
/** Worker values are "stage · filename"; never alter the filename itself. */
export function displayStageEntry(raw: string) {
  const match = /^(l1|l2|ocr|text|image) · (.+)$/s.exec(raw);
  if (!match) return raw;
  const title: Record<string, string> = {
    l1: '快速识别',
    l2: '深度分析',
    ocr: '图片文字提取',
    text: '语义向量',
    image: '图像向量',
  };
  return title[match[1]] + ' · ' + match[2];
}
