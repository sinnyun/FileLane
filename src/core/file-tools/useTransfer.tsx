import { RotateCwIcon, XIcon } from '@shared/icons';
import { transferFile, type ConflictChoice, type ConflictInfo } from './transfer';
import { TransferConflictDialog } from './TransferConflictDialog';
import { useCallback, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import type { FrontendKernel } from '../kernel/kernel';
import type { FileBrowserClipboardState } from '../file-browser';
import { IPC_COMMANDS, type FileToolResult, type DiskChange } from '@shared/protocol';
import { syncDisk } from './sync';

interface Batch {
  paths: readonly string[];
  target: string;
  mode: 'copy' | 'move';
  clear: boolean;
}
interface Status {
  batch: Batch;
  done: number;
  failed: string[];
  errors: string[];
  running: boolean;
  name: string;
}
interface PendingConflict {
  info: ConflictInfo;
  resolve: (choice: ConflictChoice, applyAll: boolean) => void;
}

export function useTransfer(
  kernel: FrontendKernel,
  refresh: () => void,
  setClipboard: (s: FileBrowserClipboardState | null) => void,
  setHasFiles: (s: boolean) => void,
  onMoveCompleted?: (changes: DiskChange[]) => void,
) {
  const { bridge } = kernel;
  const active = useRef<{ job: string; cancel: boolean } | null>(null);
  const queueRef = useRef<{ batch: Batch; complete: (success: boolean) => void }[]>([]);
  const [queuedCount, setQueuedCount] = useState(0);
  const [status, setStatus] = useState<Status>();
  const [progress, setProgress] = useState<FileToolResult>({});
  const [conflictPrompt, setConflictPrompt] = useState<PendingConflict | null>(null);
  const onMoveCompletedRef = useRef(onMoveCompleted);
  useEffect(() => {
    onMoveCompletedRef.current = onMoveCompleted;
  }, [onMoveCompleted]);

  useEffect(() => {
    if (!status?.running) return;
    const timer = setInterval(() => {
      const job = active.current?.job;
      if (job)
        void bridge
          .invoke(IPC_COMMANDS.FS_TOOLS, { op: 'status', job })
          .then((res) => {
            if (active.current?.job === job) setProgress(res);
          })
          .catch(() => {});
    }, 220);
    return () => clearInterval(timer);
  }, [bridge, status?.running]);

  const askConflict = useCallback(
    (info: ConflictInfo): Promise<{ choice: ConflictChoice; applyAll: boolean }> =>
      new Promise((resolve) => {
        setConflictPrompt({
          info,
          resolve: (choice, applyAll) => {
            setConflictPrompt(null);
            resolve({ choice, applyAll });
          },
        });
      }),
    [],
  );

  const runBatchRef = useRef<((batch: Batch) => Promise<boolean>) | null>(null);

  const drainQueue = useCallback(() => {
    if (active.current) return;
    const next = queueRef.current.shift();
    setQueuedCount(queueRef.current.length);
    if (next && runBatchRef.current) {
      void runBatchRef.current(next.batch).then(next.complete, () => next.complete(false));
    }
  }, []);

  const runBatch = useCallback(
    async (batch: Batch) => {
      const { paths, target, mode, clear } = batch;
      const task = { job: '', cancel: false };
      active.current = task;
      const taskId = kernel.tasks.startTask({
        category: mode,
        title: (mode === 'move' ? '移动' : '复制') + ' · ' + paths.length + ' 项',
        detail: target,
        total: paths.length,
      });
      kernel.tasks.setCancelHandler(taskId, () => {
        task.cancel = true;
        if (task.job)
          void bridge
            .invoke(IPC_COMMANDS.FS_TOOLS, { op: 'cancel', job: task.job })
            .catch(() => {});
      });
      const failed: string[] = [],
        errors: string[] = [],
        changes: DiskChange[] = [];
      let done = 0;
      let batchChoice: ConflictChoice | null = null;
      const show = (name: string, running = true) =>
        setStatus({ batch, done, failed: [...failed], errors: [...errors], name, running });
      show('正在准备');
      try {
        const original = clear
          ? await bridge.invoke(IPC_COMMANDS.FS_TOOLS, { op: 'sequence' })
          : undefined;
        for (const [i, path] of paths.entries()) {
          if (task.cancel) {
            failed.push(...paths.slice(i));
            errors.push('已取消，未完成的条目可重试');
            break;
          }
          task.job = crypto.randomUUID();
          setProgress({});
          show(path);
          try {
            const remaining = paths.length - i - 1;
            const res = await transferFile(
              bridge,
              task.job,
              path,
              target,
              mode,
              () => task.cancel,
              async (info) => {
                if (batchChoice) {
                  if (batchChoice === 'replace' && !info.canReplace) return 'skip';
                  if (batchChoice === 'merge' && !info.canMerge) return 'skip';
                  return batchChoice;
                }
                const { choice, applyAll } = await askConflict(info);
                if (task.cancel) return 'cancel';
                if (applyAll && choice !== 'cancel') {
                  batchChoice = choice;
                }
                return choice;
              },
              remaining,
            );
            if (!res.newPath || res.changed === false) throw new Error('磁盘传输未完成');
            changes.push(...(res.changes ?? []));
            done++;
            kernel.tasks.updateTask(taskId, { completed: done, detail: path });
          } catch (e) {
            if (e instanceof DOMException && e.name === 'AbortError') {
              task.cancel = true;
              failed.push(...paths.slice(i));
              errors.push('已取消，未完成的条目可重试');
              break;
            }
            failed.push(path);
            errors.push(path + ' · ' + String(e));
          }
        }
        if (done) {
          syncDisk(kernel.state, changes, [target]);
          if (mode === 'move' && changes.length > 0) {
            onMoveCompletedRef.current?.(changes);
          }
          refresh();
          if (mode === 'move' && clear) {
            const current = await bridge.invoke(IPC_COMMANDS.FS_CLIPBOARD_GET, {});
            const seq = await bridge.invoke(IPC_COMMANDS.FS_TOOLS, { op: 'sequence' });
            if (
              current.mode === 'cut' &&
              current.paths.length === paths.length &&
              current.paths.every((p, i) => p === paths[i]) &&
              original?.sequence === seq.sequence
            ) {
              await bridge.invoke(IPC_COMMANDS.FS_CLIPBOARD_SET, { mode: 'cut', paths: failed });
              setHasFiles(failed.length > 0);
              setClipboard(failed.length ? { mode: 'cut', paths: failed } : null);
            }
          }
        }
      } catch (e) {
        errors.push(String(e));
      } finally {
        kernel.tasks.setCancelHandler(taskId);
        if (task.cancel) kernel.tasks.cancelTask(taskId, '传输已取消');
        else if (errors.length) kernel.tasks.failTask(taskId, errors.join('\n'));
        else kernel.tasks.completeTask(taskId, target);
        active.current = null;
        show('已完成 ' + done + ' / ' + paths.length, false);
        drainQueue();
      }
      return !task.cancel && errors.length === 0 && done === paths.length;
    },
    [bridge, kernel, refresh, setClipboard, setHasFiles, askConflict, drainQueue],
  );

  useEffect(() => {
    runBatchRef.current = runBatch;
  }, [runBatch]);

  const startTransfer = useCallback(
    async (paths: readonly string[], target: string, mode: Batch['mode'], clear = false) => {
      const batch: Batch = { paths, target, mode, clear };
      if (active.current) {
        // Callers that depend on completion (such as unwrapping a folder) must
        // await the actual queued transfer, not just the enqueue operation.
        return new Promise<boolean>(complete => {
          queueRef.current.push({ batch, complete });
          setQueuedCount(queueRef.current.length);
          kernel.ui.pushToast(`已加入传输队列（排队 ${queueRef.current.length} 批）`, 'info', 1600);
        });
      }
      return runBatch(batch);
    },
    [kernel.ui, runBatch],
  );

  const transferPanel = (
    <>
      {status &&
        createPortal(
          <section className="fl-transfer" aria-label="文件传输">
            <header>
              <strong>
                {status.batch.mode === 'copy' ? '复制' : '移动'} · {status.done}/
                {status.batch.paths.length}
                {queuedCount > 0 ? `（排队 ${queuedCount} 批）` : ''}
              </strong>
              {status.running ? (
                <button
                  onClick={() => {
                    const task = active.current;
                    if (task) {
                      task.cancel = true;
                      if (task.job)
                        void bridge.invoke(IPC_COMMANDS.FS_TOOLS, { op: 'cancel', job: task.job });
                    }
                  }}
                >
                  <XIcon size={14} aria-hidden="true" /> 取消
                </button>
              ) : (
                <button onClick={() => setStatus(undefined)}><XIcon size={14} aria-hidden="true" /> 关闭</button>
              )}
            </header>
            <progress
              max={status.batch.paths.length}
              value={
                status.done +
                (status.running && progress.total ? (progress.done ?? 0) / progress.total : 0)
              }
            />
            {status.name}
            {status.running && progress.text && <div>{progress.text}</div>}
            <pre>{status.errors.join('\n')}</pre>
            {!status.running && status.failed.length > 0 && (
              <button
                onClick={() =>
                  void startTransfer(
                    status.failed,
                    status.batch.target,
                    status.batch.mode,
                    status.batch.clear,
                  )
                }
              >
                <RotateCwIcon size={14} aria-hidden="true" /> 重试未完成的 {status.failed.length} 项
              </button>
            )}
          </section>,
          document.body,
        )}
      {conflictPrompt && (
        <TransferConflictDialog
          conflict={conflictPrompt.info}
          onResolve={conflictPrompt.resolve}
        />
      )}
    </>
  );
  return { startTransfer, transferPanel };
}
