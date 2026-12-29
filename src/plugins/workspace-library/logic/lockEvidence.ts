import type { ArchiveInfo, ArchiveLockStatus, WorkflowProgressSnapshot } from '../types';

export type LockView = 'locked' | 'unlocked' | 'partial' | 'unknown' | 'unsupported';
export type LockResult = {
  message?: string;
  processedProjects?: number;
  skippedProjects?: number;
  projectLockStatuses?: Record<string, ArchiveLockStatus>;
  projectLockStates?: Record<string, boolean>;
  snapshot?: WorkflowProgressSnapshot | null;
};
type Evidence = ArchiveLockStatus | boolean;
export const lockKey = (path: string) => path.replaceAll('\\', '/')
  .replace(/^\/\/\?\/UNC\//i, '//').replace(/^\/\/\?\//, '').replace(/\/+$/, '').toLowerCase();

export function lockView(status?: ArchiveLockStatus | boolean): LockView {
  if (typeof status === 'boolean') return status ? 'locked' : 'unlocked';
  if (!status || typeof status.supported !== 'boolean') return 'unknown';
  if (!status.supported) return 'unsupported';
  if (status.unknown) return 'unknown';
  if (status.partial) return 'partial';
  const { locked, lockedCount, totalCount } = status;
  if (status.partial !== false || !Number.isInteger(totalCount) || totalCount <= 0 ||
      !Number.isInteger(lockedCount) || lockedCount < 0 || lockedCount > totalCount) return 'unknown';
  if (locked === true && lockedCount === totalCount) return 'locked';
  if (locked === false && lockedCount === 0) return 'unlocked';
  return 'unknown';
}

export const projectLockView = (archive?: ArchiveInfo) =>
  lockView(archive?.lockStatus ?? archive?.protectedLock);

export function withEvidence(info: ArchiveInfo, evidence: Evidence): ArchiveInfo {
  const view = lockView(evidence);
  return {
    ...info,
    lockStatus: typeof evidence === 'boolean' ? undefined : evidence,
    protectedLock: view === 'locked' ? true : view === 'unlocked' ? false : undefined,
  };
}

export function lockEvidence(result?: LockResult | null) {
  const byPath = new Map<string, Evidence>();
  for (const [path, state] of Object.entries(result?.projectLockStates ?? {})) {
    if (typeof state === 'boolean') byPath.set(lockKey(path), state);
  }
  // Detailed inspection wins, especially if an old boolean disagrees with partial/unknown.
  for (const [path, state] of Object.entries(result?.projectLockStatuses ?? {})) {
    if (state && typeof state === 'object') byPath.set(lockKey(path), state);
  }
  return byPath;
}

export function batchOutcome(result: LockResult | null | undefined, locking: boolean,
  scope: { root: string; expected: readonly string[] }) {
  const snap = result?.snapshot;
  const actual = lockEvidence(result);
  const processed = result?.processedProjects ?? snap?.counts?.processed;
  const skipped = result?.skippedProjects ?? snap?.counts?.skipped;
  const countIsValid = (n: unknown): n is number => typeof n === 'number' && Number.isInteger(n) && n >= 0;
  const message = result?.message || snap?.message;
  const target = locking ? 'locked' : 'unlocked';
  const root = lockKey(scope.root) + '/';
  const completeScope = [...actual.keys()].every(path => path.startsWith(root)) &&
    scope.expected.every(path => actual.has(lockKey(path)));
  if (snap?.status === 'failed' || snap?.status === 'cancelled')
    return { status: snap.status, message: message || '操作未完成，请查看失败明细。' };
  if (countIsValid(skipped) && skipped > 0 && countIsValid(processed)) {
    return { status: processed ? 'warning' : 'failed', message: message || (processed
      ? '部分项目未完成，请查看明细后重试。' : '没有项目成功完成操作，请查看失败明细。') };
  }
  if (processed === 0 && skipped === 0)
    return { status: 'warning', message: snap?.status === 'warning' && message ? message : '未找到可处理的归档项目。' };
  if (snap?.status === 'warning')
    return { status: 'warning', message: message || '并非所有项目都已核验，请查看明细。' };
  if ((!snap || snap.status === 'succeeded') && countIsValid(processed) && processed > 0 &&
      skipped === 0 && completeScope && actual.size === processed && [...actual.values()].every(s => lockView(s) === target))
    return { status: 'succeeded', message: message || '已核验所有已处理项目的防删锁状态。' };
  return { status: 'warning', message: '未收到完整的操作核验结果；请检查各项目的防删锁状态后重试。' };
}
