import { useEffect, useRef, useState } from 'react';
import type { Context } from 'cordis';
import { IPC_COMMANDS, type AssetAiConfig } from '@shared/protocol';
import { isLoopbackService } from '../logic/aiAssistant';

type Mode = 'keyword' | 'hybrid' | 'semantic';
type QueryResult = {
  id: string;
  query: string;
  latencyMs: number;
  rankedIds: string[];
  notice?: string;
};

export function evaluationQueries(input: string) {
  const ids = new Set<string>();
  const queries = input
    .split(/\r?\n/)
    .filter((s) => s.trim())
    .map((line) => {
      const tab = line.indexOf('\t');
      const id = (tab < 0 ? line : line.slice(0, tab)).trim();
      const query = line.slice(tab + 1).trim();
      if (!id || !query || ids.has(id) || query.length > 256)
        throw new Error('请检查查询和编号。编号需唯一，每条查询限 256 字。');
      ids.add(id);
      return { id, query };
    });
  if (!queries.length || queries.length > 50) throw new Error('每次可评估 1–50 条查询。');
  return queries;
}

export function AssetSearchEvaluation({
  ctx,
  vaultId,
  config,
  locked,
}: {
  ctx: Context;
  vaultId: string;
  config: AssetAiConfig;
  locked: boolean;
}) {
  const [input, setInput] = useState('');
  const [mode, setMode] = useState<Mode>('hybrid');
  const [progress, setProgress] = useState('');
  const [results, setResults] = useState<QueryResult[]>([]);
  const [running, setRunning] = useState(false);
  const [error, setError] = useState('');
  const generation = useRef(0);
  const local =
    mode === 'keyword' ||
    (isLoopbackService(config.endpoint) &&
      (!config.imageTextSearch ||
        !config.imageModel ||
        isLoopbackService(config.imageEndpoint || config.endpoint)));
  const profile = JSON.stringify([
    vaultId,
    config.endpoint,
    config.imageEndpoint,
    config.embeddingModel,
    config.imageModel,
    config.imageTextSearch,
    config.imageEmbeddingProtocol ?? 'data-url',
    config.imageQueryPrefix ?? '',
    config.rerankModel,
    config.compactText,
  ]);
  useEffect(() => {
    setResults([]);
    setProgress('');
    setRunning(false);
    setError('');
    return () => {
      generation.current++;
    };
  }, [profile]);
  const run = async () => {
    if (!local || locked || running) return;
    const token = ++generation.current;
    setRunning(true);
    setError('');
    setResults([]);
    try {
      const queries = evaluationQueries(input);
      const rows: QueryResult[] = [];
      for (const item of queries) {
        if (token !== generation.current) return;
        setProgress('正在检索 ' + (rows.length + 1) + ' / ' + queries.length);
        const reply = await ctx.bridge.invoke(IPC_COMMANDS.ASSET_VAULT_QUERY_LAYOUT, {
          query: { query: item.query, searchMode: mode },
        });
        if (token !== generation.current) return;
        if (reply.vaultId !== vaultId) throw new Error('资产库已切换，已丢弃本次结果。');
        rows.push({
          ...item,
          latencyMs: reply.elapsedMs,
          rankedIds: reply.items.slice(0, 50).map((i) => i.id),
          notice: reply.searchNotice,
        });
      }
      setResults(rows);
    } catch (e) {
      if (token === generation.current) setError(String(e));
    } finally {
      if (token === generation.current) {
        setProgress('');
        setRunning(false);
      }
    }
  };
  return (
    <details>
      <summary>批量评估搜索</summary>
      <p>
        只检索当前库，不套用浏览筛选。每行一个词句，可在前面加编号和制表符。每次最多 50
        条，仅使用本机服务。
      </p>
      <label>
        评估查询
        <textarea
          rows={4}
          value={input}
          disabled={running}
          onChange={(e) => {
            setInput(e.target.value);
            setResults([]);
            setError('');
          }}
        />
      </label>
      <label>
        评估模式
        <select
          value={mode}
          disabled={running}
          onChange={(e) => {
            setMode(e.target.value as Mode);
            setResults([]);
            setError('');
          }}
        >
          <option value="hybrid">智能混合</option>
          <option value="keyword">关键词</option>
          <option value="semantic">纯语义</option>
        </select>
      </label>
      {!local && <p>该模式使用远程服务，请切换至本机服务后评估。</p>}
      {running ? (
        <button
          className="archive-ai-mini-btn"
          type="button"
          onClick={() => {
            generation.current++;
            setRunning(false);
            setProgress('');
          }}
        >
          停止后续查询
        </button>
      ) : (
        <button
          className="archive-ai-mini-btn"
          type="button"
          disabled={!input.trim() || locked || !local}
          onClick={() => void run()}
        >
          开始评估
        </button>
      )}
      {progress && <p role="status">{progress}</p>}
      {error && <p role="alert">{error}</p>}
      {!!results.length && (
        <>
          <p>
            共 {results.length} 条 · 无结果 {results.filter((r) => !r.rankedIds.length).length} 条 ·
            有提示 {results.filter((r) => r.notice).length} 条 · p95{' '}
            {
              [...results].sort((a, b) => a.latencyMs - b.latencyMs)[
                Math.ceil(results.length * 0.95) - 1
              ].latencyMs
            }{' '}
            ms
          </p>
          <label>
            评估结果 JSON（每条保留前 50 项）
            <textarea
              readOnly
              rows={6}
              onFocus={(e) => e.target.select()}
              value={JSON.stringify({ mode, queries: results }, null, 2)}
            />
          </label>
          <p>复制结果，可用离线评估脚本与人工标注对照。结果包含查询和素材编号。</p>
        </>
      )}
    </details>
  );
}
