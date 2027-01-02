import type { Dispatch, SetStateAction } from 'react';
import { PlayIcon, RotateCwIcon, SaveIcon, SettingsIcon, SlidersIcon } from '@shared/icons';
import type { AssetAiConfig } from '@shared/protocol';
import { isRemoteAiEndpoint, type AssetAiController } from '../logic/aiClient';
import {
  isLoopbackService,
  keepServiceKey,
  organizeModeChoices,
  organizeModeInfo,
  validModelService,
} from '../logic/aiAssistant';
import { AssetAiImageEmbeddingOptions } from './AssetAiImageEmbeddingOptions';

export function AssetAiSettings({
  ai,
  draft,
  setDraft,
  handleProbe,
  openAppManager,
  handleSave,
}: {
  ai: AssetAiController;
  draft: AssetAiConfig;
  setDraft: Dispatch<SetStateAction<AssetAiConfig>>;
  handleProbe: (launch: boolean) => Promise<void>;
  openAppManager: () => void;
  handleSave: () => Promise<unknown>;
}) {
  const [, , modeDesc] = organizeModeInfo(draft.organizeMode);
  const hasCustomImageService = Boolean(
    draft.imageEndpoint?.trim() ||
      (draft.imageEmbeddingProtocol && draft.imageEmbeddingProtocol !== 'data-url') ||
      draft.imageQueryPrefix?.trim() ||
      draft.imageTextSearch,
  );
  const dirty = ai.config ? JSON.stringify(ai.config) !== JSON.stringify(draft) : false;

  return (
    <div className="archive-ai-form ai-settings-form">
      <div className="archive-ai-lm-status">
        <div className="ai-settings-conn-info">
          <div>
            <strong>服务连接</strong>
            <span>
              {!ai.probe
                ? '尚未检测'
                : ai.probe.serverReachable
                  ? `服务在线（${ai.probe.models.length} 个模型）`
                  : ai.probe?.lmstudioInstalled
                    ? '已安装，服务未启动'
                    : '未连接'}
            </span>
          </div>
          <small>
            推荐使用本地 LM Studio，素材不离开本机；也可以填写兼容 OpenAI 接口的远程服务地址。
          </small>
        </div>
        <div className="archive-ai-progress-btns">
          <button
            type="button"
            className="archive-ai-mini-btn"
            disabled={ai.busy || !ai.isDesktop || !ai.vaultId || !validModelService(draft.endpoint)}
            onClick={() => void handleProbe(false)}
          >
            <RotateCwIcon size={12} />
            探测模型
          </button>
          <button
            type="button"
            className="archive-ai-mini-btn"
            disabled={ai.busy || !ai.vaultId || !ai.isDesktop || !isLoopbackService(draft.endpoint)}
            onClick={() => void handleProbe(true)}
          >
            <PlayIcon size={12} />
            启动并探测
          </button>
          <button type="button" className="archive-ai-mini-btn" onClick={openAppManager}>
            应用与工具管理
          </button>
        </div>
      </div>

      <section className="ai-settings-card" aria-label="基础服务与模型">
        <h3>1. 服务地址与核心模型</h3>
        <p className="ai-assist-footnote">
          只需填写你需要的能力对应的模型，未填写的模型不会影响其他功能。探测后可从输入框下拉选择。
        </p>
        <div className="archive-ai-row-2">
          <label>
            <span>OpenAI 兼容服务地址</span>
            <input
              value={draft.endpoint}
              onChange={(e) =>
                setDraft({
                  ...draft,
                  endpoint: e.target.value,
                  apiKey: keepServiceKey(draft.endpoint, e.target.value, draft.apiKey),
                })
              }
              placeholder="http://127.0.0.1:1234/v1"
            />
          </label>
          <label>
            <span>服务密钥（可选）</span>
            <input
              type="password"
              autoComplete="off"
              placeholder="本地服务通常留空"
              value={draft.apiKey}
              onChange={(e) => setDraft({ ...draft, apiKey: e.target.value })}
            />
          </label>
        </div>
        {(isRemoteAiEndpoint(draft.endpoint) || isRemoteAiEndpoint(draft.imageEndpoint)) && (
          <p className="archive-ai-notice" role="note">
            远程服务可能接收资产图像、文字和标签。请确认服务可信后保存。
          </p>
        )}

        <label>
          <span>快速识别（L1 视觉模型）</span>
          <input
            list="ai-vision-models"
            value={draft.lightVisionModel}
            onChange={(e) => setDraft({ ...draft, lightVisionModel: e.target.value })}
            placeholder="例如 qwen2.5-vl-3b-instruct"
          />
          <small>日常看图生成描述、提取图中文字和推荐标签，速度较快（建议优先填写）。</small>
        </label>

        <label>
          <span>语义搜索（文本向量模型）</span>
          <input
            list="ai-embed-models"
            value={draft.embeddingModel}
            onChange={(e) => setDraft({ ...draft, embeddingModel: e.target.value })}
            placeholder="例如 text-embedding-bge-m3 / nomic-embed-text"
          />
          <small>让搜索框听懂自然语言描述，例如「暖色调木质客厅」（建议填写）。</small>
        </label>

        <label>
          <span>以图搜图（图像向量模型，需支持图片输入）</span>
          <input
            list={
              !draft.imageEndpoint || draft.imageEndpoint === draft.endpoint
                ? 'ai-image-models'
                : undefined
            }
            value={draft.imageModel}
            onChange={(e) => setDraft({ ...draft, imageModel: e.target.value })}
            placeholder="支持图片输入的 embedding 模型（可选）"
          />
          <small>用参考图或选中素材找相似画面；不填也能正常使用文字搜索。</small>
        </label>

        <label>
          <span>深度分析（L2 视觉模型）</span>
          <input
            list="ai-vision-models"
            value={draft.fullVisionModel}
            onChange={(e) => setDraft({ ...draft, fullVisionModel: e.target.value })}
            placeholder="例如 qwen2.5-vl-7b-instruct（可选）"
          />
          <small>可选；用于对高评分或重点素材做更细致的构图、风格与材质分析。</small>
        </label>
      </section>

      <section className="ai-settings-card" aria-label="整理与日常运行">
        <h3>2. 整理方式与运行偏好</h3>
        <div className="archive-ai-row-2">
          <label>
            <span>整理方式</span>
            <select
              value={draft.organizeMode}
              onChange={(e) =>
                setDraft({
                  ...draft,
                  organizeMode: e.target.value as AssetAiConfig['organizeMode'],
                })
              }
            >
              {organizeModeChoices.map(([id, label]) => (
                <option key={id} value={id}>
                  {label}
                </option>
              ))}
            </select>
          </label>
          <label>
            <span>资源使用</span>
            <select
              value={draft.resourceMode}
              onChange={(e) =>
                setDraft({
                  ...draft,
                  resourceMode: e.target.value as AssetAiConfig['resourceMode'],
                })
              }
            >
              <option value="eco">节能</option>
              <option value="balanced">均衡</option>
              <option value="fast">高速</option>
              <option value="idle">空闲时处理</option>
            </select>
          </label>
        </div>
        <p className="ai-assist-footnote">{modeDesc}</p>

        <div className="archive-ai-checks">
          <label>
            <input
              type="checkbox"
              checked={draft.autoIndex}
              onChange={(e) => setDraft({ ...draft, autoIndex: e.target.checked })}
            />
            仅为当前库自动补齐索引（切换授权会停用原库）
          </label>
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
              checked={draft.organizeMode === 'review' && draft.allowNewTags}
              disabled={draft.organizeMode !== 'review'}
              onChange={(e) => setDraft({ ...draft, allowNewTags: e.target.checked })}
            />
            人工审核时允许建议新标签（每项最多 2 个）
          </label>
        </div>

        <div
          className="ai-settings-subchecks"
          data-inactive={draft.organizeMode !== 'auto'}
        >
          <span className="ai-settings-subchecks-label">仅在「自动整理」模式下生效：</span>
          <div className="archive-ai-checks">
            <label>
              <input
                type="checkbox"
                checked={draft.autoWriteTags}
                disabled={draft.organizeMode !== 'auto'}
                onChange={(e) => setDraft({ ...draft, autoWriteTags: e.target.checked })}
              />
              自动写入已有标签
            </label>
            <label>
              <input
                type="checkbox"
                checked={draft.autoWriteCategory}
                disabled={draft.organizeMode !== 'auto'}
                onChange={(e) => setDraft({ ...draft, autoWriteCategory: e.target.checked })}
              />
              自动归入已有分组
            </label>
            <label>
              <input
                type="checkbox"
                checked={draft.autoWriteFolders}
                disabled={draft.organizeMode !== 'auto'}
                onChange={(e) => setDraft({ ...draft, autoWriteFolders: e.target.checked })}
              />
              自动归入匹配文件夹
            </label>
          </div>
        </div>
      </section>

      <details className="ai-settings-advanced" open={hasCustomImageService}>
        <summary>
          <SettingsIcon size={14} />
          独立图片向量服务与图文对齐（进阶）
        </summary>
        <div className="ai-assist-details-body">
          <p className="ai-assist-footnote">
            仅当你单独部署了图片向量服务（如本机 llama.cpp / EmbeddingGemma 2）时需要修改；留空则自动复用上面的主服务地址。
          </p>
          <div className="archive-ai-row-2">
            <label>
              <span>图片向量服务地址（留空使用上述地址）</span>
              <input
                value={draft.imageEndpoint}
                onChange={(e) =>
                  setDraft({
                    ...draft,
                    imageEndpoint: e.target.value,
                    imageApiKey: keepServiceKey(draft.imageEndpoint, e.target.value, draft.imageApiKey),
                  })
                }
                placeholder="例如 http://127.0.0.1:1235/v1"
              />
            </label>
            <label>
              <span>图片向量服务密钥（可选）</span>
              <input
                type="password"
                autoComplete="off"
                value={draft.imageApiKey}
                onChange={(e) => setDraft({ ...draft, imageApiKey: e.target.value })}
              />
            </label>
          </div>
          <AssetAiImageEmbeddingOptions
            config={draft}
            disabled={ai.busy || !!ai.status?.running}
            onChange={(patch) => setDraft((current) => ({ ...current, ...patch }))}
          />
          <div className="archive-ai-checks">
            <label>
              <input
                type="checkbox"
                checked={draft.imageTextSearch}
                onChange={(e) => setDraft({ ...draft, imageTextSearch: e.target.checked })}
              />
              用图片模型理解搜索词（需支持图文对齐）
            </label>
          </div>
        </div>
      </details>

      <details className="ai-settings-advanced">
        <summary>
          <SlidersIcon size={14} />
          性能、识别细节与重排参数（进阶）
        </summary>
        <div className="ai-assist-details-body">
          <p className="ai-assist-footnote">
            默认值已适配大多数本地设备，仅在需要微调速度、标签置信度或启用本机重排模型时调整。
          </p>
          <div className="archive-ai-row-2">
            <label>
              <span>并发数 (1–8)</span>
              <input
                type="number"
                min={1}
                max={8}
                value={draft.concurrency}
                onChange={(e) => setDraft({ ...draft, concurrency: Number(e.target.value) || 2 })}
              />
            </label>
            <label>
              <span>每项分析的标签上限 (1–30)</span>
              <input
                type="number"
                min={1}
                max={30}
                value={draft.maxTagsPerEntry}
                onChange={(e) =>
                  setDraft({
                    ...draft,
                    maxTagsPerEntry: Math.min(30, Math.max(1, Math.trunc(Number(e.target.value)))),
                  })
                }
              />
            </label>
            <label>
              <span>标签最低置信度 ({Math.round(draft.minConfidence * 100)}%)</span>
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

          <div className="archive-ai-row-2">
            {(
              [
                ['lightThumbSize', '快速识别输入尺寸'],
                ['fullThumbSize', '深度分析输入尺寸'],
              ] as const
            ).map(([key, label]) => (
              <label key={key}>
                <span>{label}（px）</span>
                <input
                  type="number"
                  min={256}
                  max={1024}
                  value={draft[key]}
                  onChange={(e) => setDraft({ ...draft, [key]: Number(e.target.value) })}
                />
              </label>
            ))}
          </div>

          <div className="archive-ai-checks">
            <label>
              <input
                type="checkbox"
                checked={draft.deepFavorites}
                onChange={(e) => setDraft({ ...draft, deepFavorites: e.target.checked })}
              />
              高评分资产（4 星及以上）自动深度精标
            </label>
            <label>
              <input
                type="checkbox"
                checked={draft.ocrDetail}
                onChange={(e) => setDraft({ ...draft, ocrDetail: e.target.checked })}
              />
              详细 OCR
            </label>
            <label>
              <input
                type="checkbox"
                checked={draft.compactText}
                onChange={(e) => setDraft({ ...draft, compactText: e.target.checked })}
              />
              用精简描述生成文字向量，图片文字仍可按关键词搜索。切换后需更新语义索引。
            </label>
          </div>

          <label>
            <span>本机重排模型（可选）</span>
            <input
              type="text"
              value={draft.rerankModel}
              placeholder="文字服务需支持 /rerank"
              onChange={(e) => setDraft({ ...draft, rerankModel: e.target.value.trim() })}
            />
          </label>
        </div>
      </details>

      {(
        [
          ['ai-vision-models', ai.probe?.visionCandidates],
          ['ai-embed-models', ai.probe?.embeddingCandidates],
          ['ai-image-models', ai.probe?.imageEmbeddingCandidates],
        ] as const
      ).map(([id, known]) => (
        <datalist key={id} id={id}>
          {[...new Set([...(known ?? []), ...(ai.probe?.models ?? [])])].map((name) => (
            <option key={name} value={name}>
              {known?.includes(name) ? '服务报告支持' : '需自行确认能力'}
            </option>
          ))}
        </datalist>
      ))}

      <p className="archive-ai-muted">
        只匹配库中已有的分组和文件夹。整理方式仅影响后续识别，已有结果可通过重标更新。自动索引仅在授权库打开时运行。
      </p>

      <div className="archive-ai-save-row ai-settings-save-bar">
        {dirty && <span className="ai-settings-dirty">有未保存的更改</span>}
        <button
          type="button"
          className="ai-assist-cta"
          disabled={ai.busy || !ai.isDesktop || !ai.vaultId}
          onClick={() => void handleSave()}
        >
          <SaveIcon size={14} />
          保存配置
        </button>
      </div>
    </div>
  );
}
