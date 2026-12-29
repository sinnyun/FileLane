import { IPC_COMMANDS } from '@shared/protocol';
import type { BridgeService } from '../services/bridge.service';
import type { TaskService } from '../services/task.service';
import type { ConflictChoice, ConflictInfo } from './TransferConflictDialog';

export type { ConflictChoice, ConflictInfo };

export async function transferFile(
  bridge: BridgeService,
  job: string,
  path: string,
  target: string,
  mode: 'copy' | 'move',
  cancelled: () => boolean,
  resolveConflict?: (info: ConflictInfo) => Promise<ConflictChoice>,
  remainingCount = 0,
) {
  const req = { op: 'transfer' as const, paths: [path], target, mode, job };
  let res = await bridge.invoke(IPC_COMMANDS.FS_TOOLS, req);
  if (res.conflict && !cancelled()) {
    const info: ConflictInfo = {
      targetPath: res.text ?? target,
      canReplace: Boolean(res.canReplace),
      canMerge: Boolean(res.canMerge),
      isDir: Boolean(res.isDir),
      srcSize: res.srcSize,
      dstSize: res.dstSize,
      srcMtime: res.srcMtime,
      dstMtime: res.dstMtime,
      remainingCount,
    };
    let choice: ConflictChoice = 'skip';
    if (resolveConflict) {
      choice = await resolveConflict(info);
    } else if (
      info.canReplace &&
      window.confirm('已存在同名文件，是否覆盖目标文件？取消将跳过此项。\n' + info.targetPath)
    ) {
      choice = 'replace';
    }
    if (choice === 'cancel') {
      throw new DOMException('已取消', 'AbortError');
    }
    if (choice === 'replace' && info.canReplace) {
      res = await bridge.invoke(IPC_COMMANDS.FS_TOOLS, { ...req, query: 'replace' });
    } else if (choice === 'merge' && info.canMerge) {
      res = await bridge.invoke(IPC_COMMANDS.FS_TOOLS, { ...req, query: 'merge' });
    } else if (choice === 'keepBoth') {
      res = await bridge.invoke(IPC_COMMANDS.FS_TOOLS, { ...req, query: 'keepBoth' });
    }
  }
  if (res.conflict) throw new Error('同名冲突，已跳过');
  return res;
}

export async function canvasTransfer(
  bridge: BridgeService,
  tasks: TaskService,
  id: string,
  path: string,
  target: string,
  copy: boolean,
) {
  const job = crypto.randomUUID();
  let stopped = false;
  tasks.setCancelHandler(id, () => {
    stopped = true;
    void bridge.invoke(IPC_COMMANDS.FS_TOOLS, { op: 'cancel', job }).catch(() => {});
  });
  let open = true;
  const timer = setInterval(() => {
    void bridge
      .invoke(IPC_COMMANDS.FS_TOOLS, { op: 'status', job })
      .then((s) => {
        if (open && s.total)
          tasks.updateTask(id, { completed: s.done, total: s.total, detail: s.text || undefined });
      })
      .catch(() => {});
  }, 250);
  try {
    const result = await transferFile(
      bridge,
      job,
      path,
      target,
      copy ? 'copy' : 'move',
      () => stopped,
    );
    if (!result.newPath) throw new Error('未收到目标文件路径');
    return { moved: true, simulated: false, newPath: result.newPath };
  } catch (e) {
    if (stopped) {
      tasks.cancelTask(id, '用户取消传输');
      throw new DOMException('已取消', 'AbortError');
    }
    throw e;
  } finally {
    open = false;
    clearInterval(timer);
    tasks.setCancelHandler(id, undefined);
  }
}
