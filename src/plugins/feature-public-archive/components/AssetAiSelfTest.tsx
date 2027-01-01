import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import type { Context } from 'cordis';
import { CheckIcon, ClockIcon, CopyIcon, DownloadIcon, ListChecksIcon, PlayIcon, TriangleAlertIcon } from '@shared/icons';
import type { AssetAiSelfTestMode, AssetAiSelfTestReport } from '@shared/protocol';
import { runAssetAiSelfTest, type AssetAiController } from '../logic/aiClient';
import { isLoopbackService } from '../logic/aiAssistant';
import { loadSelfTestHistory, saveSelfTestHistory, sanitizeSelfTestReport } from '../logic/selfTestHistory';
import './AssetAiSelfTest.css';

const label = (mode: AssetAiSelfTestMode) => mode === 'baseline' ? '基础自测' : '真实模型测试';
const ms = (value: number) => value >= 1000 ? (value / 1000).toFixed(1) + ' s' : Math.round(value) + ' ms';

// A closed/reopened assistant cannot start a second request while the first is in flight.
let pendingMode: AssetAiSelfTestMode | null = null;
const listeners = new Set<() => void>();
function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}
function setPending(mode: AssetAiSelfTestMode | null) {
  pendingMode = mode;
  listeners.forEach((listener) => listener());
}
function getPending() { return pendingMode; }
export function useSelfTestPending() { return useSyncExternalStore(subscribe, getPending, getPending); }

