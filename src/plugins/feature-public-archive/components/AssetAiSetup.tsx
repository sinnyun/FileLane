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
      <div className="ai-assist-kicker">
        <SparklesIcon size={15} /> 首次使用
      </div>
      <h2>开启 AI 智能资产库</h2>
      <p className="ai-assist-intro">让素材按画面内容被找到，不必先手动打标签。</p>
      <div className="ai-assist-benefits">
        {(
          [
            [SearchIcon, '智能搜索', '用描述找素材，例如「蓝色科技感海报」。'],
            [ImageIcon, '以图搜图', '用参考图找相似画面，需要图像向量模型。'],
            [ListChecksIcon, '智能整理', '提取内容和文字，由你决定是否采纳建议。'],
          ] as const
        ).map(([Icon, title, detail]) => (
          <div key={title}>
            <Icon size={18} />
            <div>
              <strong>{title}</strong>
              <p>{detail}</p>
            </div>
          </div>
        ))}
      </div>
      {probe || failure ? (
        <div className="ai-assist-detection" role="status">
          <strong>
            {failure || !probe?.serverReachable
              ? '本地服务尚未连接'
              : suggested
                ? '可使用的本地模型'
                : probe.models.length
                  ? '发现模型，但未确认所需能力'
                  : '服务已连接，尚无可用模型'}
          </strong>
          {probe?.serverReachable && suggested && r ? (
            <>
              <ul>
                {(
                  [
                    [r.vision, '内容识别'],
                    [r.text, '语义搜索'],
                    [r.image, '以图搜图'],
                  ] as const
                )
                  .filter(([model]) => !!model)
                  .map(([model, label]) => (
                    <li key={label}>
                      <span>{label}</span>
                      <code>{model}</code>
                    </li>
                  ))}
              </ul>
              <p>根据服务报告的能力推荐。采用配置不会开始索引，也不会开启自动整理。</p>
            </>
          ) : (
            <p>
              {failure || !probe?.serverReachable
                ? '打开 LM Studio 的本地服务并加载模型，然后重新检测。也可以手动配置已有服务。'
                : '在 LM Studio 加载支持视觉或向量的模型后重新检测；未报告能力的模型可手动选择。'}
            </p>
          )}
        </div>
      ) : null}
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
          ? '只探测本机服务，不上传素材。未配置 AI 也可以按文件名和标签搜索。'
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
    </section>
  );
}
