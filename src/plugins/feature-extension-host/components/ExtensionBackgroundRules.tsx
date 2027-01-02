import { useEffect, useSyncExternalStore } from 'react';
import type { Context } from 'cordis';
import type { FileBrowserItem } from '@core/file-browser';
import { PuzzleIcon, RotateCwIcon, TriangleAlertIcon } from '@shared/icons';
import { capabilityDescriptors } from '../logic/capabilities';
import { backgroundKey } from '../logic/backgroundJobs';
import type { ExtensionHostService } from '../logic/service';
import { BackgroundSettings } from './BackgroundSettings';
import '../extensionSettings.css';

type Selection = () => readonly FileBrowserItem[] | null;

/** Contributions are mounted only inside the active, expanded task panel.
 * The Cordis extension host remains the single owner of the native rule mirror. */
export function ExtensionBackgroundRules({ ctx, getSelectedItems }: {
  ctx: Context;
  getSelectedItems?: Selection;
}) {
  const host = ctx.extensionHost;
  if (!host) return null;
  return <RuleList host={host} native={ctx.bridge.isTauri()} getSelectedItems={getSelectedItems} />;
}

function RuleList({ host, native, getSelectedItems }: {
  host: ExtensionHostService;
  native: boolean;
  getSelectedItems?: Selection;
}) {
  const extensions = useSyncExternalStore(host.subscribe, host.getSnapshot);
  const background = useSyncExternalStore(host.background.subscribe, host.background.getSnapshot);
  const available = extensions.records.flatMap(record => capabilityDescriptors(record, 'background').map(cap => ({ record, cap })));
  const hasBackground = available.length > 0;
  useEffect(() => {
    if (!native || !hasBackground) return;
    const refresh = () => void host.background.refresh();
    refresh();
    const timer = window.setInterval(refresh, 1500);
    return () => window.clearInterval(timer);
  }, [host, native, hasBackground]);

  return <section className="fl-task-background-rules" aria-label="扩展后台规则">
    {!native ? <p className="fl-settings-note">本机桌面程序才能运行扩展后台规则。</p> :
      !extensions.loaded ? <p className="fl-settings-note">正在读取已安装扩展…</p> :
      !hasBackground ? <p className="fl-settings-note">暂无后台扩展。可在设置 → 扩展管理安装支持后台规则的扩展。</p> : <>
        <p className="fl-settings-note">每个扩展能力保有一条全局规则，切换工作区不会重复执行。文件选区操作只修改当前草稿，保存后才生效。</p>
        {background.error && <p role="alert" className="fl-extension-error"><TriangleAlertIcon size={14} /> {background.error}
          <button type="button" className="fl-btn" onClick={() => void host.background.refresh()}><RotateCwIcon size={14} /> 重试</button>
        </p>}
        {available.map(({ record, cap }) => {
          const id = record.manifest.id;
          const job = background.jobs.find(value => value.extensionId === id && value.capabilityId === cap.capabilityId);
          const key = id + ':' + cap.capabilityId;
          const active = record.active && record.enabled && !record.error;
          return <details key={key} className="fl-task-background-rule">
            <summary><PuzzleIcon size={14} /><strong>{cap.label}</strong><small>{record.manifest.name} · {job?.running ? '执行中' : active ? job?.enabled ? '自动执行' : '手动/暂停' : '扩展未启用'}</small></summary>
            {job ? <BackgroundSettings key={backgroundKey(job) + JSON.stringify([record.manifest.version, job.paths, job.trigger, job.intervalSeconds])}
              store={host.background} job={job} state={background} active={active}
              locked={Boolean(extensions.pending || extensions.indexReadOnly || background.error)}
              extensions={cap.extensions} getSelectedItems={getSelectedItems} /> :
              <p className="fl-settings-note">等待读取规则：{cap.label}</p>}
          </details>;
        })}
      </>}
  </section>;
}
