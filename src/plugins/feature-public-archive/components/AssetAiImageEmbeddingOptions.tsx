import type { AssetAiConfig } from '@shared/protocol';

/** Model adapters do not change the behavior of existing data-URL providers. */
export function AssetAiImageEmbeddingOptions({
  config,
  disabled,
  onChange,
}: {
  config: AssetAiConfig;
  disabled?: boolean;
  onChange: (patch: Pick<AssetAiConfig, 'imageEmbeddingProtocol' | 'imageQueryPrefix'>) => void;
}) {
  return (
    <div className="archive-ai-row-2">
      <label>
        <span>图片向量接口格式</span>
        <select
          aria-label="图片向量接口格式"
          value={config.imageEmbeddingProtocol ?? 'data-url'}
          onChange={(event) => onChange({ imageEmbeddingProtocol: event.target.value === 'openai-content' ? 'openai-content' : 'data-url' })}
          disabled={disabled}
        >
          <option value="data-url">兼容数据 URL（现有）</option>
          <option value="openai-content">OpenAI 多模态内容（llama.cpp）</option>
        </select>
        <small>与模型服务的输入格式一致。切换格式后，需要按需重建图片向量。</small>
      </label>
      <label>
        <span>图文检索提示前缀</span>
        <input
          type="text"
          aria-label="图文检索提示前缀"
          value={config.imageQueryPrefix ?? ''}
          onChange={(event) => onChange({ imageQueryPrefix: event.target.value })}
          disabled={disabled}
          placeholder="可留空"
        />
        <small>仅作用于文字找图片。部分模型要求特定前缀，例如「task: search result | query: 」。</small>
      </label>
    </div>
  );
}
