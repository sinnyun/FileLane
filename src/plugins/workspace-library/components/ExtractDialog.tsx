import { EyeIcon, FileTextIcon, MinusIcon, SparklesIcon, UndoIcon } from '@shared/icons';
import { useContext, useState } from 'react';
import { Host } from './host';
import { sample, snippets } from '../logic/sample';
import { defaults, type useLibrary } from '../logic/store';
import type { Project } from '../types';
export function ExtractDialog({
  store,
  targets,
  close,
}: {
  store: ReturnType<typeof useLibrary>;
  targets: Project[];
  close: () => void;
}) {
  const kernel = useContext(Host)!;
  const { config, configure } = store;
  const [inputs, setInputs] = useState(() => targets.map((p) => sample(p)));
  const [loading, setLoading] = useState(false),
    [message, setMessage] = useState('');
  async function include() {
    setLoading(true);
    try {
      const samples: string[] = [];
      for (const p of targets) samples.push(sample(p, await snippets(p, kernel)));
      setInputs(samples);
      setMessage('已加入可读取的说明文本，请检查发送内容。');
    } catch (e) {
      setMessage(String(e));
    } finally {
      setLoading(false);
    }
  }
  return (
    <>
      <label>
        兼容 Chat Completions 的完整接口地址
        <input
          value={config.endpoint}
          onChange={(e) => {
            store.setSecret('');
            configure({ ...config, endpoint: e.target.value });
          }}
        />
      </label>
      <label>
        模型
        <input
          value={config.model}
          onChange={(e) => configure({ ...config, model: e.target.value })}
        />
      </label>
      <label>
        密钥（仅本次会话）
        <input
          type="password"
          value={store.secret}
          onChange={(e) => store.setSecret(e.target.value)}
        />
      </label>
      <label>
        系统指令
        <textarea
          value={config.prompt}
          onChange={(e) => configure({ ...config, prompt: e.target.value })}
        />
      </label>
      <label>
        附加要求
        <input
          value={config.extra ?? ''}
          onChange={(e) => configure({ ...config, extra: e.target.value })}
        />
      </label>
      <button onClick={() => configure({ ...config, prompt: defaults.prompt, extra: '' })}>
        <UndoIcon size={14} aria-hidden="true" className="lib-action-glyph" /> 恢复默认指令
      </button>
      <p>
        默认发送项目名、文件统计、目录采样和封面候选路径。可选加入每个项目最多两份说明文档的文本，共
        2000 字。
      </p>
      <div className="lib-row">
        <button disabled={loading} onClick={() => void include()}>
          <FileTextIcon size={14} aria-hidden="true" className="lib-action-glyph" /> 加入说明文本
        </button>
        <button
          disabled={loading}
          onClick={() => {
            setInputs(targets.map((p) => sample(p)));
            setMessage('');
          }}
        >
          <MinusIcon size={14} aria-hidden="true" className="lib-action-glyph" /> 移除说明文本
        </button>
      </div>
      <small>{message}</small>
      {targets.map((item, i) => (
        <details key={item.path}>
          <summary><EyeIcon size={14} aria-hidden="true" className="lib-action-glyph" /> {item.name} · 查看采样</summary>
          <pre>{inputs[i]}</pre>
        </details>
      ))}
      <button
        className="primary"
        disabled={loading || store.busy || !config.endpoint || !config.model || !targets.length}
        onClick={() => {
          close();
          void store.extract(targets, inputs);
        }}
      >
        <SparklesIcon size={14} aria-hidden="true" className="lib-action-glyph" /> 发送并提取 {targets.length} 个项目
      </button>
    </>
  );
}
