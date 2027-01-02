import { useState } from 'react';
import { CheckIcon, FileIcon, HistoryIcon, CopyIcon, PauseIcon, PlayIcon, PlusIcon, RotateCwIcon, TriangleAlertIcon, XIcon } from '@shared/icons';
import type { BackgroundTrigger, ExtensionBackgroundJob } from '@shared/extensionHost';
import { ExtensionReportView } from '@core/file-tools/ExtensionReportView';
import { MAX_EXTENSION_INPUTS, isLocalExtensionPath, toolSelection } from '@core/file-tools/fileExtensionActions';
import type { FileBrowserItem } from '@core/file-browser';
import { fileExtensionOf } from '@core/services/assetMedia.service';
import { backgroundKey, type BackgroundJobStore, type BackgroundSnapshot } from '../logic/backgroundJobs';

const normalizedPath = (path: string) => path.replace(/\\/g, '/').toLowerCase();
function readableDate(value?: string | null) {
  if (!value) return '尚未执行';
  const parsed = new Date(/^\d+$/.test(value) ? Number(value) : value);
  return Number.isFinite(parsed.getTime()) ? parsed.toLocaleString() : value;
}

export function BackgroundSettings({ store, job, state, active, locked, extensions, getSelectedItems }: {
  store: BackgroundJobStore;
  job: ExtensionBackgroundJob;
  state: BackgroundSnapshot;
  active: boolean;
  locked: boolean;
  extensions: readonly string[];
  getSelectedItems?: () => readonly FileBrowserItem[] | null;
}) {
  const [paths, setPaths] = useState(job.paths);
  const [trigger, setTrigger] = useState<BackgroundTrigger>(job.trigger);
  const [seconds, setSeconds] = useState(String(job.intervalSeconds));
  const [pickError, setPickError] = useState<string | null>(null);
  const [picking, setPicking] = useState(false);
  const key = backgroundKey(job);
  const pending = state.pending[key];
  const busy = locked || picking || Boolean(pending);
  const intervalSeconds = Number(seconds);
  const valid = Number.isInteger(intervalSeconds) && intervalSeconds >= 10 && intervalSeconds <= 86400;
  const dirty = JSON.stringify(paths) !== JSON.stringify(job.paths) || trigger !== job.trigger || intervalSeconds !== job.intervalSeconds;
  const pickFile = async () => {
    if (busy || paths.length >= MAX_EXTENSION_INPUTS) return;
    setPicking(true);
    setPickError(null);
    try {
      const path = await store.selectInput();
      if (!path) return;
      if (!isLocalExtensionPath(path)) { setPickError('请选择真实本地文件'); return; }
      if (extensions.length && !extensions.includes(fileExtensionOf(path))) {
        setPickError('此任务不支持该文件格式'); return;
      }
      if (paths.some(value => normalizedPath(value) === normalizedPath(path))) {
        setPickError('该文件已经在任务中'); return;
      }
      setPaths(prev => [...prev, path]);
    } catch (error) { setPickError(String(error)); }
    finally { setPicking(false); }
  };
  const useSelection = (mode: 'append' | 'replace') => {
    if (busy || !getSelectedItems) return;
    setPickError(null);
    try {
      const items = getSelectedItems();
      const targets = items && toolSelection(items, { extensions });
      if (!targets) { setPickError('当前完整选区不可用：请选择支持的本地文件（不超过 16 个 / 512 MiB，不含文件夹、离线或重复文件）。'); return; }
      const selected = targets.map(target => target.path);
      if (mode === 'append') {
        const existing = new Set(paths.map(normalizedPath));
        if (selected.some(path => existing.has(normalizedPath(path)))) {
          setPickError('选区含已经添加的文件，请取消重复选择后重试，或替换草稿。'); return;
        }
        if (paths.length + selected.length > MAX_EXTENSION_INPUTS) {
          setPickError('追加后超过 16 个文件，未修改草稿。'); return;
        }
        setPaths([...paths, ...selected]);
      } else {
        setPaths(selected);
      }
    } catch (error) { setPickError(String(error)); }
  };
  const save = (enabled: boolean) => void store.configure(job, { paths, trigger, intervalSeconds, enabled: enabled && active && trigger !== 'manual' });
  const pause = () => void store.configure(job, { paths: job.paths, trigger: job.trigger, intervalSeconds: job.intervalSeconds, enabled: false });
  const reset = () => { setPaths(job.paths); setTrigger(job.trigger); setSeconds(String(job.intervalSeconds)); setPickError(null); };
  const canRun = active && !busy && !dirty && !job.running && job.paths.length > 0;
  const status = pending?.kind === 'run' || job.running ? '执行中' : pending?.kind === 'configure' ? '保存中'
    : !active ? '扩展未启用' : job.enabled ? '自动任务已开启' : '自动任务已暂停';
  return (
    <section className="fl-extension-background" data-background-id={key} aria-label={job.label}>
      <header className="fl-extension-background-head"><strong><HistoryIcon size={15} /> {job.label}</strong>
        <span role="status" className={"fl-extension-status" + (job.enabled && active ? ' is-active' : '')}>{status}</span></header>
      <p className="fl-settings-note">仅处理明确添加的文件。程序关闭后停止执行；不会自动扫描目录或改写源文件。关闭面板前请保存草稿。</p>
      <div className="fl-extension-background-inputs">
        <div className="fl-extension-background-head"><span>输入文件（{paths.length}/{MAX_EXTENSION_INPUTS}）</span>
          <button type="button" className="fl-btn" onClick={() => void pickFile()} disabled={busy || paths.length >= MAX_EXTENSION_INPUTS}><PlusIcon size={14} /> 添加文件</button>
        </div>
        {getSelectedItems && <div className="fl-extension-background-actions">
          <button type="button" className="fl-btn" disabled={busy} onClick={() => useSelection('append')}><PlusIcon size={14} /> 追加当前选区</button>
          <button type="button" className="fl-btn" disabled={busy} onClick={() => useSelection('replace')}><CopyIcon size={14} /> 用当前选区替换</button>
        </div>}
        {!paths.length && <span className="fl-settings-note">请选择要检查或处理的文件</span>}
        {paths.map(path => (
          <div className="fl-extension-background-path" key={path}>
            <FileIcon size={14} /><code title={path}>{path}</code>
            <button type="button" className="fl-btn" aria-label={'移除输入 ' + path} disabled={busy}
              onClick={() => setPaths(prev => prev.filter(value => value !== path))}><XIcon size={14} /></button>
          </div>
        ))}
      </div>
      <div className="fl-extension-background-options">
        <label>执行规则<select value={trigger} disabled={busy} onChange={event => setTrigger(event.target.value as BackgroundTrigger)}>
          <option value="manual">仅手动执行</option><option value="interval">定时执行</option><option value="on_change">文件改变时执行</option>
        </select></label>
        {trigger !== 'manual' && <label>检查间隔（秒）
          <input type="number" min={10} max={86400} step={1} value={seconds} disabled={busy} onChange={event => setSeconds(event.target.value)} />
        </label>}
      </div>
      {(pickError || state.errors[key]) && <p role="alert" className="fl-extension-error"><TriangleAlertIcon size={14} /> {pickError || state.errors[key]}</p>}
      {!valid && <p role="alert" className="fl-extension-error"><TriangleAlertIcon size={14} /> 间隔必须为 10 至 86400 秒整数。</p>}
      <div className="fl-extension-background-actions">
        {dirty && <button type="button" className="fl-btn" disabled={busy} onClick={reset}><RotateCwIcon size={14} /> 撤销未保存修改</button>}
        <button type="button" className="fl-btn" disabled={busy || !dirty || !valid || (job.enabled && !paths.length)}
          onClick={() => save(job.enabled)}><CheckIcon size={14} /> 保存设置</button>
        {job.enabled ? <button type="button" className="fl-btn" disabled={busy} onClick={pause}><PauseIcon size={14} /> 暂停自动任务</button>
          : <button type="button" className="fl-btn is-primary" disabled={busy || !active || !paths.length || !valid || trigger === 'manual'}
            onClick={() => save(true)}><PlayIcon size={14} /> 启动自动任务</button>}
        <button type="button" className="fl-btn" disabled={!canRun} onClick={() => void store.run(job)}><PlayIcon size={14} /> 执行一次</button>
        {pending?.kind === 'run' && <button type="button" className="fl-btn" disabled={pending.cancelling}
          onClick={() => void store.cancel(job)}><XIcon size={14} /> {pending.cancelling ? '正在取消…' : '取消执行'}</button>}
      </div>
      <div className="fl-extension-background-result">
        <small>上次执行：{readableDate(job.lastRunAt)}</small>
        {job.error && <p role="alert" className="fl-extension-error"><TriangleAlertIcon size={14} /> {job.error}</p>}
        {job.lastReport && <ExtensionReportView report={job.lastReport} />}
      </div>
    </section>
  );
}
