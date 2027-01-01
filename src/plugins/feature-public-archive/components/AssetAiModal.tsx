import { useEffect, useState } from 'react';
import {
  PauseIcon,
  PlayIcon,
  RotateCcwIcon,
  RotateCwIcon,
  SaveIcon,
  SettingsIcon,
  SparklesIcon,
  XIcon,
} from '@shared/icons';
import type { Context } from 'cordis';
import type { AssetAiConfig, AssetAiIndexMode } from '@shared/protocol';
import type { AssetAiController } from '../logic/aiClient';

type ModalTab = 'index' | 'config';

export function AssetAiModal({
  ctx,
  ai,
  open,
  onClose,
}: {
  ctx: Context;
  ai: AssetAiController;
  open: boolean;
  onClose: () => void;
}) {
  const [tab, setTab] = useState<ModalTab>('index');
  const [draft, setDraft] = useState<AssetAiConfig>(ai.config);
  const [notice, setNotice] = useState<string | null>(null);

  useEffect(() => {
    setDraft(ai.config);
  }, [ai.config, open]);

  useEffect(() => {
    if (open) {
      void ai.refresh();
      if (!ai.probe) {
        void ai.probeLmStudio(false).catch(() => {});
      }
    }
  }, [open]);

  if (!open) return null;

  const st = ai.status;
  const counts = st?.counts;
  const pct =
    st && st.total > 0 ? Math.min(100, Math.round((st.processed / st.total) * 100)) : 0;

  const handleStart = async (mode: AssetAiIndexMode, force = false) => {
    setNotice(null);
    try {
      await ai.startIndex(mode, undefined, force);
      setNotice('已启动后台 AI 索引任务');
    } catch (err) {
      setNotice(String(err));
    }
  };

  const handleSave = async () => {
    setNotice(null);
    try {
      await ai.saveConfig(draft);
      setNotice('AI 配置已保存（仅存本机）');
    } catch (err) {
      setNotice(String(err));
    }
  };

  const handleProbe = async (autoStart: boolean) => {
    setNotice(null);
    try {
      const res = await ai.probeLmStudio(autoStart, {
        endpoint: draft.endpoint,
        apiKey: draft.apiKey,
      });
      if (res.serverReachable) {
        setDraft((prev) => ({
          ...prev,
          lightVisionModel: prev.lightVisionModel || res.visionCandidates[0] || res.models[0] || '',
          fullVisionModel: prev.fullVisionModel || res.visionCandidates[0] || res.models[0] || '',
          embeddingModel: prev.embeddingModel || res.embeddingCandidates[0] || '',
        }));
        setNotice(`已连接 LM Studio，发现 ${res.models.length} 个模型`);
      } else {
        setNotice(res.error ?? '未连接到 LM Studio 服务');
      }
    } catch (err) {
      setNotice(String(err));
    }
  };

  const openAppManager = () => {
    const apps = (ctx as unknown as { apps?: { openPanel?: () => void } }).apps;
    if (apps?.openPanel) {
      apps.openPanel();
      onClose();
    } else {
      ctx.ui.pushToast('请在「设置 → 应用与工具管理」中查看或关联 LM Studio', 'info');
    }
  };

  return (
    <div
      className="archive-modal-backdrop"
      role="presentation"
      onClick={onClose}
    >
      <div
        className="archive-modal archive-ai-modal"
        role="dialog"
        aria-modal="true"
        aria-label="AI 识别、分类与内容索引"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="archive-modal-head">
          <div className="archive-ai-modal-title">
            <SparklesIcon size={16} />
            <span>AI 智能分类与图片内容索引</span>
          </div>
          <button
            type="button"
            className="archive-icon-btn"
            aria-label="关闭"
            onClick={onClose}
          >
            <XIcon size={16} />
          </button>
        </div>

        <div className="archive-ai-tabs" role="tablist">
          <button
            type="button"
            role="tab"
            aria-selected={tab === 'index'}
            className={tab === 'index' ? 'active' : ''}
            onClick={() => setTab('index')}
          >
            <SparklesIcon size={13} />
            索引与回滚
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={tab === 'config'}
            className={tab === 'config' ? 'active' : ''}
            onClick={() => setTab('config')}
          >
            <SettingsIcon size={13} />
            LM Studio 与规则
          </button>
        </div>

        <div className="archive-ai-modal-body">
          {tab === 'index' && (
            <>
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
                  <span>向量索引</span>
                </div>
                <div className="archive-ai-stat">
                  <strong>{counts?.unindexed ?? 0}</strong>
                  <span>待索引</span>
                </div>
                <div className="archive-ai-stat">
                  <strong>{counts?.failed ?? 0}</strong>
                  <span>失败</span>
                </div>
              </div>

              {st?.running && (
                <div className="archive-ai-progress-box">
                  <div className="archive-ai-progress-head">
                    <span>
                      {st.paused ? '已暂停' : '运行中'} · {st.mode} · {st.processed}/{st.total} ({pct}%)
                    </span>
                    <div className="archive-ai-progress-btns">
                      {st.paused ? (
                        <button
                          type="button"
                          className="archive-ai-mini-btn"
                          onClick={() => void ai.control('resume')}
                        >
                          <PlayIcon size={12} />
                          继续
                        </button>
                      ) : (
                        <button
                          type="button"
                          className="archive-ai-mini-btn"
                          onClick={() => void ai.control('pause')}
                        >
                          <PauseIcon size={12} />
                          暂停
                        </button>
                      )}
                      <button
                        type="button"
                        className="archive-ai-mini-btn"
                        onClick={() => void ai.control('cancel')}
                      >
                        <XIcon size={12} />
                        取消
                      </button>
                    </div>
                  </div>
                  <div className="archive-ai-progress-bar">
                    <div style={{ width: `${pct}%` }} />
                  </div>
                  <div className="archive-ai-progress-meta">
                    成功 {st.succeeded} · 跳过 {st.skipped} · 失败 {st.failed}
                    {st.currentEntryTitle ? ` · 当前：${st.currentEntryTitle}` : ''}
                  </div>
                </div>
              )}

              <div className="archive-ai-launch-grid">
                <button
                  type="button"
                  disabled={Boolean(st?.running) || ai.busy}
                  onClick={() => void handleStart('light')}
                >
                  <strong>轻量全量索引 (L1)</strong>
                  <span>复用缩略图快速生成一句话描述、OCR 与基础标签</span>
                </button>
                <button
                  type="button"
                  disabled={Boolean(st?.running) || ai.busy}
                  onClick={() => void handleStart('full')}
                >
                  <strong>深度精标 (L2)</strong>
                  <span>精细画面描述、完整 OCR 与结构化分类（自动覆盖 L1 标签）</span>
                </button>
                <button
                  type="button"
                  disabled={Boolean(st?.running) || ai.busy}
                  onClick={() => void handleStart('both')}
                >
                  <strong>双层全量索引</strong>
                  <span>先 L1 快速铺底再 L2 精标并同步建立向量索引</span>
                </button>
                <button
                  type="button"
                  disabled={Boolean(st?.running) || ai.busy}
                  onClick={() => void handleStart('reembed')}
                >
                  <strong>仅重建向量索引</strong>
                  <span>根据已有描述、OCR 与标签刷新语义搜索向量</span>
                </button>
              </div>

              <div className="archive-ai-rollback-box">
                <div className="archive-ai-label-row">
                  <span className="archive-ai-label">自动写入回滚（保留人工标签）</span>
                  <div className="archive-ai-progress-btns">
                    <button
                      type="button"
                      className="archive-ai-mini-btn"
                      onClick={() => void ai.rollback({ source: 'ai_l1' })}
                    >
                      <RotateCcwIcon size={12} />
                      撤销全部 L1
                    </button>
                    <button
                      type="button"
                      className="archive-ai-mini-btn"
                      onClick={() => void ai.rollback({ source: 'ai_l2' })}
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
                          {r.source} · {r.count} 项写入 · {r.createdAt.slice(0, 19).replace('T', ' ')}
                        </span>
                        <button
                          type="button"
                          className="archive-ai-mini-btn"
                          onClick={() => void ai.rollback({ runId: r.runId })}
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
            </>
          )}

          {tab === 'config' && (
            <div className="archive-ai-form">
              <div className="archive-ai-lm-status">
                <div>
                  <strong>LM Studio 状态：</strong>
                  <span>
                    {ai.probe?.serverReachable
                      ? `服务在线（${ai.probe.models.length} 个模型）`
                      : ai.probe?.lmstudioInstalled
                        ? '已安装，服务未启动'
                        : '未检测到安装'}
                  </span>
                </div>
                <div className="archive-ai-progress-btns">
                  <button
                    type="button"
                    className="archive-ai-mini-btn"
                    disabled={ai.busy}
                    onClick={() => void handleProbe(false)}
                  >
                    <RotateCwIcon size={12} />
                    探测模型
                  </button>
                  <button
                    type="button"
                    className="archive-ai-mini-btn"
                    disabled={ai.busy}
                    onClick={() => void handleProbe(true)}
                  >
                    <PlayIcon size={12} />
                    启动并探测
                  </button>
                  <button
                    type="button"
                    className="archive-ai-mini-btn"
                    onClick={openAppManager}
                  >
                    应用与工具管理
                  </button>
                </div>
              </div>

              <label>
                <span>OpenAI 兼容服务地址</span>
                <input
                  value={draft.endpoint}
                  onChange={(e) => setDraft({ ...draft, endpoint: e.target.value })}
                  placeholder="http://127.0.0.1:1234/v1"
                />
              </label>

              <label>
                <span>L1 轻量视觉模型</span>
                <input
                  list="ai-vision-models"
                  value={draft.lightVisionModel}
                  onChange={(e) => setDraft({ ...draft, lightVisionModel: e.target.value })}
                  placeholder="例如 qwen2.5-vl-3b-instruct"
                />
              </label>

              <label>
                <span>L2 深度视觉模型</span>
                <input
                  list="ai-vision-models"
                  value={draft.fullVisionModel}
                  onChange={(e) => setDraft({ ...draft, fullVisionModel: e.target.value })}
                  placeholder="例如 qwen2.5-vl-7b-instruct"
                />
              </label>

              <label>
                <span>Embedding 向量模型（用于语义搜图与找相似）</span>
                <input
                  list="ai-embed-models"
                  value={draft.embeddingModel}
                  onChange={(e) => setDraft({ ...draft, embeddingModel: e.target.value })}
                  placeholder="例如 text-embedding-bge-m3 / nomic-embed-text"
                />
              </label>

              <datalist id="ai-vision-models">
                {(ai.probe?.models ?? []).map((m) => (
                  <option key={m} value={m} />
                ))}
              </datalist>
              <datalist id="ai-embed-models">
                {(ai.probe?.embeddingCandidates?.length
                  ? ai.probe.embeddingCandidates
                  : ai.probe?.models ?? []
                ).map((m) => (
                  <option key={m} value={m} />
                ))}
              </datalist>

              <div className="archive-ai-row-2">
                <label>
                  <span>并发数 (1-8)</span>
                  <input
                    type="number"
                    min={1}
                    max={8}
                    value={draft.concurrency}
                    onChange={(e) =>
                      setDraft({ ...draft, concurrency: Number(e.target.value) || 2 })
                    }
                  />
                </label>
                <label>
                  <span>每项分析的标签上限 (1–30)</span>
                  <input
                    type="number"
                    min={1}
                    max={30}
                    value={draft.maxTagsPerEntry}
                    onChange={(e) => setDraft({
                      ...draft,
                      maxTagsPerEntry: Math.min(30, Math.max(1, Math.trunc(Number(e.target.value)))),
                    })}
                  />
                </label>
                <label>
                  <span>最低置信度 ({Math.round(draft.minConfidence * 100)}%)</span>
                  <input
                    type="number"
                    min={0.1}
                    max={0.99}
                    step={0.05}
                    value={draft.minConfidence}
                    onChange={(e) =>
                      setDraft({ ...draft, minConfidence: Number(e.target.value) || 0.65 })
                    }
                  />
                </label>
              </div>

              <div className="archive-ai-checks">
                <label>
                  <input
                    type="checkbox"
                    checked={draft.autoStartLmStudio}
                    onChange={(e) => setDraft({ ...draft, autoStartLmStudio: e.target.checked })}
                  />
                  索引时自动启动 LM Studio
                </label>
                <label>
                  <input
                    type="checkbox"
                    checked={draft.autoWriteTags}
                    onChange={(e) => setDraft({ ...draft, autoWriteTags: e.target.checked })}
                  />
                  自动写入标签
                </label>
                <label>
                  <input
                    type="checkbox"
                    checked={draft.autoWriteCategory}
                    onChange={(e) => setDraft({ ...draft, autoWriteCategory: e.target.checked })}
                  />
                  自动写入分类
                </label>
                <label>
                  <input
                    type="checkbox"
                    checked={draft.autoWriteFolders}
                    onChange={(e) => setDraft({ ...draft, autoWriteFolders: e.target.checked })}
                  />
                  自动归入匹配文件夹
                </label>
                <label>
                  <input
                    type="checkbox"
                    checked={draft.allowNewTags}
                    onChange={(e) => setDraft({ ...draft, allowNewTags: e.target.checked })}
                  />
                  允许补充新标签（每次分析最多 2 个）
                </label>
              </div>

              <div className="archive-ai-save-row">
                <button
                  type="button"
                  className="archive-primary-btn"
                  disabled={ai.busy}
                  onClick={() => void handleSave()}
                >
                  <SaveIcon size={14} />
                  保存配置
                </button>
              </div>
            </div>
          )}

          {(notice || ai.error) && (
            <div className="archive-ai-notice">{notice ?? ai.error}</div>
          )}
        </div>
      </div>
    </div>
  );
}
