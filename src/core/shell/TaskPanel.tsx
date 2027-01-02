import { ClockIcon, CopyIcon, FolderIcon, FolderInputIcon, ImageIcon, ListChecksIcon, PuzzleIcon, XIcon, ChevronDownIcon, ChevronRightIcon, TrashIcon } from '@shared/icons';
import { Splitter } from './WorkspaceControls';
import { useWorkspaceContributionPresence, WorkspaceOutlet } from './WorkspaceScope';
import type { FileBrowserItem } from '../file-browser/types';
import { useEffect, memo, useMemo, useState, useSyncExternalStore } from 'react';
import type { TaskCategory, TaskRecord, TaskService, TaskStatus } from '../services/task.service';

export interface TaskPanelProps {
  tasks: TaskService;
  resizable?: boolean;
  initiallyCollapsed?: boolean;
  getSelectedItems?: () => readonly FileBrowserItem[] | null;
}

type TaskFilter = 'all' | 'running' | 'folder' | 'thumbnail' | 'copy' | 'move';

const FILTER_OPTIONS: ReadonlyArray<{ id: TaskFilter; label: string; icon: typeof ClockIcon }> = [
  { id: 'all', label: '全部', icon: ListChecksIcon },
  { id: 'running', label: '进行中', icon: ClockIcon },
  { id: 'folder', label: '文件夹', icon: FolderIcon },
  { id: 'thumbnail', label: '缩略图', icon: ImageIcon },
  { id: 'copy', label: '复制', icon: CopyIcon },
  { id: 'move', label: '移动', icon: FolderInputIcon },
];

const CATEGORY_LABELS: Record<TaskCategory, string> = {
  folder: '文件夹',
  thumbnail: '缩略图',
  copy: '复制',
  move: '移动',
  other: '任务',
};

const STATUS_LABELS: Record<TaskStatus, string> = {
  running: '进行中',
  completed: '已完成',
  failed: '失败',
  cancelled: '已取消',
};

function formatDuration(record: TaskRecord): string {
  const end = record.finishedAt ?? Date.now();
  const ms = Math.max(0, end - record.startedAt);
  if (ms < 1000) {
    return `${Math.round(ms)}ms`;
  }
  return `${(ms / 1000).toFixed(1)}s`;
}

function formatClock(ts: number): string {
  const d = new Date(ts);
  const hh = String(d.getHours()).padStart(2, '0');
  const mm = String(d.getMinutes()).padStart(2, '0');
  const ss = String(d.getSeconds()).padStart(2, '0');
  return `${hh}:${mm}:${ss}`;
}

function getProgressPercent(record: TaskRecord): number | null {
  if (record.total > 0) {
    return Math.max(0, Math.min(100, Math.round((record.completed / record.total) * 100)));
  }
  if (record.status === 'completed') {
    return 100;
  }
  return null;
}

/**
 * Left-rail task panel displaying live and historical progress for folder
 * scans/loads, thumbnail generation batches, copies, and file moves.
 */
