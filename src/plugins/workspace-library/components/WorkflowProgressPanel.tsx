import { ArchiveIcon, CheckIcon, ChevronDownIcon, ChevronUpIcon, CircleIcon, FileTextIcon, HardDriveIcon, HistoryIcon, LayersIcon, LayoutDashboardIcon, MinusIcon, PlayIcon, RotateCwIcon, ShieldIcon, TrashIcon, TriangleAlertIcon, XIcon } from '@shared/icons';
import { WorkspaceOutlet } from '@core/shell/WorkspaceScope';
import { useMemo, useState } from 'react';
import type { WorkflowTaskRecord } from '../types';

function workflowActionGlyph(action: string) {
  const icons = {
    retry: RotateCwIcon, reclaim: HardDriveIcon, append: ArchiveIcon,
    mount: HardDriveIcon, unmount: XIcon, reconcile: FileTextIcon, leftover: TrashIcon,
  };
  const Icon = Object.hasOwn(icons, action) ? icons[action as keyof typeof icons] : PlayIcon;
  return <Icon size={14} aria-hidden="true" className="lib-action-glyph" />;
}

const STATUS_LABELS: Record<string, string> = {
  running: '运行中',
  succeeded: '已完成',
  warning: '已完成（有提醒）',
  failed: '已中止',
  cancelled: '已停止',
  idle: '就绪',
};

const STEP_ICONS: Record<string, React.ReactNode> = {
  done: <CheckIcon size={14} />,
  active: <PlayIcon size={14} />,
  pending: <CircleIcon size={14} />,
  warning: <TriangleAlertIcon size={14} />,
  failed: <XIcon size={14} />,
  skipped: <MinusIcon size={14} />,
};

const ISSUE_LABELS: Record<string, string> = {
  conflict: '冲突',
  protected: '已保护',
  skipped: '跳过',
  locked: '被占用/未移除',
  warning: '提醒',
  error: '错误',
};

function formatDuration(start: number, end?: number): string {
  const ms = Math.max(0, (end ?? Date.now()) - start);
  if (ms < 1000) return `${ms}ms`;
  const sec = ms / 1000;
  if (sec < 60) return `${sec.toFixed(1)}s`;
  const min = Math.floor(sec / 60);
  return `${min}分${Math.round(sec % 60)}秒`;
}

