import { LayersIcon, RotateCcwIcon } from '@shared/icons';
import type { AssetAiIndexMode } from '@shared/protocol';
import type { AssetAiController } from '../logic/aiClient';
import { canRunStage } from '../logic/aiAssistant';
export function AssetAiAdvanced({
  ai,
  blocked,
  handleStart,
  handleRollback,
}: {
  ai: AssetAiController;
  blocked: boolean;
  handleStart: (m: AssetAiIndexMode, force?: boolean) => Promise<void>;
  handleRollback: (r: Parameters<AssetAiController['rollback']>[0]) => Promise<void>;
}) {
  const st = ai.status;
  const counts = st?.counts;
  return (
    <div className="ai-assist-advanced">
      <details>
        <summary>
          <LayersIcon size={14} />
          高级索引任务
        </summary>
        <div className="ai-assist-details-body">
          {' '}
          <div className="archive-ai-launch-grid">
            {(
              [
                ['image', '图片向量', '补齐视觉相似搜索所需的向量'],
                ['reembed', '文本向量', '根据标题、标签、描述和 OCR 补齐向量'],
                ['light', '快速识别（L1）', '补齐一句话描述、可见文字和基础标签'],
                ['full', '深度分析（L2）', '补齐详细描述、设计属性和可见文字'],
                ['ocr', '详细 OCR', '使用高清预览单独提取文字'],
                ['favorites', '高评分精标', '深度分析 4 星及以上的资产'],
                ['both', '分阶段补齐全库', '依次完成已配置的图片、轻量、精标和文本阶段'],
                ['retry', '重试失败项', '重新处理失败的索引阶段'],
              ] as const
            ).map(([mode, title, description]) => (
              <button
                type="button"
                key={mode}
                disabled={blocked || !canRunStage(ai.config, mode)}
                title={!canRunStage(ai.config, mode) ? '请先在高级设置配置所需模型' : description}
                onClick={() => void handleStart(mode)}
              >
                <strong>{title}</strong>
                <span>{description}</span>
              </button>
            ))}
          </div>
          <div className="archive-ai-stats-grid">
            <div className="archive-ai-stat">
              <strong>{counts?.totalEntries ?? 0}</strong>
              <span>总资产</span>
            </div>
            <div className="archive-ai-stat">
              <strong>{counts?.l1Ready ?? 0}</strong>
              <span>L1 轻量索引</span>
            </div>
            <div className="archive-ai-stat">
              <strong>{counts?.l2Ready ?? 0}</strong>
              <span>L2 深度精标</span>
            </div>
            <div className="archive-ai-stat">
              <strong>{counts?.embeddingReady ?? 0}</strong>
              <span>文本向量</span>
            </div>
            <div className="archive-ai-stat">
              <strong>{counts?.unindexed ?? 0}</strong>
              <span>待识别</span>
            </div>
            <div className="archive-ai-stat">
              <strong>{counts?.failed ?? 0}</strong>
              <span>失败</span>
            </div>
            {(
              [
                ['图片向量', counts?.imageReady],
                ['OCR 完成', counts?.ocrReady],
                ['过期', counts?.stale],
                ['文本向量失败', counts?.embeddingFailed],
                ['图片向量失败', counts?.imageFailed],
                ['待审核建议', counts?.pendingSuggestions],
              ] as const
            ).map(
              ([label, value]) =>
                value != null && (
                  <div className="archive-ai-stat" key={label}>
                    <strong>{value}</strong>
                    <span>{label}</span>
                  </div>
                ),
            )}
          </div>
        </div>
      </details>
      <details>
        <summary>
          <RotateCcwIcon size={14} />
          维护与历史记录
        </summary>
        <div className="ai-assist-details-body">
          {' '}
          <div>
            <p className="archive-ai-muted">旧模型保留的向量：{counts?.previousReady ?? 0} 条</p>
            <div className="archive-ai-progress-btns">
              {(
                [
                  ['full', '重新深度精标'],
                  ['reembed', '重建文本向量'],
                  ['image', '重建图片向量'],
                  ['cleanup', '清理旧向量'],
                ] as const
              ).map(([mode, title]) => (
                <button
                  key={mode}
                  className="archive-ai-mini-btn"
                  type="button"
                  disabled={blocked || !canRunStage(ai.config, mode)}
                  onClick={() => void handleStart(mode, mode !== 'cleanup')}
                >
                  {title}
                </button>
              ))}
            </div>
          </div>
          <div className="archive-ai-rollback-box">
            <div className="archive-ai-label-row">
              <span className="archive-ai-label">撤销 AI 整理（保留人工标签）</span>
              <div className="archive-ai-progress-btns">
                <button
                  type="button"
                  className="archive-ai-mini-btn"
                  disabled={blocked || !st?.recentRuns?.length}
                  onClick={() => void handleRollback({ source: 'ai_l1' })}
                >
                  <RotateCcwIcon size={12} />
                  撤销全部 L1
                </button>
                <button
                  type="button"
                  className="archive-ai-mini-btn"
                  disabled={blocked || !st?.recentRuns?.length}
                  onClick={() => void handleRollback({ source: 'ai_l2' })}
                >
                  <RotateCcwIcon size={12} />
                  撤销全部 L2
                </button>
              </div>
            </div>
            {st?.recentRuns && st.recentRuns.length > 0 ? (
              <div className="archive-ai-run-list">
                {st.recentRuns.map((r) => (
                  <div key={`${r.runId}-${r.source}`} className="archive-ai-run-row">
                    <span>
                      {r.source} · {r.count} 项自动写入 ·{' '}
                      {r.createdAt.slice(0, 19).replace('T', ' ')}
                    </span>
                    <button
                      type="button"
                      className="archive-ai-mini-btn"
                      disabled={blocked || !st?.recentRuns?.length}
                      onClick={() => void handleRollback({ runId: r.runId })}
                    >
                      撤销此批
                    </button>
                  </div>
                ))}
              </div>
            ) : (
              <p className="archive-ai-muted">暂无可撤销的 AI 自动写入批次</p>
            )}
          </div>
        </div>
      </details>
    </div>
  );
}
