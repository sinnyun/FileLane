import { useSyncExternalStore } from 'react';
import type { Context } from 'cordis';
import { CheckIcon, PuzzleIcon, TriangleAlertIcon, XIcon } from '@shared/icons';
import { FloatingPanel } from '@core/floating-panel';
import { ExtensionReportView } from '@core/file-tools/ExtensionReportView';
const noSubscribe = () => () => {};
const none = () => null;

export function ToolReportPanel({ ctx }: { ctx: Context }) {
  const runner = ctx.extensionHost?.toolRunner;
  const task = useSyncExternalStore(runner?.subscribe ?? noSubscribe, runner?.getSnapshot ?? none);
  const tasks = ctx.tasks;
  const records = useSyncExternalStore(listener => tasks.subscribe(listener), () => tasks.getSnapshot(), () => tasks.getSnapshot());
  if (!runner || !task) return null;
  const record = records.find(row => row.id === task.taskId);
  return <FloatingPanel ctx={ctx} panelId="extension-tool-report" ariaLabel="扩展工具报告"
    mode="modeless" header={<span className="fl-extension-report-head"><PuzzleIcon size={16} /> {task.label}</span>}
    initialSize={{ width: 540, height: 420 }} onClose={runner.close} className="fl-extension-tool-panel">
    <div className="fl-extension-tool-body" data-extension-tool-report={task.extensionId + ':' + task.capabilityId}>
      <small>{task.extensionName} · {task.targets.length} 个文件 · 只读报告</small>
      <details className="fl-extension-tool-targets">
        <summary>查看本次操作文件</summary>
        {task.targets.map(target => <code key={target.path} title={target.path}>{target.path}</code>)}
      </details>
      {task.status === 'running' ? (
        <div role="status" className="fl-extension-tool-status">正在执行扩展工具…
          <button className="fl-bw-btn" disabled={record?.cancelRequested} onClick={runner.cancel}><XIcon size={14} /> {record?.cancelRequested ? '已请求取消，等待结束' : '取消任务'}</button>
          {record?.detail?.includes('取消') && <small>{record.detail}</small>}
        </div>
      ) : task.status === 'cancelled' ? (
        <div role="status" className="fl-extension-tool-status">任务已取消</div>
      ) : task.status === 'error' ? (
        <div role="alert" className="fl-extension-error"><TriangleAlertIcon size={15} /> {task.error}</div>
      ) : task.report ? (
        <><span className="fl-extension-status is-active"><CheckIcon size={14} /> 执行完成</span><ExtensionReportView report={task.report} /></>
      ) : null}
    </div>
  </FloatingPanel>;
}