export function WorkflowProgressPanel({
  tasks,
  open,
  onToggle,
  onClearHistory,
  onTriggerNextAction,
  runningControls,
  fallbackStatus,
}: {
  tasks: WorkflowTaskRecord[];
  open: boolean;
  onToggle: () => void;
  onClearHistory: () => void;
  onTriggerNextAction: (task: WorkflowTaskRecord, action: string) => void;
  runningControls?: React.ReactNode;
  fallbackStatus: string;
}) {
  const [filter, setFilter] = useState<'all' | 'running' | 'attention'>('all');

  const activeTask = useMemo(
    () => tasks.find((t) => t.status === 'running') ?? tasks[0],
    [tasks],
  );
  const runningCount = useMemo(
    () => tasks.filter((t) => t.status === 'running').length,
    [tasks],
  );
  const attentionCount = useMemo(
    () =>
      tasks.filter(
        (t) => t.status === 'failed' || t.status === 'warning' || t.issues.length > 0,
      ).length,
    [tasks],
  );
  const hasHistory = useMemo(() => tasks.some((t) => t.status !== 'running'), [tasks]);

  const filtered = useMemo(() => {
    if (filter === 'running') return tasks.filter((t) => t.status === 'running');
    if (filter === 'attention') {
      return tasks.filter(
        (t) => t.status === 'failed' || t.status === 'warning' || t.issues.length > 0,
      );
    }
    return tasks;
  }, [tasks, filter]);

  const activeStep = activeTask?.steps[activeTask.currentStep];

  return (
    <div className="lib-progress-dock" data-open={open ? 'true' : 'false'}>
      {open && (
        <section className="lib-progress-drawer" aria-label="项目库进度与操作中心">
          <div className="lib-row lib-progress-header">
            <strong><LayoutDashboardIcon size={14} aria-hidden="true" className="lib-action-glyph" /> 项目库进度与操作中心</strong>
            <div className="lib-row">
              <button
                aria-pressed={filter === 'all'}
                onClick={() => setFilter('all')}
              >
                <LayersIcon size={14} aria-hidden="true" className="lib-action-glyph" /> 全部 ({tasks.length})
              </button>
              <button
                aria-pressed={filter === 'running'}
                onClick={() => setFilter('running')}
              >
                <PlayIcon size={14} aria-hidden="true" className="lib-action-glyph" /> 进行中 ({runningCount})
              </button>
              <button
                aria-pressed={filter === 'attention'}
                onClick={() => setFilter('attention')}
              >
                <TriangleAlertIcon size={14} aria-hidden="true" className="lib-action-glyph" /> 需注意 ({attentionCount})
              </button>
              {hasHistory && <button onClick={onClearHistory}><TrashIcon size={14} aria-hidden="true" className="lib-action-glyph" /> 清空历史</button>}
              <button onClick={onToggle}>收起 <ChevronDownIcon size={14} /></button>
            </div>
          </div>

          <div className="lib-progress-list">
            {!filtered.length ? (
              <p className="lib-progress-empty">
                当前没有任务记录。执行归档、增量提交、检出、释放空间、校验或补图时，这里会实时展示每一步进度与下一步操作建议。
              </p>
            ) : (
              filtered.map((task) => {
                const counts = task.counts;
                const stepTotal = task.steps.length;
                const currentStepIdx = Math.min(task.currentStep + 1, Math.max(1, stepTotal));
                return (
                  <article
                    key={task.taskId}
                    className={`lib-wf-card lib-wf-card--${task.status}`}
                  >
                    <div className="lib-row lib-wf-card-head">
                      <span className={`lib-wf-badge lib-wf-badge--${task.status}`}>
                        {task.status === 'warning' && ['lockLibrary', 'unlockLibrary', 'lock', 'unlock'].includes(task.workflow)
                          ? '未全部完成' : STATUS_LABELS[task.status] ?? task.status}
                      </span>
                      <b>
                        {task.projectName ? `${task.projectName} · ` : ''}
                        {task.title}
                      </b>
                      <small>
                        {stepTotal > 0 ? `步骤 ${currentStepIdx}/${stepTotal} · ` : ''}
                        {formatDuration(task.startedAt, task.finishedAt)}
                      </small>
                    </div>

                    {task.message && <p className="lib-wf-summary">{task.message}</p>}

                    {task.steps.length > 0 && (
                      <ol className="lib-wf-steps">
                        {task.steps.map((step) => (
                          <li
                            key={step.id}
                            className={`lib-wf-step lib-wf-step--${step.status}`}
                          >
                            <span className="lib-wf-step-icon">
                              {STEP_ICONS[step.status] ?? <CircleIcon size={14} />}
                            </span>
                            <div className="lib-wf-step-body">
                              <div className="lib-row">
                                <span>{step.label}</span>
                                {step.percent != null && (
                                  <small>{step.percent}%</small>
                                )}
                              </div>
                              {step.detail && <small>{step.detail}</small>}
                              {step.status === 'active' && step.percent != null && (
                                <div className="lib-wf-bar">
                                  <div style={{ width: `${step.percent}%` }} />
                                </div>
                              )}
                            </div>
                          </li>
                        ))}
                      </ol>
                    )}

                    {(counts.total > 0 ||
                      counts.processed > 0 ||
                      counts.protected > 0 ||
                      counts.reclaimed > 0 ||
                      counts.skipped > 0 ||
                      counts.conflicts > 0) && (
                      <div className="lib-row lib-wf-pills">
                        {counts.processed > 0 && (
                          <span className="lib-pill">已处理 {counts.processed}</span>
                        )}
                        {counts.protected > 0 && (
                          <span className="lib-pill lib-pill--safe">
                            严格保护未动 {counts.protected}
                          </span>
                        )}
                        {counts.reclaimed > 0 && (
                          <span className="lib-pill">已释放/移走 {counts.reclaimed}</span>
                        )}
                        {counts.skipped > 0 && (
                          <span className="lib-pill lib-pill--warn">
                            跳过/保留 {counts.skipped}
                          </span>
                        )}
                        {counts.conflicts > 0 && (
                          <span className="lib-pill lib-pill--danger">
                            冲突 {counts.conflicts}
                          </span>
                        )}
                      </div>
                    )}

                    {task.issues.length > 0 && (
                      <details className="lib-wf-issues" open={task.status === 'failed'}>
                        <summary>
                          <ShieldIcon size={14} aria-hidden="true" className="lib-action-glyph" /> 查看受保护 / 跳过 / 冲突明细（{task.issues.length} 项）
                        </summary>
                        <div className="lib-wf-issue-list">
                          {task.issues.map((issue, idx) => (
                            <div key={`${issue.path}-${idx}`} className="lib-wf-issue-row">
                              <span className={`lib-issue-tag lib-issue-tag--${issue.kind}`}>
                                {ISSUE_LABELS[issue.kind] ?? issue.kind}
                              </span>
                              <code>{issue.path}</code>
                              <small>{issue.message}</small>
                            </div>
                          ))}
                        </div>
                      </details>
                    )}

                    {task.nextAction && task.nextAction.message && (
                      <div className="lib-wf-next">
                        <span>
                          <b>下一步建议：</b>
                          {task.nextAction.message}
                        </span>
                        {task.nextAction.action && task.nextAction.label && (
                          <button
                            className="primary"
                            onClick={() =>
                              onTriggerNextAction(task, task.nextAction!.action)
                            }
                          >
                            {workflowActionGlyph(task.nextAction.action)} {task.nextAction.label}
                          </button>
                        )}
                      </div>
                    )}
                  </article>
                );
              })
            )}
          </div>
        </section>
      )}

      <footer className="lib-progress-bar">
        <button
          className="lib-progress-toggle"
          onClick={onToggle}
          aria-expanded={open}
        >
          {runningCount > 0
            ? <><PlayIcon size={14} /> 进行中 ({runningCount})</>
            : attentionCount > 0
              ? <><TriangleAlertIcon size={14} /> 进度中心 ({attentionCount} 项需注意)</>
              : <><HistoryIcon size={14} aria-hidden="true" /> 进度中心 ({tasks.length})</>}
          {open ? <ChevronDownIcon size={14} /> : <ChevronUpIcon size={14} />}
        </button>

        <span
          className="lib-progress-live"
          title={activeTask?.message || fallbackStatus}
        >
          {activeTask
            ? `${activeTask.projectName ? activeTask.projectName + ' · ' : ''}${activeTask.title}${
                activeStep
                  ? ` · 步骤 ${activeTask.currentStep + 1}/${activeTask.steps.length}：${activeStep.label}${
                      activeStep.percent != null ? ` (${activeStep.percent}%)` : ''
                    }`
                  : ''
              } · ${activeTask.message}`
            : fallbackStatus}
        </span>

        {runningControls}
      <WorkspaceOutlet region="status" /></footer>
    </div>
  );
}
