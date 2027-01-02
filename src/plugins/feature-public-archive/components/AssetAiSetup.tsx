import { useEffect, useRef, useState } from 'react';
import {
  CheckIcon,
  ImageIcon,
  ListChecksIcon,
  RotateCwIcon,
  SearchIcon,
  SettingsIcon,
  SparklesIcon,
} from '@shared/icons';
import type { AssetAiConfig, AssetAiProbeResponse } from '@shared/protocol';
import type { AssetAiController } from '../logic/aiClient';
import { isLoopbackService, LOCAL_MODEL_SERVICE, modelRecommendation } from '../logic/aiAssistant';

type Props = {
  ai: AssetAiController;
  manual: () => void;
  skip: () => void;
  tools: () => void;
  save: (cfg: AssetAiConfig) => Promise<boolean>;
};
export function AssetAiSetup({ ai, manual, skip, tools, save }: Props) {
  const [probe, setProbe] = useState<AssetAiProbeResponse | null>(null);
  const [working, setWorking] = useState(false);
  const [failure, setFailure] = useState('');
  const active = useRef(true);
  useEffect(() => {
    active.current = true;
    return () => {
      active.current = false;
    };
  }, []);
  const endpoint = isLoopbackService(ai.config.endpoint) ? ai.config.endpoint : LOCAL_MODEL_SERVICE;
  const sameService = endpoint === ai.config.endpoint;
  const disabled = ai.busy || working || !ai.isDesktop;
  const detect = async (launch = false) => {
    if (disabled) return;
    setWorking(true);
    setProbe(null);
    setFailure('');
    try {
      const next = await ai.probeLmStudio(launch, {
        endpoint,
        apiKey: sameService ? ai.config.apiKey : '',
      });
      if (active.current) setProbe(next);
    } catch (error) {
      if (active.current) setFailure(String(error));
    } finally {
      if (active.current) setWorking(false);
    }
  };
  const r = probe && modelRecommendation(probe);
  const suggested = !!(r?.text || r?.vision || r?.image);
  const apply = async () => {
    if (!r || !suggested || disabled) return;
    await save({
      ...ai.config,
      endpoint,
      apiKey: sameService ? ai.config.apiKey : '',
      lightVisionModel: r.vision,
      fullVisionModel: r.vision,
      embeddingModel: r.text,
      imageModel: r.image,
      imageEndpoint: '',
      imageApiKey: '',
      imageTextSearch: false,
      autoIndex: false,
      autoIndexVaultId: null,
    });
  };
  return (
    <section className="ai-assist-setup" aria-label="首次配置">
      <div className="ai-assist-setup-head">
        <div className="ai-assist-kicker">
          <SparklesIcon size={14} /> 首次使用 · 3 步开启
        </div>
        <h2>开启 AI 智能资产库</h2>
        <p className="ai-assist-intro">
          不用先手动打标签，就能按画面内容、相似参考图和图片里的文字快速找到素材。
        </p>
      </div>

      <ol className="ai-assist-steps" aria-label="上手步骤">
        <li data-state={suggested ? 'done' : 'active'}>
          <span className="ai-assist-step-num">1</span>
          <div>
            <strong>连接本地 AI 服务</strong>
            <span>检测本机 LM Studio 或手动填写模型地址</span>
          </div>
        </li>
        <li data-state={suggested ? 'active' : 'pending'}>
          <span className="ai-assist-step-num">2</span>
          <div>
            <strong>为素材建立索引</strong>
            <span>在后台识别素材内容，不改动原始文件</span>
          </div>
        </li>
        <li data-state="pending">
          <span className="ai-assist-step-num">3</span>
          <div>
            <strong>开始智能搜图与整理</strong>
            <span>直接搜画面、以图搜图，按需审核标签建议</span>
          </div>
        </li>
      </ol>

      <div className="ai-assist-benefits">
        {(
          [
            [SearchIcon, '用描述搜画面', '直接搜「蓝色极简海报」或图中文字，不必记住文件名。'],
            [ImageIcon, '以图搜图找相似', '拖入参考图或选中已有素材，快速找相似画面与构图。'],
            [ListChecksIcon, '辅助整理不乱改', '默认仅用于搜索；想自动打标签时再切到审核模式，逐条确认。'],
          ] as const
        ).map(([Icon, title, detail]) => (
          <div key={title}>
            <span className="ai-assist-icon-badge" aria-hidden="true">
              <Icon size={16} />
            </span>
            <div>
              <strong>{title}</strong>
              <p>{detail}</p>
            </div>
          </div>
        ))}
      </div>

      {probe || failure ? (
        <div
          className="ai-assist-detection"
          data-tone={failure || !probe?.serverReachable ? 'warn' : suggested ? 'ready' : 'info'}
          role="status"
        >
          <strong>
            {failure || !probe?.serverReachable
              ? '本地服务尚未连接'
              : suggested
                ? '已检测到可用的本地模型'
                : probe.models.length
                  ? '发现模型，但未确认所需能力'
                  : '服务已连接，尚无可用模型'}
          </strong>
          {probe?.serverReachable && suggested && r ? (
            <>
              <ul>
                {(
                  [
                    [r.vision, '内容识别与读字', '看懂画面内容与图中文字'],
                    [r.text, '语义搜索', '支持用大白话描述搜素材'],
                    [r.image, '以图搜图', '支持参考图找相似画面'],
                  ] as const
                )
                  .filter(([model]) => !!model)
                  .map(([model, label, desc]) => (
                    <li key={label}>
                      <span className="ai-assist-model-role">
                        <strong>{label}</strong>
                        <small>{desc}</small>
                      </span>
                      <code>{model}</code>
                    </li>
                  ))}
              </ul>
              <p>
                根据服务报告的能力推荐。点击「采用推荐配置」只会保存设置，不会立即开始索引或自动改标签。
              </p>
            </>
          ) : failure || !probe?.serverReachable ? (
            <div className="ai-assist-help-list">
              <p>
                {failure
                  ? failure
                  : '本地 AI 由你电脑上的 LM Studio 等工具提供，素材不会上传到外部服务器。按以下步骤连接：'}
              </p>
              <ol>
                <li>打开 LM Studio，启动本地服务（Local Server，默认端口 1234）。</li>
                <li>加载至少一个视觉模型（如 Qwen2.5-VL）或向量模型（如 bge-m3）。</li>
                <li>点击下方「重新检测」；如果使用其他地址或远程服务，点「手动配置模型」。</li>
              </ol>
            </div>
          ) : (
            <p>
              请在 LM Studio 中加载支持视觉识别或向量生成的模型后再检测；若模型未上报能力，也可点击下方「手动配置模型」直接指定。
            </p>
          )}
        </div>
      ) : null}

      <div className="ai-assist-setup-footer">
        <div className="ai-assist-action-row">
          {suggested ? (
            <button
              type="button"
              className="ai-assist-cta"
              disabled={disabled}
              onClick={() => void apply()}
            >
              <CheckIcon size={15} />
              采用推荐配置
            </button>
          ) : null}
          <button
            type="button"
            className={suggested ? 'archive-ai-mini-btn' : 'ai-assist-cta'}
            disabled={disabled}
            onClick={() => void detect()}
          >
            <RotateCwIcon size={15} />
            {working ? '正在检测…' : probe || failure ? '重新检测' : '自动检测本地 AI'}
          </button>
          {probe &&
            !probe.serverReachable &&
            (probe.lmstudioInstalled ? (
              <button
                type="button"
                className="archive-ai-mini-btn"
                disabled={disabled}
                onClick={() => void detect(true)}
              >
                启动 LM Studio 并检测
              </button>
            ) : (
              <button type="button" className="archive-ai-mini-btn" onClick={tools}>
                应用与工具管理
              </button>
            ))}
        </div>
        <p className="ai-assist-footnote">
          {ai.isDesktop
            ? '只探测本机服务，不上传素材。未配置 AI 也可以正常按文件名、标签和颜色搜索。'
            : '本地模型连接需要在 FileLane 桌面端使用。'}
        </p>
        <div className="ai-assist-action-row">
          <button type="button" className="ai-assist-link" onClick={manual}>
            <SettingsIcon size={14} />
            手动配置模型
          </button>
          <button type="button" className="ai-assist-link" onClick={skip}>
            暂时跳过
          </button>
        </div>
      </div>
    </section>
  );
}
