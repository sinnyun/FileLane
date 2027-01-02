import { FolderIcon, LayersIcon, RotateCcwIcon } from '@shared/icons';
import type { AssetAiIndexMode } from '@shared/protocol';
import type { AssetAiController } from '../logic/aiClient';
import { canRunStage } from '../logic/aiAssistant';

export function AssetAiAdvanced({
  ai,
  blocked,
  handleStart,
  handleRollback,
  openFolderMaintenance,
}: {
  ai: AssetAiController;
  blocked: boolean;
  handleStart: (m: AssetAiIndexMode, force?: boolean) => Promise<void>;
  handleRollback: (r: Parameters<AssetAiController['rollback']>[0]) => Promise<void>;
  openFolderMaintenance?: () => void;
}) {
  const st = ai.status;
  const counts = st?.counts;
  return (
    <div className="ai-assist-advanced">
      <details>
        <summary>
          <LayersIcon size={14} />
          高级索引任务（按阶段单独执行）
        </summary>
        <div className="ai-assist-details-body">
          <p className="ai-assist-footnote">
            日常使用直接点上方「补齐未处理素材」即可。仅在只想补某一类索引或排查统计时使用以下入口。
          </p>
          <div className="archive-ai-launch-grid">
            {(
              [
                ['image', '图片向量', '补齐以图搜图所需的画面特征'],
                ['reembed', '文本向量', '根据标题、标签、描述和 OCR 补齐语义搜索'],
                ['light', '快速识别（L1）', '快速生成一句话描述、可见文字和基础标签'],
                ['full', '深度分析（L2）', '生成更细致的画面描述、构图材质和文字'],
                ['ocr', '详细 OCR', '用高清预览单独提取图片中的清晰文字'],
                ['favorites', '高评分精标', '仅为 4 星及以上的重点素材做深度分析'],
                ['both', '分阶段补齐全库', '依次补齐所有已配置的图片、识别与文本阶段'],
                ['retry', '重试失败项', '重新处理之前出错的索引阶段'],
              ] as const
            ).map(([mode, title, description]) => (
              <button
                type="button"
                key={mode}
                disabled={blocked || !canRunStage(ai.config, mode)}
                title={!canRunStage(ai.config, mode) ? '请先在模型设置中配置所需模型' : description}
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
              <span>快速识别 (L1)</span>
            </div>
            <div className="archive-ai-stat">
              <strong>{counts?.l2Ready ?? 0}</strong>
              <span>深度分析 (L2)</span>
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
          <div>
            <p className="archive-ai-muted">
              更换模型或需要重算整库索引时使用；原文件与人工标签始终保留。旧模型保留的向量：
              {counts?.previousReady ?? 0} 条
            </p>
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
              {openFolderMaintenance && (
                <button
                  className="archive-ai-mini-btn"
                  type="button"
                  onClick={openFolderMaintenance}
                >
                  <FolderIcon size={12} />
                  按目录定向清除 / 重建
                </button>
              )}
            </div>
          </div>
          <div className="archive-ai-rollback-box">
            <div className="archive-ai-label-row">
              <span className="archive-ai-label">撤销 AI 自动整理（保留人工标签）</span>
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