export const TaskPanel = memo(function TaskPanel({ tasks, resizable, initiallyCollapsed, getSelectedItems }: TaskPanelProps) {
  const [expanded, setExpanded] = useState(!initiallyCollapsed);
  const [filter, setFilter] = useState<TaskFilter>('all');
  const [showExtensions, setShowExtensions] = useState(false);
  const extensionsAvailable = useWorkspaceContributionPresence('task-panel');
  const extensionView = showExtensions && extensionsAvailable;
  useEffect(() => { if (!extensionsAvailable) setShowExtensions(false); }, [extensionsAvailable]);

  const records = useSyncExternalStore(
    (listener) => tasks.subscribe(listener),
    () => tasks.getSnapshot(),
    () => tasks.getSnapshot(),
  );

  const runningCount = useMemo(
    () => records.reduce((acc, r) => acc + (r.status === 'running' ? 1 : 0), 0),
    [records],
  );
  const hasHistory = useMemo(() => records.some((r) => r.status !== 'running'), [records]);

  const filteredRecords = useMemo(() => {
    if (filter === 'all') {
      return records;
    }
    if (filter === 'running') {
      return records.filter((r) => r.status === 'running');
    }
    return records.filter((r) => r.category === filter);
  }, [filter, records]);

  const [feedback, setFeedback] = useState('');
  async function copyDetails(list: readonly TaskRecord[]) {
    const now = Date.now();
    const snapshot = list.map((record) => ({
      ...record,
      progressPercent: getProgressPercent(record),
      elapsedMs: Math.max(0, (record.finishedAt ?? now) - record.startedAt),
      startedISO: new Date(record.startedAt).toISOString(),
      finishedISO: record.finishedAt == null ? null : new Date(record.finishedAt).toISOString(),
    }));
    try {
      await navigator.clipboard.writeText(
        JSON.stringify({ capturedAt: new Date(now).toISOString(), tasks: snapshot }, null, 2),
      );
      setFeedback('已复制 ' + list.length + ' 条任务详情');
    } catch {
      setFeedback('复制失败，请检查剪贴板权限');
    }
  }
  useEffect(() => {
    if (!feedback) return;
    const timer = setTimeout(() => setFeedback(''), 2500);
    return () => clearTimeout(timer);
  }, [feedback]);

  return (
    <>
      {expanded && resizable && <Splitter side="bottom" label="调整任务面板高度" />}
      <section
        className={expanded ? 'fl-task-panel is-expanded' : 'fl-task-panel'}
        aria-label="任务面板"
        data-testid="task-panel"
      >
        <div className="fl-task-panel-header">
          <button
            type="button"
            className="fl-task-panel-toggle"
            aria-expanded={expanded}
            onClick={() => setExpanded((prev) => !prev)}
          >
            {expanded ? <ChevronDownIcon size={12} /> : <ChevronRightIcon size={12} />}
            <ListChecksIcon size={14} /><span>任务</span>
            {runningCount > 0 ? (
              <span className="fl-task-running-pill" data-testid="task-running-count">
                <i className="fl-task-running-dot" />
                {runningCount}
              </span>
            ) : (
              <span className="fl-tree-count">{records.length}</span>
            )}
          </button>

          {expanded && !extensionView && (
            <button
              type="button"
              className="fl-task-clear-btn"
              disabled={!filteredRecords.length}
              title="复制当前筛选的全部任务详情（JSON）"
              onClick={() => void copyDetails(filteredRecords)}
            >
              <CopyIcon size={14} />复制列表
            </button>
          )}
          {expanded && !extensionView && hasHistory ? (
            <button
              type="button"
              className="fl-task-clear-btn"
              title="清空已完成的历史任务"
              aria-label="清空历史任务"
              onClick={() => tasks.clearHistory()}
            >
              <TrashIcon size={11} />
              清空
            </button>
          ) : null}
        </div>

        {feedback && <small role="status">{feedback}</small>}
        {expanded ? (
          <>
            {extensionsAvailable && <div className="fl-task-filters" role="group" aria-label="任务类别">
              <button type="button" className={'fl-task-filter-pill' + (!extensionView ? ' is-active' : '')}
                aria-pressed={!extensionView} onClick={() => setShowExtensions(false)}><ListChecksIcon size={14} />运行记录</button>
              <button type="button" className={'fl-task-filter-pill' + (extensionView ? ' is-active' : '')}
                aria-pressed={extensionView} onClick={() => setShowExtensions(true)}><PuzzleIcon size={14} />扩展任务</button>
            </div>}
            {extensionView ? <div className="fl-task-list fl-task-extension-list"><WorkspaceOutlet region="task-panel" getSelectedItems={getSelectedItems} /></div> : <>
            <div className="fl-task-filters" role="group" aria-label="任务筛选">
              {FILTER_OPTIONS.map((opt) => (
                <button
                  key={opt.id}
                  type="button"
                  className={
                    filter === opt.id ? 'fl-task-filter-pill is-active' : 'fl-task-filter-pill'
                  }
                  onClick={() => setFilter(opt.id)}
                >
                  <opt.icon size={14} />{opt.label}
                </button>
              ))}
            </div>

            <div className="fl-task-list">
              {filteredRecords.length === 0 ? (
                <div className="fl-task-empty">
                  {records.length === 0
                    ? '暂无任务记录（加载文件夹、生成缩略图、复制或移动文件后显示）'
                    : '当前筛选下无任务'}
                </div>
              ) : (
                filteredRecords.map((record) => {
                  const percent = getProgressPercent(record);
                  const progressText =
                    record.total > 0
                      ? `${record.completed}/${record.total}`
                      : record.completed > 0
                        ? `${record.completed}`
                        : '';
                  const detailText = record.error ?? record.detail ?? '';
                  const durationText =
                    record.status === 'running'
                      ? formatClock(record.startedAt)
                      : formatDuration(record);
                  const metaLeft =
                    detailText && detailText !== durationText ? detailText : progressText;
                  const metaRight =
                    progressText && metaLeft !== progressText
                      ? `${progressText} · ${durationText}`
                      : durationText;
                  return (
                    <div
                      key={record.id}
                      className={`fl-task-card fl-task-card--${record.status}`}
                      data-task-id={record.id}
                      data-task-category={record.category}
                      data-task-status={record.status}
                    >
                      <div className="fl-task-card-top">
                        <span className={`fl-task-cat-chip fl-task-cat-chip--${record.category}`}>
                          {CATEGORY_LABELS[record.category]}
                        </span>
                        <span className="fl-task-title truncate" title={record.title}>
                          {record.title}
                        </span>
                        <button
                          type="button"
                          className="fl-task-clear-btn"
                          title="复制任务详情（JSON）"
                          aria-label={'复制任务详情 ' + record.title}
                          onClick={() => void copyDetails([record])}
                        >
                          <CopyIcon size={14} />复制
                        </button>
                        {record.status === 'running' && tasks.getCancelHandler(record.id) && (
                          <button type="button" disabled={record.cancelRequested} onClick={() => void tasks.requestCancel(record.id)}>
                            <XIcon size={14} />{record.cancelRequested ? '已请求取消' : '取消'}
                          </button>
                        )}
                        <span className={`fl-task-status fl-task-status--${record.status}`}>
                          {STATUS_LABELS[record.status]}
                        </span>
                      </div>

                      <div
                        className="fl-task-progress-track"
                        role="progressbar"
                        aria-valuemin={0}
                        aria-valuemax={record.total > 0 ? record.total : 100}
                        aria-valuenow={
                          record.total > 0
                            ? record.completed
                            : percent !== null
                              ? percent
                              : undefined
                        }
                      >
                        <div
                          className={
                            percent === null && record.status === 'running'
                              ? 'fl-task-progress-bar is-indeterminate'
                              : 'fl-task-progress-bar'
                          }
                          style={percent !== null ? { width: `${percent}%` } : undefined}
                        />
                      </div>

                      <div className="fl-task-meta">
                        <span className="fl-task-detail truncate" title={metaLeft}>
                          {metaLeft}
                        </span>
                        <span className="fl-task-time">{metaRight}</span>
                      </div>
                    </div>
                  );
                })
              )}
            </div>
            </>}
          </>
        ) : null}
      </section>
    </>
  );
});