export function AssetAiSelfTest({ ctx, ai, locked }: { ctx: Context; ai: AssetAiController; locked: boolean }) {
  const [history, setHistory] = useState(loadSelfTestHistory);
  const [report, setReport] = useState<AssetAiSelfTestReport | null>(null);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [showHistory, setShowHistory] = useState(false);
  const pending = useSelfTestPending();
  const ready = ai.isDesktop && !!ai.vaultId && ai.status?.vaultId === ai.vaultId;
  const running = !!ai.status?.running || !!ai.status?.paused;
  const cfg = ai.config;
  const usesMain = [cfg.lightVisionModel, cfg.fullVisionModel, cfg.embeddingModel, cfg.rerankModel].some((v) => v?.trim());
  const usesImage = !!cfg.imageModel?.trim();
  const hasModels = usesMain || usesImage;
  const localOnly = (!usesMain || isLoopbackService(cfg.endpoint)) && (!usesImage || isLoopbackService(cfg.imageEndpoint?.trim() || cfg.endpoint));
  // Config values are compared only in ephemeral React memory; no endpoint/key enters the history.
  const profile = JSON.stringify([ai.vaultId, cfg.endpoint, cfg.imageEndpoint, cfg.lightVisionModel, cfg.fullVisionModel, cfg.embeddingModel, cfg.imageModel, cfg.rerankModel, cfg.imageTextSearch, cfg.imageEmbeddingProtocol ?? 'data-url', cfg.imageQueryPrefix ?? '', cfg.compactText, cfg.apiKey, cfg.imageApiKey]);
  const current = useRef(profile);
  const mounted = useRef(false);
  current.current = profile;
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);
  useEffect(() => {
    setReport(null);
    setError('');
    setNotice('');
  }, [profile]);
  // A completed test can be opened from history even when the assistant was closed during it.
  useEffect(() => { if (!pending) setHistory(loadSelfTestHistory()); }, [pending]);
  const disabled = !ready || locked || ai.busy || running || !!pending;
  async function run(mode: AssetAiSelfTestMode) {
    if (disabled || pendingMode || !ai.vaultId || (mode === 'model' && (!hasModels || !localOnly))) return;
    if (mode === 'model' && !window.confirm('使用已配置的本机模型运行真实测试？仅提交内置合成图片及文字，不访问当前资产库，也不会自动启动模型服务。')) return;
    setPending(mode);
    setReport(null);
    setError('');
    setNotice('');
    try {
      const response = await runAssetAiSelfTest(ctx, { vaultId: ai.vaultId, mode });
      const value = sanitizeSelfTestReport(response);
      if (!value || value.mode !== mode) throw new Error('测试返回的报告格式无效，请更新程序后重试。');
      const records = saveSelfTestHistory(value);
      if (mounted.current) {
        setHistory(records);
        if (current.current === profile) setReport(value);
      }
    } catch (err) {
      if (mounted.current && current.current === profile) setError(err instanceof Error ? err.message : String(err));
    } finally {
      setPending(null);
    }
  }

  async function copy() {
    if (!report) return;
    try {
      await navigator.clipboard.writeText(JSON.stringify(report, null, 2));
      setNotice('已复制合成测试报告');
    } catch {
      setNotice('剪贴板不可用，请使用导出 JSON。');
    }
  }
  function download() {
    if (!report) return;
    const url = URL.createObjectURL(new Blob([JSON.stringify(report, null, 2)], { type: 'application/json' }));
    const link = document.createElement('a');
    link.href = url;
    link.download = 'filelane-ai-self-test-' + report.mode + '-' + new Date().toISOString().slice(0, 10) + '.json';
    document.body.append(link);
    link.click();
    link.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    setNotice('已生成测试报告 JSON');
  }
  const counts = report ? {
    pass: report.cases.filter((c) => c.status === 'pass').length,
    fail: report.cases.filter((c) => c.status === 'fail').length,
    skip: report.cases.filter((c) => c.status === 'skip').length,
  } : null;
  const statusLabel = { pass: '通过', fail: '失败', skip: '跳过' } as const;
  return (
    <details className="ai-self-test" open>
      <summary>内置基础测试</summary>
      <p>固定的合成测试集与预期结果内置在程序内。不需要选择素材，不读写当前资产库。基础自测不调用模型；真实模型测试包含基础回归与本机模型实测。</p>
      <div className="ai-self-test-actions">
        <button type="button" className="archive-ai-mini-btn" disabled={disabled} onClick={() => void run('baseline')}><ListChecksIcon size={14} /> 运行基础自测</button>
        <button type="button" className="archive-ai-mini-btn" disabled={disabled || !hasModels || !localOnly} onClick={() => void run('model')}><PlayIcon size={14} /> 运行真实模型测试</button>
      </div>
      {!ready && <p>等待当前资产库状态或桌面服务。</p>}
      {running && <p role="status">请先在概览结束生产索引任务（含暂停）。</p>}
      {!hasModels ? <p>尚未配置模型，真实模型测试暂不可用。</p> : !localOnly ? <p>当前配置包含非本机模型服务，真实模型测试仅允许回环地址。</p> : null}
      {pending && (
        <div className="ai-self-running" role="status">
          <ClockIcon size={14} /> 正在运行{label(pending)}… 可能需要数分钟，请等待报告，不要重复启动。
          <progress aria-label="测试进行中" />
        </div>
      )}
      {error && <p role="alert" className="archive-ai-error">{error}</p>}
      {notice && <p role="status">{notice}</p>}
      {report && counts && (
        <div className="ai-self-report">
          <header>
            <strong>实测结果 · {label(report.mode)}</strong>
            <span>测试集 {report.suiteVersion} · {ms(report.elapsedMs)}</span>
          </header>
          <div className="ai-self-counts">
            <span className="ai-self-pass"><CheckIcon size={14} /> 通过 <b>{counts.pass}</b></span>
            <span className="ai-self-fail"><TriangleAlertIcon size={14} /> 失败 <b>{counts.fail}</b></span>
            <span><ClockIcon size={14} /> 跳过 <b>{counts.skip}</b></span>
          </div>
          <p>{report.mode === 'baseline' ? '基础回归通过不代表模型语义准确率。' : '分项报告区分真实模型响应与基础回归；未配置、跳过或弱匹配不计为通过。小型合成测试集不能代表生产库的整体准确率。'}</p>
          {report.metrics && Object.entries(report.metrics).length > 0 && <dl className="ai-self-metrics">
            {Object.entries(report.metrics).map(([key, value]) => <div key={key}><dt>{key}</dt><dd>{value ?? '未测'}</dd></div>)}
          </dl>}
          <div className="ai-self-case-list" aria-label="测试用例结果">
            {report.cases.map((item) => (
              <details key={item.id} className={'ai-self-case ' + item.status} open={item.status !== 'pass'}>
                <summary><span><small>{item.group}</small><strong>{item.title}</strong></span><span>{statusLabel[item.status]} · {ms(item.elapsedMs)}</span></summary>
                <dl><dt>预期</dt><dd>{item.expected}</dd><dt>实测</dt><dd>{item.actual}</dd>{item.detail && <><dt>详情</dt><dd>{item.detail}</dd></>}</dl>
              </details>
            ))}
          </div>
          <div className="ai-self-test-actions">
            <button type="button" className="archive-ai-mini-btn" onClick={() => void copy()}><CopyIcon size={14} /> 复制 JSON</button>
            <button type="button" className="archive-ai-mini-btn" onClick={download}><DownloadIcon size={14} /> 导出 JSON</button>
          </div>
        </div>
      )}
      <button type="button" className="archive-ai-mini-btn ai-self-history-toggle" aria-expanded={showHistory} onClick={() => setShowHistory((v) => !v)}>历史记录（{history.length}/8）</button>
      {showHistory && (
        <section className="ai-self-history" aria-label="测试历史">
          <p>仅保存内置测试报告，最多 8 次。点击查看完整结果；上方按钮可使用当前配置重新测试。</p>
          {!history.length && <p>暂无已完成记录</p>}
          {history.map((row, index) => <button type="button" className="archive-ai-mini-btn" key={row.startedAt + row.mode + index} onClick={() => { setReport(row); setNotice('历史报告 · 非本次运行'); setError(''); }}>
            <span>{label(row.mode)} · {new Date(row.startedAt).toLocaleString()}</span>
            <small>测试集 {row.suiteVersion} · {row.cases.filter((c) => c.status === 'fail').length} 项失败</small>
          </button>)}
        </section>
      )}
    </details>
  );
}
