import { transferFile } from './transfer';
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
export function useTransfer(
  kernel: FrontendKernel,
  refresh: () => void,
  setClipboard: (s: FileBrowserClipboardState | null) => void,
  setHasFiles: (s: boolean) => void,
) {
  const { bridge } = kernel;
  const active = useRef<{ job: string; cancel: boolean } | null>(null);
  const [status, setStatus] = useState<Status>();
  const [progress, setProgress] = useState<FileToolResult>({});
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
  const startTransfer = useCallback(
    async (paths: readonly string[], target: string, mode: Batch['mode'], clear = false) => {
      if (active.current) {
        kernel.ui.pushToast('请等待当前传输结束', 'warning');
        return;
      }
      const task = { job: '', cancel: false };
      active.current = task;
      const batch = { paths, target, mode, clear };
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
            const res = await transferFile(bridge, task.job, path, target, mode, () => task.cancel);
            changes.push(...(res.changes ?? []));
            done++;
            kernel.tasks.updateTask(taskId, { completed: done, detail: path });
          } catch (e) {
            failed.push(path);
            errors.push(path + ' · ' + String(e));
          }
        }
        if (done) {
          syncDisk(kernel.state, changes, [target]);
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
      }
    },
    [bridge, kernel, refresh, setClipboard, setHasFiles],
  );
  const transferPanel =
    status &&
    createPortal(
      <section className="fl-transfer" aria-label="文件传输">
        <header>
          <strong>
            {status.batch.mode === 'copy' ? '复制' : '移动'} · {status.done}/
            {status.batch.paths.length}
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
              取消
            </button>
          ) : (
            <button onClick={() => setStatus(undefined)}>关闭</button>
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
            重试未完成的 {status.failed.length} 项
          </button>
        )}
      </section>,
      document.body,
    );
  return { startTransfer, transferPanel };
}
