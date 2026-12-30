import { ArchiveIcon, CheckIcon, DownloadIcon, FileTextIcon, FolderInputIcon, FolderOpenIcon, HardDriveIcon, HistoryIcon, ImageIcon, LayoutDashboardIcon, LockIcon, LockOpenIcon, PauseIcon, PlayIcon, PlusIcon, RotateCwIcon, SaveIcon, SettingsIcon, ShieldIcon, SquareIcon, TrashIcon, TriangleAlertIcon, UndoIcon, XIcon } from '@shared/icons';
import { MiddleEllipsis } from '@shared/MiddleEllipsis';
import { useEffect, useState, useRef } from 'react';
import type { Context } from 'cordis';
import { IPC_COMMANDS, IPC_EVENTS } from '@shared/protocol';
import { merge, size, total, type Entry, type Project, type Scan } from '../logic/model';
import type { useLibrary } from '../logic/store';
import { isProjectArchiveVolumeFileName } from '../logic/archive';
import { batchOutcome, lockEvidence, lockKey, lockView, projectLockView, withEvidence } from '../logic/lockEvidence';
import type {
  ArchiveLockStatus,
  ActiveMountInfo,
  WorkflowPlan,
  WorkflowProgressSnapshot,
  WorkflowTaskRecord,
} from '../types';

const presets = {
  chunk: 8,
  limit: 512,
  method: 'default',
  sequential: true,
  drive: '',
  disposal: 'keep',
  autoLock: true,
};
const key = 'filelane.library.archive';
function settings(): typeof presets {
  try {
    return { ...presets, ...JSON.parse(localStorage.getItem(key) ?? '{}') };
  } catch {
    return presets;
  }
}

const labels = {
  pack: '归档',
  append: '提交增量版本',
  reclaim: '释放本地空间',
  verify: '校验完整性',
  reconcile: '从归档重建清单',
  migrateFolio: '迁移旧 .folio-meta 数据',
  pruneOrphanThumbs: '清理过期缩略图',
  restore: '全部检出（保留归档）',
  recover: '坏包抢救',
  unpack: '退出归档',
  export: '导出归档包',
  mount: '只读挂载',
  history: '挂载全部版本',
  unmount: '卸载虚拟盘',
  extract: '检出到工作区',
  extractFolder: '检出文件夹到工作区',
  discardLocal: '放弃本地修改并恢复归档版',
  save: '另存到指定目录',
  thumb: '重建缩略图',
  clear: '清空提取缓存',
  leftover: '清理残留归档',
  lock: '开启防删锁',
  unlock: '解除防删锁',
  lockLibrary: '整库批量上锁',
  unlockLibrary: '整库批量解锁',
  exportUnlockScript: '导出独立解锁脚本',
};
export type ArchiveAction = keyof typeof labels;

const archiveActionIcons = {
  pack: ArchiveIcon, append: SaveIcon, reclaim: HardDriveIcon, verify: ShieldIcon,
  reconcile: FileTextIcon, migrateFolio: FolderInputIcon, pruneOrphanThumbs: TrashIcon,
  restore: FolderOpenIcon, recover: TriangleAlertIcon, unpack: ArchiveIcon,
  export: DownloadIcon, mount: HardDriveIcon, history: HistoryIcon, unmount: XIcon,
  extract: FolderInputIcon, extractFolder: FolderInputIcon, discardLocal: UndoIcon,
  save: SaveIcon, thumb: ImageIcon, clear: TrashIcon, leftover: TrashIcon,
  lock: LockIcon, unlock: LockOpenIcon, lockLibrary: LockIcon, unlockLibrary: LockOpenIcon,
  exportUnlockScript: DownloadIcon,
} satisfies Record<ArchiveAction, typeof ArchiveIcon>;

function archiveActionGlyph(action: ArchiveAction) {
  const Icon = archiveActionIcons[action];
  return <Icon size={14} aria-hidden="true" className="lib-action-glyph" />;
}

interface ArchiveResult {
  message?: string;
  verifiedAt?: number;
  paths?: string[];
  path?: string;
  backupPath?: string;
  engine?: string;
  version?: string;
  mounts?: string[];
  mountInfos?: ActiveMountInfo[];
  mountInfo?: ActiveMountInfo;
  count?: number;
  bytes?: number;
  cache?: string;
  reclaimedCount?: number;
  protectedCount?: number;
  skippedCount?: number;
  processedProjects?: number;
  processedFiles?: number;
  skippedProjects?: number;
  projectLockStates?: Record<string, boolean>;
  projectLockStatuses?: Record<string, ArchiveLockStatus>;
  lockStatus?: ArchiveLockStatus;
  orphans?: { relPath: string; size: number }[];
  snapshot?: WorkflowProgressSnapshot | null;
  winfsp?: {
    installed: boolean;
    version: string | null;
    path: string | null;
  };
}

interface ExtraArchiveArgs {
  autoUnmount?: boolean;
  autoLock?: boolean;
  permanent?: boolean;
  confirmedPermanent?: boolean;
  reclaimAfter?: boolean;
  unpackMode?: 'backup' | 'recycle' | 'permanent' | 'keep';
  removePaths?: string[];
  planAction?: string;
  relOverride?: string;
  pathOverride?: string;
}

export function archiveRequest(
  kernel: Context,
  action: string,
  p?: Project,
  file?: Entry,
  destination?: string,
  extra?: ExtraArchiveArgs,
) {
  return kernel.bridge.invoke(IPC_COMMANDS.LIBRARY_ARCHIVE, {
    ...settings(),
    annotations:
      (action === 'export' || action === 'saveAnnotations') && p
        ? {
            summary: p.summary,
            projectType: p.projectType,
            tags: p.tags,
            manualCover: p.manualCover,
            cover: p.cover,
            ai: p.ai,
            searches: p.searches,
            fileTags: p.fileTags,
          }
        : undefined,
    action: action === 'history' ? 'mount' : action,
    allVersions: action === 'history',
    path: extra?.pathOverride ?? p?.path ?? '',
    rel: extra?.relOverride ?? file?.relPath ?? '',
    destination: destination ?? '',
    autoUnmount: extra?.autoUnmount ?? false,
    autoLock: extra?.autoLock ?? settings().autoLock,
    permanent: extra?.permanent ?? false,
    confirmedPermanent: extra?.confirmedPermanent ?? false,
    reclaimAfter: extra?.reclaimAfter ?? false,
    unpackMode: extra?.unpackMode ?? '',
    removePaths: extra?.removePaths ?? [],
    planAction: extra?.planAction ?? '',
  }) as Promise<ArchiveResult>;
}

function normalizePathKey(raw: string): string {
  return raw.replaceAll('\\', '/').replace(/\/+$/, '').toLowerCase();
}

function needsPreflightPlan(action: ArchiveAction, reclaimAfter: boolean) {
  return (
    ['append', 'reclaim', 'unpack', 'leftover', 'pruneOrphanThumbs'].includes(action) ||
    (action === 'pack' && reclaimAfter)
  );
}

export function useArchive(
  kernel: Context,
  store: ReturnType<typeof useLibrary>,
  onOpenTools?: () => void,
  modeFor: (project: Project) => 'local' | 'primary' | 'replica' | 'auto' = () => 'local',
) {
  const [options, setOptions] = useState(settings);
  const [stats, setStats] = useState<ArchiveResult>();
  const [mountInfos, setMountInfos] = useState<ActiveMountInfo[]>([]);
  const [dialog, show] = useState(false);

  const [job, setJob] = useState<{
    items: Project[];
    action: ArchiveAction;
    keep?: boolean;
    file?: Entry;
    folderRel?: string;
    libraryRoot?: string;
    libraryName?: string;
  }>();

  // Transparent preflight plan + per-dialog safety state
  const [plan, setPlan] = useState<WorkflowPlan | null>(null);
  const [planLoading, setPlanLoading] = useState(false);
  const [orphanPreview, setOrphanPreview] = useState<{ relPath: string; size: number }[] | null>(
    null,
  );
  const [selectedRemovals, setSelectedRemovals] = useState<string[]>([]);
  const [reclaimAfterCommit, setReclaimAfterCommit] = useState(false);
  const [deleteMode, setDeleteMode] = useState<'recycle' | 'permanent'>('recycle');
  const [unpackMode, setUnpackMode] = useState<'backup' | 'recycle' | 'permanent' | 'keep'>(
    'backup',
  );
  const [autoUnmount, setAutoUnmount] = useState(true);
  const [confirmedPermanent, setConfirmedPermanent] = useState(false);
  const [deleteFilter, setDeleteFilter] = useState('');

  // Independent Progress Center state
  const [workflowTasks, setWorkflowTasks] = useState<WorkflowTaskRecord[]>([]);
  const [progressOpen, setProgressOpen] = useState(false);

  const stop = useRef(false);
  const hasQueueControls = useRef(true);
  const pause = useRef(false);
  const [paused, setPaused] = useState(false);
  const [cancelled, setCancelled] = useState(false);
  const [retry, setRetry] = useState<typeof job>();
  const [running, setRunning] = useState(false);
  const [report, reportResult] = useState('');

  function change(patch: Partial<typeof presets>) {
    const next = { ...options, ...patch };
    setOptions(next);
    localStorage.setItem(key, JSON.stringify(next));
  }

  function upsertTask(record: WorkflowTaskRecord) {
    setWorkflowTasks((prev) => {
      const idx = prev.findIndex((t) => t.taskId === record.taskId);
      if (idx === -1) return [record, ...prev].slice(0, 30);
      const copy = [...prev];
      copy[idx] = { ...copy[idx], ...record };
      return copy;
    });
  }

  async function refreshMountStatus() {
    try {
      const res = await archiveRequest(kernel, 'status');
      setStats(res);
      if (Array.isArray(res?.mountInfos)) setMountInfos(res.mountInfos);
    } catch {
      // ignore in web/test mode
    }
  }

  async function status() {
    show(true);
    try {
      const res = await archiveRequest(kernel, 'status');
      setStats(res);
      if (Array.isArray(res?.mountInfos)) setMountInfos(res.mountInfos);
    } catch (e) {
      reportResult(String(e));
    }
  }

  function actionBlockReason(p: Project, action: ArchiveAction): string | undefined {
    const mode = modeFor(p);
    const checkout = ['restore', 'extract', 'extractFolder'].includes(action);
    if (checkout && mode !== 'local') {
      const role = mode === 'primary' ? '同步主机' : mode === 'replica' ? '同步只读副本' : '自动同步模式';
      return role + '不允许直接检出到项目目录，避免同步软件传播工作文件。' +
        (p.catalogOutOfSync || p.delta?.missing || p.conflicts?.length
          ? '清单和分卷正常后，可只读挂载或将选定文件另存到库外。'
          : '可只读挂载，或选中文件后另存到库外目录。');
    }
    if (p.catalogIntegrity && !['reconcile', 'verify', 'unmount', 'unlock'].includes(action))
      return 'FileLane 清单不完整。请先从归档重建清单。';
    if (p.delta?.missing && !['recover', 'save', 'unmount', 'reconcile'].includes(action))
      return '归档分卷缺失或不连续。请先确认分卷已同步完整。';
    if (p.catalogOutOfSync && !['reconcile', 'verify', 'unmount', 'recover', 'unlock'].includes(action))
      return '归档清单与分卷不一致。请先从归档重建清单。';
    if (['verify', 'mount', 'history', 'unmount', 'save', 'export', 'unlock'].includes(action)) return;
    if (p.conflicts?.length) return '发现归档冲突，请先到「库管理 → 归档冲突与同步」核对。';
    if (mode === 'replica') return '当前为同步只读副本，此操作需在主机上执行。';
    if (mode === 'auto') return '当前由自动同步管理写入。请先检查库的同步设置。';
    if (mode === 'primary' && !['pack', 'append', 'reconcile', 'thumb', 'migrateFolio', 'pruneOrphanThumbs'].includes(action))
      return '同步主机已停用此操作，以免文件变更传播至其他电脑。';
  }

  function openConfirm(nextJob: NonNullable<typeof job>) {
    const reason = nextJob.items.map(p => actionBlockReason(p, nextJob.action)).find(Boolean);
    if (reason) {
      reportResult(reason);
      return;
    }
    if (['pack', 'append'].includes(nextJob.action) && nextJob.items.some(p => modeFor(p) !== 'local')) {
      nextJob = { ...nextJob, keep: true };
    }
    const willReclaim =
      (nextJob.action === 'pack' || nextJob.action === 'append') &&
      !nextJob.keep &&
      options.disposal !== 'keep';
    setJob(nextJob);
    setPlan(null);
    setOrphanPreview(null);
    setPlanLoading(nextJob.items.length === 1 && needsPreflightPlan(nextJob.action, willReclaim));
    setConfirmedPermanent(false);
    setDeleteFilter('');
    setAutoUnmount(true);
    setDeleteMode(
      nextJob.action === 'pack' || nextJob.action === 'append'
        ? options.disposal === 'delete'
          ? 'permanent'
          : 'recycle'
        : 'recycle',
    );
    setReclaimAfterCommit(willReclaim);
    setUnpackMode('backup');
    setSelectedRemovals(
      nextJob.action === 'append' && nextJob.items.length === 1
        ? [...(nextJob.items[0].markedRemove ?? [])]
        : [],
    );
  }

  // Fetch transparent preflight plan whenever confirmation opens for a single project.
  useEffect(() => {
    if (!job || job.items.length !== 1) return;
    const target = job.items[0];
    if (!needsPreflightPlan(job.action, reclaimAfterCommit && !job.keep)) {
      return;
    }
    let live = true;
    const req =
      job.action === 'pruneOrphanThumbs'
        ? Promise.resolve(archiveRequest(kernel, 'inspectOrphanThumbs', target)).then((res) => {
            if (live && Array.isArray(res?.orphans)) setOrphanPreview(res.orphans);
          })
        : Promise.resolve(
            archiveRequest(kernel, 'plan', target, undefined, undefined, {
              planAction: job.action,
            }),
          ).then((res) => {
            if (live && res && typeof res === 'object' && 'deletable' in res) {
              setPlan(res as unknown as WorkflowPlan);
            }
          });
    void req
      .catch(() => {})
      .finally(() => {
        if (live) setPlanLoading(false);
      });
    return () => {
      live = false;
    };
  }, [job, kernel, reclaimAfterCommit]);

  function findMountFor(p: Project): ActiveMountInfo | undefined {
    const k = normalizePathKey(p.path);
    return mountInfos.find((m) => normalizePathKey(m.path) === k);
  }

  async function readLock(p: Project) {
    try { return (await archiveRequest(kernel, 'lockStatus', p))?.lockStatus; }
    catch { return undefined; }
  }

  function applySingle(p: Project, evidence: ArchiveLockStatus) {
    store.patch([p], current => ({
      archiveInfo: current.archiveInfo ? withEvidence(current.archiveInfo, evidence) : undefined,
    }));
  }

  async function execute() {
    if (!job || running) return;
    const { items, action, file, folderRel, libraryRoot, libraryName } = job;
    const chosenReclaimAfter = reclaimAfterCommit && !job.keep;
    const chosenDeleteMode = deleteMode;
    const chosenUnpackMode = unpackMode;
    const chosenAutoUnmount = autoUnmount;
    const chosenRemovals = [...selectedRemovals];
    const chosenConfirmedPermanent = confirmedPermanent;

    hasQueueControls.current = !['lock', 'unlock', 'lockLibrary', 'unlockLibrary'].includes(action) ||
      items.length > 1;
    setJob(undefined);
    stop.current = false;
    pause.current = false;
    setPaused(false);
    setCancelled(false);
    setRetry(undefined);
    setRunning(true);
    if (
      (items.length > 0 && action !== 'mount' && action !== 'unmount') ||
      action === 'lockLibrary' ||
      action === 'unlockLibrary'
    ) {
      setProgressOpen(true);
    }

    let completed = 0;
    const task = kernel.tasks.startTask({
      category: 'other',
      title: labels[action],
      total: Math.max(1, items.length),
    });
    let failed = false;
    let active = true;
    let currentLocalTaskId = '';
    let currentStartedAt = Date.now();
    let stage = '';
    let progressPath = '';
    let lockProgressClosed = false;
    const singleLock = action === 'lock' || action === 'unlock';
    const trackLock = singleLock || action === 'lockLibrary' || action === 'unlockLibrary';

    const disposeProgress = kernel.on(IPC_EVENTS.LIBRARY_PROGRESS, (payload) => {
      if (!active || !stage || pause.current || stop.current) return;
      const snap = payload?.snapshot as WorkflowProgressSnapshot | null | undefined;
      if (trackLock && (lockProgressClosed || !snap || snap.workflow !== action ||
          lockKey(snap.projectPath ?? '') !== lockKey(progressPath) || snap.updatedAt < currentStartedAt)) return;
      if (snap && snap.status && snap.status !== 'idle') {
        if (currentLocalTaskId) {
          upsertTask({
            ...snap,
            taskId: currentLocalTaskId,
            startedAt: currentStartedAt,
          });
        }
      }
      const detail = snap?.message || payload?.message;
      if (detail) {
        kernel.tasks.updateTask(task, { detail });
        store.setStatus(stage + ' · ' + detail);
      }
    });

    try {
      if (action === 'clear') {
        setStats(await archiveRequest(kernel, 'clear'));
        return;
      }
      if (
        (action === 'lockLibrary' ||
          action === 'unlockLibrary' ||
          action === 'exportUnlockScript') &&
        libraryRoot
      ) {
        let scriptDest: string | undefined;
        if (action === 'exportUnlockScript') {
          const picked = await kernel.bridge.invoke(IPC_COMMANDS.HOST_PICK_DIRECTORY, {
            title: '选择独立解锁脚本 (.cmd) 的导出目录',
          });
          if (!picked.path) return;
          scriptDest = picked.path;
        }
        currentStartedAt = Date.now();
        currentLocalTaskId = `ui_${action}_${currentStartedAt}`;
        progressPath = libraryRoot;
        stage = labels[action] + ' · ' + (libraryName || libraryRoot);
        store.setStatus(stage);
        upsertTask({
          taskId: currentLocalTaskId,
          workflow: action,
          title: labels[action],
          projectName: libraryName || libraryRoot,
          projectPath: libraryRoot,
          status: 'running',
          message: '正在处理整库归档锁…',
          currentStep: 0,
          steps: [],
          counts: { total: 0, processed: 0, protected: 0, reclaimed: 0, skipped: 0, conflicts: 0 },
          issues: [],
          nextAction: null,
          updatedAt: currentStartedAt,
          startedAt: currentStartedAt,
        });
        const res = await archiveRequest(kernel, action, undefined, undefined, scriptDest, {
          pathOverride: libraryRoot,
        });
        lockProgressClosed = true;
        const lockingBatch = action === 'lockLibrary' || action === 'unlockLibrary';
        const targets = store.libs.find(l => lockKey(l.path) === lockKey(libraryRoot))
          ?.projects.filter(p => p.archive) ?? [];
        const outcome = lockingBatch ? batchOutcome(res, action === 'lockLibrary', {
          root: libraryRoot, expected: targets.map(p => p.path),
        }) : {
          status: res?.snapshot?.status ?? 'succeeded',
          message: res?.message || res?.snapshot?.message || labels[action] + '完成',
        };
        const { status, message: msg } = outcome;
        // A resolved IPC call need not mean a successful operation.
        if (status !== 'succeeded') {
          failed = true;
          setRetry(job);
          if (status === 'cancelled' || (status === 'warning' && res?.processedProjects === 0 && res?.skippedProjects === 0)) {
            kernel.tasks.cancelTask(task, msg);
          } else {
            kernel.tasks.failTask(task, msg);
          }
        } else {
          kernel.tasks.updateTask(task, { detail: msg });
        }
        const finishedAt = Date.now();
        const snap = res?.snapshot;
        const retryHint = status === 'succeeded' ? snap?.nextAction : {
          message: snap?.nextAction?.message || '检查明细后，可重新核验并执行此操作。',
          action: 'retry', label: '重试',
        };
        upsertTask({
          workflow: action, title: labels[action],
          projectName: libraryName || libraryRoot, projectPath: libraryRoot,
          steps: [], currentStep: 0, issues: [],
          counts: {
            total: (res?.processedProjects ?? 0) + (res?.skippedProjects ?? 0),
            processed: res?.processedProjects ?? 0, protected: 0, reclaimed: 0,
            skipped: res?.skippedProjects ?? 0, conflicts: 0,
          },
          ...snap,
          taskId: currentLocalTaskId, status, message: msg, nextAction: retryHint,
          ...(lockingBatch && snap?.steps ? { steps: snap.steps.map(step =>
            step.status === 'active' ? { ...step, status: status === 'failed' ? 'failed' as const : 'warning' as const } : step) } : {}),
          startedAt: currentStartedAt, updatedAt: finishedAt, finishedAt,
        });
        if (lockingBatch) {
          const evidence = lockEvidence(res);
          // Older or incomplete IPC results: refresh only missing known cards; this readback
          // cannot promote an unverified *operation* to a successful batch.
          for (const p of targets) {
            const path = lockKey(p.path);
            if (evidence.has(path)) continue;
            const inspected = await readLock(p);
            if (inspected) evidence.set(path, inspected);
          }
          store.patch(targets.filter(p => evidence.has(lockKey(p.path))), current => ({
            archiveInfo: current.archiveInfo
              ? withEvidence(current.archiveInfo, evidence.get(lockKey(current.path))!)
              : current.archiveInfo,
          }));
        }
        store.setStatus(msg);
        return;
      }
      let destination: string | undefined;
      if (
        action === 'export' ||
        action === 'save' ||
        (action === 'unpack' && chosenUnpackMode === 'backup')
      ) {
        const picked = await kernel.bridge.invoke(IPC_COMMANDS.HOST_PICK_DIRECTORY, {
          title:
            action === 'unpack'
              ? '选择存放旧 .zpaq 归档分卷的外部备份目录'
              : labels[action],
        });
        if (!picked.path) return;
        destination = picked.path;
      }

      const failures: string[] = [];
      const retryItems: Project[] = [];

      for (const p of items) {
        while (pause.current && !stop.current)
          await new Promise((resolve) => setTimeout(resolve, 150));
        if (stop.current) break;

        const title =
          labels[action] + ' · ' + (completed + 1) + ' / ' + items.length + ' · ' + p.name;
        stage = title;
        progressPath = p.path;
        lockProgressClosed = false;
        store.setStatus(title);

        currentStartedAt = Date.now();
        currentLocalTaskId = `ui_${action}_${currentStartedAt}_${completed}`;
        upsertTask({
          taskId: currentLocalTaskId,
          workflow: action,
          title: labels[action],
          projectName: p.name,
          projectPath: p.path,
          status: 'running',
          message: '正在准备执行…',
          currentStep: 0,
          steps: [],
          counts: { total: 0, processed: 0, protected: 0, reclaimed: 0, skipped: 0, conflicts: 0 },
          issues: [],
          nextAction: null,
          updatedAt: currentStartedAt,
          startedAt: currentStartedAt,
        });

        let message = labels[action];
        let committed = false;
        try {
          const isPermanent =
            (action === 'reclaim' || action === 'leftover')
              ? chosenDeleteMode === 'permanent'
              : action === 'unpack'
                ? chosenUnpackMode === 'permanent'
                : chosenReclaimAfter && chosenDeleteMode === 'permanent';

          const result = await archiveRequest(kernel, action, p, file, destination, {
            autoUnmount: chosenAutoUnmount,
            autoLock: modeFor(p) === 'local' ? options.autoLock : false,
            permanent: isPermanent,
            confirmedPermanent: isPermanent ? chosenConfirmedPermanent : false,
            reclaimAfter:
              (action === 'pack' || action === 'append') && chosenReclaimAfter,
            unpackMode: action === 'unpack' ? chosenUnpackMode : undefined,
            removePaths: action === 'append' ? chosenRemovals : undefined,
            relOverride: action === 'extractFolder' ? folderRel : undefined,
          });
          lockProgressClosed = true;
          if (singleLock) {
            const evidence = result?.lockStatus;
            if (evidence) applySingle(p, evidence);
            if (!evidence || lockView(evidence) !== (action === 'lock' ? 'locked' : 'unlocked') ||
                (result.snapshot && result.snapshot.status !== 'succeeded')) {
              throw new Error(evidence?.reason || (result?.snapshot?.status === 'failed' ? result.snapshot.message : '') ||
                '未核验全部防删锁状态，不能确认操作成功。');
            }
          }
          message = result?.message || labels[action];
          committed = true;

          if (result?.snapshot) {
            upsertTask({
              ...result.snapshot,
              taskId: currentLocalTaskId,
              startedAt: currentStartedAt,
              finishedAt: Date.now(),
            });
          } else {
            upsertTask({
              taskId: currentLocalTaskId,
              workflow: action,
              title: labels[action],
              projectName: p.name,
              projectPath: p.path,
              status: 'succeeded',
              message,
              currentStep: 0,
              steps: [],
              counts: {
                total: result?.count ?? 0,
                processed: result?.count ?? 0,
                protected: result?.protectedCount ?? 0,
                reclaimed: result?.reclaimedCount ?? 0,
                skipped: result?.skippedCount ?? 0,
                conflicts: 0,
              },
              issues: [],
              nextAction: null,
              updatedAt: Date.now(),
              startedAt: currentStartedAt,
              finishedAt: Date.now(),
            });
          }

          if (action === 'verify' && result?.verifiedAt) {
            store.patch([p], (current) => ({
              archiveInfo: current.archiveInfo
                ? { ...current.archiveInfo, verifiedAt: result.verifiedAt }
                : undefined,
            }));
          }
          if (action === 'append' && chosenRemovals.length) {
            store.patch([p], (current) => ({
              markedRemove: (current.markedRemove ?? []).filter(
                (r) => !chosenRemovals.includes(r),
              ),
            }));
          }
          if (action === 'mount' || action === 'history' || action === 'unmount') {
            await refreshMountStatus();
          }
        } catch (error) {
          lockProgressClosed = true;
          if (singleLock) {
            const actual = await readLock(p);
            if (actual) applySingle(p, actual);
          }
          const errMsg = String(error);
          failures.push(p.name + ' · ' + errMsg);
          if (!committed) retryItems.push(p);
          const snap = (await kernel.bridge
            .invoke(IPC_COMMANDS.LIBRARY_PROGRESS_SNAPSHOT, {})
            .catch(() => null)) as WorkflowProgressSnapshot | null;
          if (snap && lockKey(snap.projectPath ?? '') === lockKey(p.path) && snap.status === 'failed' &&
              (!singleLock || (snap.workflow === action && snap.updatedAt >= currentStartedAt))) {
            upsertTask({
              ...snap,
              taskId: currentLocalTaskId,
              startedAt: currentStartedAt,
              finishedAt: Date.now(),
            });
          } else {
            upsertTask({
              taskId: currentLocalTaskId,
              workflow: action,
              title: labels[action],
              projectName: p.name,
              projectPath: p.path,
              status: 'failed',
              message: errMsg,
              currentStep: 0,
              steps: [],
              counts: {
                total: 0,
                processed: 0,
                protected: 0,
                reclaimed: 0,
                skipped: 0,
                conflicts: 0,
              },
              issues: [{ kind: 'error', path: p.name, message: errMsg }],
              nextAction: {
                message: singleLock ? '检查目录与分卷的权限后可重试。' : '本次操作已中止，源文件未受损；处理问题后可重试',
                action: 'retry',
                label: '重试',
              },
              updatedAt: Date.now(),
              startedAt: currentStartedAt,
              finishedAt: Date.now(),
            });
          }
        }

        if (
          !singleLock && !['verify', 'save', 'export', 'mount', 'history', 'unmount'].includes(action)
        ) {
          try {
            const scanned = (await kernel.bridge.invoke(IPC_COMMANDS.LIBRARY_SCAN, {
              path: p.path,
              root: false,
            })) as Scan;
            store.patch([p], (current) => merge(current.path, scanned, current));
          } catch (error) {
            failures.push(p.name + ' · 索引刷新失败 · ' + String(error));
          }
        }
        completed++;
        kernel.tasks.updateTask(task, { completed, detail: p.name });
        store.setStatus(message + ' · ' + completed + ' / ' + items.length);
      }

      if (failures.length) {
        failed = true;
        if (retryItems.length) setRetry({ ...job, items: retryItems });
        const failureReport = failures.join('\n');
        if (!stop.current) kernel.tasks.failTask(task, failureReport);
        reportResult(failureReport);
        store.setStatus(
          '已处理 ' + completed + ' 项 · ' + failures.length + ' 个错误 · ' + failures[0],
        );
      }
    } catch (e) {
      lockProgressClosed = true;
      if (currentLocalTaskId && (action === 'lockLibrary' || action === 'unlockLibrary')) {
        const finishedAt = Date.now();
        setWorkflowTasks((prev) =>
          prev.map((entry) =>
            entry.taskId === currentLocalTaskId
              ? {
                  ...entry,
                  status: 'failed',
                  message: String(e),
                  nextAction: { message: '检查权限后可重试。', action: 'retry', label: '重试' },
                  steps: entry.steps.map((step) =>
                    step.status === 'active' ? { ...step, status: 'failed', detail: String(e) } : step,
                  ),
                  updatedAt: finishedAt,
                  finishedAt,
                }
              : entry,
          ),
        );
      }
      setRetry({ ...job, items: items.slice(completed) });
      failed = true;
      kernel.tasks.failTask(task, String(e));
      store.setStatus('已完成 ' + completed + ' 项，任务停止 · ' + String(e));
      reportResult(String(e));
    } finally {
      active = false;
      disposeProgress();
      if (stop.current) {
        kernel.tasks.cancelTask(task);
        store.setStatus('已停止后续操作 · ' + completed + ' / ' + items.length);
      } else if (!failed) {
        kernel.tasks.completeTask(task);
      }
      setRunning(false);
    }
  }

  function triggerNextAction(task: WorkflowTaskRecord, action: string) {
    if (action === 'retry' && (task.workflow === 'lockLibrary' || task.workflow === 'unlockLibrary')) {
      const lib = store.libs.find(l => lockKey(l.path) === lockKey(task.projectPath));
      if (lib) {
        reportResult('');
        openConfirm({ items: [], action: task.workflow, libraryRoot: lib.path, libraryName: lib.name });
      }
      return;
    }
    if (action === 'retry' && (task.workflow === 'lock' || task.workflow === 'unlock')) {
      const item = store.libs.flatMap(l => l.projects).find(p => lockKey(p.path) === lockKey(task.projectPath));
      if (item) {
        reportResult('');
        openConfirm({ items: [item], action: task.workflow });
      }
      return;
    }
    if (action === 'retry' && retry) {
      reportResult('');
      openConfirm(retry);
      return;
    }
    const targetProject = store.libs
      .flatMap((l) => l.projects)
      .find((item) => normalizePathKey(item.path) === normalizePathKey(task.projectPath));
    if (!targetProject) return;
    if (
      action === 'reclaim' ||
      action === 'append' ||
      action === 'mount' ||
      action === 'unmount' ||
      action === 'reconcile' ||
      action === 'leftover'
    ) {
      openConfirm({ items: [targetProject], action });
    }
  }

  const button = (
    action: ArchiveAction,
    items: Project[],
    file?: Entry,
    extraClass?: string,
  ) => {
    const reason = items.map(p => actionBlockReason(p, action)).find(Boolean);
    return <button
      key={action}
      className={extraClass}
      disabled={running || store.busy || !items.length || !!reason}
      title={reason}
      onClick={() => openConfirm({ items, action, file })}
    >
      {archiveActionGlyph(action)} {labels[action]}
    </button>;
  };

  function panel(p: Project) {
    const delta = p.delta;
    const archive = p.archiveInfo;
    const lockState = projectLockView(archive);
    const bytes = archive?.archiveBytes ?? 0;
    const original = p.catalogIntegrity ? 0 : total(p.files);
    const integrity = p.catalogIntegrity;
    const checkoutReason = actionBlockReason(p, 'restore');
    const activeMount = findMountFor(p);
    const markedCount = p.markedRemove?.length ?? 0;
    const pendingCommitCount =
      (delta?.added.length ?? 0) + (delta?.modified.length ?? 0) + markedCount;
    const syncedCount = delta?.clean.length ?? 0;

    return (
      <section className="archive-panel lib-inspector-card" aria-label="归档仓">
        <div className="lib-inspector-heading lib-inspector-archive-heading">
          <strong><ArchiveIcon size={14} aria-hidden="true" className="lib-action-glyph" /> 归档仓 · ZPAQ</strong>
          {p.archive && (
            <small>
              v{archive?.versions ?? 1} · {archive?.volumeCount ?? 1} 卷
            </small>
          )}
        </div>

        {modeFor(p) !== 'local' && (
          <small>{modeFor(p) === 'auto' ? '原归档自动更新已开启 · 选中文件后使用「本地编辑」，保存稳定后自动增量写回' : modeFor(p) === 'primary' ? '同步主机 · 保留工作文件，不自动上锁' : '同步只读副本 · 可挂载或另存到库外'}</small>
        )}
        {!!p.conflicts?.length && (
          <div className="lib-alert-danger">
            发现 {p.conflicts.length} 个疑似冲突副本，已暂停归档写入。请打开「库管理 → 归档冲突与同步」。
          </div>
        )}
        {/* 1. 状态总览与挂载条 */}
        {p.catalogOutOfSync && (
          <div className="lib-alert-danger" role="alert">
            {integrity ? <>
              <p><b>FileLane 清单不完整</b></p>
              <p>当前清单：{integrity.actualFileCount} 项（{size(integrity.actualBytes)}）。
                归档记录：{integrity.expectedFileCount == null ? '数量未知' : integrity.expectedFileCount + ' 项'}
                {integrity.expectedBytes != null && '（' + size(integrity.expectedBytes) + '）'}。</p>
              <p>列表只显示可读取的条目，不代表归档内只有这些文件。重建将核验 .zpaq 分卷并更新 FileLane 自己的清单，不需要旧项目清单。</p>
            </> : <p>
              <b>检测到归档分卷外部变更：</b>
              {p.driftReason || '磁盘 .zpaq 分卷与当前清单不一致，已暂停写入与清理操作以防数据错乱。'}
            </p>}
            {button('reconcile', [p], undefined, 'primary')}
          </div>
        )}

        {activeMount && (
          <div className="lib-mount-banner">
            <small>
              <b>只读虚拟盘已挂载</b>
              {activeMount.drive ? ` (${activeMount.drive})` : ''}
              {activeMount.allVersions ? ' · 全部历史版本' : ' · 仅最新版'}
              <br />
              只读浏览与复制，卸载不会删除任何文件
            </small>
            {button('unmount', [p])}
          </div>
        )}

        {p.archive ? (
          <>
            <div className="lib-inspector-archive-meta">
              <small>归档文件</small>
              <small title={p.archive}><MiddleEllipsis text={p.archive}/></small>
              <small>
              {size(bytes)}
              {original > 0
                ? ' · 节省 ' + Math.max(0, Math.round(100 * (1 - bytes / original))) + '%'
                : ''}
              {archive?.verifiedAt
                ? ' · 校验于 ' + new Date(archive.verifiedAt).toLocaleString()
                : ''}
              </small>
            </div>

            <div
              className={
                lockState === 'locked'
                  ? 'lib-lock-banner is-locked'
                  : lockState === 'partial' || lockState === 'unknown'
                    ? 'lib-lock-banner is-warning'
                    : 'lib-lock-banner'
              }
            >
              <small>
                <b>{{
                  locked: <><LockIcon size={14} /> NTFS 防删锁已开启</>,
                  unlocked: <><LockOpenIcon size={14} /> 归档未上防删锁</>,
                  partial: <><TriangleAlertIcon size={14} /> 防删锁只部分生效</>,
                  unknown: <><TriangleAlertIcon size={14} /> 防删锁状态待核验</>,
                  unsupported: '当前位置不支持防删锁',
                }[lockState]}</b>
                <br />
                {archive?.lockStatus?.reason || {
                  locked: '允许读取与同步上传，已保护的分卷不能被删除、修改或重命名。',
                  unlocked: '开启后可防止误删归档分卷。',
                  partial: '项目目录和分卷的权限不一致。可重新上锁，或在迁移前重新解除。',
                  unknown: '尚未确认目录和全部分卷的权限；建议先核验后再迁移项目。',
                  unsupported: '请检查存储位置和文件系统。',
                }[lockState]}
              </small>
              {lockState === 'unknown' && (
                <button
                  type="button"
                  className="primary"
                  disabled={store.busy || running}
                  title="只读检测磁盘分卷与目录的 NTFS 权限状态，不修改任何文件"
                  onClick={() => void store.update([p], true)}
                >
                  <ShieldIcon size={14} aria-hidden="true" className="lib-action-glyph" /> 立即核验权限
                </button>
              )}
              {lockState !== 'unsupported' && <>
                {lockState !== 'locked' && button('lock', [p])}
                {lockState !== 'unlocked' && button('unlock', [p])}
              </>}
            </div>

            <div className="lib-inspector-subsection" aria-label="同步与归档状态">
              <h4><RotateCwIcon size={14} aria-hidden="true" className="lib-action-glyph" /> 同步与归档状态</h4>
            {!integrity && delta && (pendingCommitCount || syncedCount || delta.missing || delta.removed?.length ? (
              <div className="lib-state-box">
                {delta.missing && (
                  <p className="lib-warn">
                    分卷缺失或编号不连续，清单记录 {archive?.volumeCount ?? 1} 卷。请检查同步状态或备份。
                  </p>
                )}
                {(
                  [
                    ['本地新增（待提交）', delta.added, PlusIcon],
                    ['本地已修改（受保护 · 待提交）', delta.modified, ShieldIcon],
                    ['已同步副本（与归档一致 · 可释放空间）', delta.clean, CheckIcon],
                    ['本地缺失 / 候选移除', delta.removed ?? [], TriangleAlertIcon],
                  ] as const
                ).map(([label, list, StatusIcon]) => (
                  <details key={label}>
                    <summary>
                      <StatusIcon size={14} aria-hidden="true" className="lib-action-glyph" /> {label} {list.length} · {size(total(list))}
                    </summary>
                    {list.slice(0, 80).map((v) => (
                      <div key={v.relPath} className="lib-file-line">
                        <MiddleEllipsis text={v.relPath}/>
                      </div>
                    ))}
                    {list.length > 80 && <small>…另有 {list.length - 80} 个文件</small>}
                  </details>
                ))}
                {markedCount > 0 && (
                  <small className="lib-warn">
                    已标记下版逻辑移除：{markedCount} 个文件（旧版本仍保留）
                  </small>
                )}
              </div>
            ) : (
              <small>本地变更 0 项 · 已同步副本 0 项</small>
            ))}

            <div className="lib-inspector-actions">
              <button
                disabled={store.busy || running}
                onClick={() => void store.update([p], true)}
              >
                <RotateCwIcon size={14} aria-hidden="true" className="lib-action-glyph" /> 刷新状态
              </button>
              {pendingCommitCount > 0 && button('append', [p], undefined, 'primary')}
              {syncedCount > 0 &&
                button(
                  'reclaim',
                  [p],
                  undefined,
                  pendingCommitCount === 0 ? 'primary' : undefined,
                )}
            </div>
            {!integrity && pendingCommitCount === 0 && syncedCount > 0 && (
              <small>
                当前没有新增或修改的文件，无需提交新版本；{syncedCount} 个未修改副本可直接「释放本地空间」。
              </small>
            )}
            </div>
            {!activeMount && (
              <div className="lib-inspector-subsection" aria-label="挂载与历史版本">
                <h4><HistoryIcon size={14} aria-hidden="true" className="lib-action-glyph" /> 挂载与历史版本</h4>
                <div className="lib-inspector-actions">
                {button('mount', [p])}
                {button('history', [p])}
                </div>
              </div>
            )}

            {/* 3. 检出与退出归档区 */}
            <details className="lib-maint-details lib-inspector-subsection">
              <summary><FolderOpenIcon size={14} aria-hidden="true" className="lib-action-glyph" /> 检出与退出归档</summary>
              <div className="lib-inspector-actions">
                {button('restore', [p])}
                {button('unpack', [p], undefined, 'danger')}
              </div>
              {checkoutReason && <small>{checkoutReason}</small>}
            </details>

            {/* 4. 维护与迁移折叠区 */}
            <details className="lib-maint-details lib-inspector-subsection">
              <summary><SettingsIcon size={14} aria-hidden="true" className="lib-action-glyph" /> 维护、校验与旧数据迁移</summary>
              <div className="lib-inspector-actions">
                {button('verify', [p])}
                {button('reconcile', [p])}
                {button('export', [p])}
                {button('pruneOrphanThumbs', [p])}
                {button('recover', [p])}
                {p.hasFolioMeta && button('migrateFolio', [p])}
              </div>
            </details>
          </>
        ) : (
          <>
            <div className="lib-row">
              {p.artifacts?.length ? (
                p.restored ? (
                  button('leftover', [p])
                ) : (
                  <small>检测到同名归档，缺少还原记录，已禁止覆盖和清理。</small>
                )
              ) : (
                button('pack', [p], undefined, 'primary')
              )}
            </div>
            {p.hasFolioMeta && (
              <div className="lib-row">
                {button('migrateFolio', [p])}
                {p.folioMigrated && <small>已迁移过旧数据</small>}
              </div>
            )}
          </>
        )}
      </section>
    );
  }

  // Compute itemized permanent-delete list for the 4-layer safety guard
  const isPermanentSelected =
    !!job &&
    (((job.action === 'reclaim' || job.action === 'leftover') && deleteMode === 'permanent') ||
      (job.action === 'unpack' && unpackMode === 'permanent') ||
      ((job.action === 'pack' || job.action === 'append') &&
        reclaimAfterCommit &&
        !job.keep &&
        deleteMode === 'permanent'));

  const deletableItems = plan?.deletable ?? [];
  const filteredDeletable = deleteFilter.trim()
    ? deletableItems.filter((item) =>
        item.relPath.toLowerCase().includes(deleteFilter.trim().toLowerCase()),
      )
    : deletableItems;
  const protectedItems = plan?.protected ?? [];

  const confirmDisabled =
    planLoading || (isPermanentSelected && !confirmedPermanent);

  const controls = (
    <>
      {dialog && (
        <div className="lib-overlay">
          <div role="dialog" className="lib-dialog-wide">
            <div className="lib-row">
              <strong><SettingsIcon size={14} aria-hidden="true" className="lib-action-glyph" /> ZPAQ 归档策略与缓存</strong>
              <button onClick={() => show(false)}><XIcon size={14} aria-hidden="true" className="lib-action-glyph" /> 关闭</button>
            </div>
            <small>
              {stats?.engine ??
                '未检测到 zpaqfranz 引擎，请点击下方「打开工具管理」一键安装或导入'}
            </small>
            {stats?.version && (
              <small>zpaqfranz {stats.version} · 分卷备份要求 65.11 或更新版本</small>
            )}
            <small>
              WinFsp 虚拟挂载驱动：
              {stats?.winfsp?.installed
                ? `已安装${stats.winfsp.version ? ` (${stats.winfsp.version})` : ''}`
                : '未安装（只读挂载需要 WinFsp）'}
            </small>
            {onOpenTools && (
              <button
                onClick={() => {
                  show(false);
                  onOpenTools();
                }}
              >
                <SettingsIcon size={14} aria-hidden="true" className="lib-action-glyph" /> 打开工具管理（安装 / 配置）
              </button>
            )}
            {stats?.mounts?.map((path) => (
              <small key={path}>已挂载只读盘 · {path}</small>
            ))}
            <label>
              分卷大小上限（GB）
              <input
                type="number"
                min=".25"
                max="1024"
                step=".25"
                value={options.chunk}
                onChange={(e) => change({ chunk: Number(e.target.value) })}
              />
            </label>
            <label>
              压缩等级
              <span className="lib-select-control"><SettingsIcon size={14} aria-hidden="true" className="lib-action-glyph" /><select value={options.method} onChange={(e) => change({ method: e.target.value })}>
                <option value="default">默认平衡</option>
                <option value="m9">较高压缩 -m9</option>
                <option value="m7">冷归档 -m7</option>
              </select></span>
            </label>
            <label>
              归档通过校验后默认处理方式（每次执行前仍可在弹窗单独调整）
              <span className="lib-select-control"><ArchiveIcon size={14} aria-hidden="true" className="lib-action-glyph" /><select
                value={options.disposal}
                onChange={(e) => change({ disposal: e.target.value })}
              >
                <option value="keep">保留原文件（最安全，推荐）</option>
                <option value="recycle">释放已同步副本到系统回收站</option>
                <option value="delete">永久删除已同步副本（每次须逐条核对清单）</option>
              </select></span>
            </label>
            <label>
              <span>
                <input
                  type="checkbox"
                  checked={options.autoLock}
                  onChange={(e) => change({ autoLock: e.target.checked })}
                />{' '}
                本地项目库归档与增量校验后自动开启 NTFS 防删锁（同步库关闭此选项）
              </span>
            </label>
            <label>
              <span>
                <input
                  type="checkbox"
                  checked={options.sequential}
                  onChange={(e) => change({ sequential: e.target.checked })}
                />{' '}
                整包检出/还原使用顺序写入（xx）
              </span>
            </label>
            <label>
              只读挂载盘符（需要 WinFsp）
              <input
                maxLength={1}
                placeholder="自动分配"
                value={options.drive}
                onChange={(e) => change({ drive: e.target.value.toUpperCase() })}
              />
            </label>
            <label>
              提取缓存上限（MB）
              <input
                type="number"
                min={64}
                max={16384}
                value={options.limit}
                onChange={(e) => change({ limit: Number(e.target.value) })}
              />
            </label>
            <small>
              {stats?.cache} · {stats?.count ?? 0} 个文件 · {size(stats?.bytes ?? 0)}
            </small>
            <button disabled={running} onClick={() => openConfirm({ items: [], action: 'clear' })}>
              <TrashIcon size={14} aria-hidden="true" className="lib-action-glyph" /> 清空提取缓存
            </button>
          </div>
        </div>
      )}

      {job && (
        <div className="lib-overlay">
          <div role="dialog" className="lib-dialog-wide">
            <strong>{archiveActionGlyph(job.action)} {labels[job.action]}</strong>
            {job.items.map((p) => (
              <small key={p.path}>{p.path}</small>
            ))}
            {job.file && <p>目标文件：{job.file.relPath}</p>}
            {job.folderRel && <p>目标文件夹：{job.folderRel}</p>}

            {planLoading && <small>正在预检磁盘文件与校验状态…</small>}

            {/* Mount auto-unmount prompt */}
            {plan?.mounted && (
              <div className="lib-mount-banner">
                <label>
                  <span>
                    <input
                      type="checkbox"
                      checked={autoUnmount}
                      onChange={(e) => setAutoUnmount(e.target.checked)}
                    />{' '}
                    检测到项目已挂载只读虚拟盘
                    {plan.mountInfo?.drive ? ` (${plan.mountInfo.drive})` : ''}
                    ，执行前先自动优雅卸载
                  </span>
                </label>
              </div>
            )}

            {/* Case collision warning */}
            {plan && plan.caseCollisions.length > 0 && (
              <div className="lib-alert-danger">
                检测到 Windows 大小写文件名冲突：{plan.caseCollisions.join('、')}
              </div>
            )}

            {/* Pack / Append details */}
            {(job.action === 'pack' || job.action === 'append') && (
              <>
                {plan && (
                  <div className="lib-plan-summary">
                    <small>
                      <PlusIcon size={14} /> 新增 <b>{plan.added.length}</b> · ～ 已修改 <b>{plan.modified.length}</b>{' '}
                      · ＝ 未修改副本（不重打） <b>{plan.synced.length}</b>
                    </small>
                    {plan.added.length + plan.modified.length > 0 && (
                      <details>
                        <summary>
                          <FileTextIcon size={14} aria-hidden="true" className="lib-action-glyph" /> 查看将写入归档的文件（{plan.added.length + plan.modified.length} 个）
                        </summary>
                        <div className="lib-item-list">
                          {plan.added.map((f) => (
                            <div key={'a:' + f.relPath}>
                              <PlusIcon size={14} /><MiddleEllipsis text={f.relPath} title={f.relPath}/>
                              <small>{size(f.size)}</small>
                            </div>
                          ))}
                          {plan.modified.map((f) => (
                            <div key={'m:' + f.relPath}>
                              <MiddleEllipsis text={"～ "+f.relPath} title={f.relPath}/>
                              <small>
                                {size(f.size)} {f.reason ? `· ${f.reason}` : ''}
                              </small>
                            </div>
                          ))}
                        </div>
                      </details>
                    )}

                    {/* Explicit logical removal checkboxes (default UNCHECKED for safety!) */}
                    {job.action === 'append' && plan.removedCandidates.length > 0 && (
                      <div className="lib-removal-box">
                        <small>
                          <b>检测到 {plan.removedCandidates.length} 个本地缺失文件</b>
                          （默认不移除；仅勾选后才在新版本中移除，旧历史版本仍完整保留在 .zpaq 中）：
                        </small>
                        <div className="lib-item-list">
                          {plan.removedCandidates.map((item) => (
                            <label key={item.relPath} className="lib-check-row">
                              <input
                                type="checkbox"
                                checked={selectedRemovals.includes(item.relPath)}
                                onChange={(e) =>
                                  setSelectedRemovals((prev) =>
                                    e.target.checked
                                      ? [...prev, item.relPath]
                                      : prev.filter((x) => x !== item.relPath),
                                  )
                                }
                              />
                              <span style={{flex:"1 1 0",minWidth:0}}>
                                <MiddleEllipsis text={item.relPath}/>
                                {item.suspectedRenameTo && (
                                  <small> · 疑似已重命名为 <MiddleEllipsis text={item.suspectedRenameTo}/></small>
                                )}
                              </span>
                            </label>
                          ))}
                        </div>
                      </div>
                    )}
                  </div>
                )}

                <p>
                  将写入归档和 FileLane 清单（自动记录每个文件的 SHA-256 与可读目录结构缩略图）。校验后
                  {job.keep || !reclaimAfterCommit
                    ? '保留原文件'
                    : deleteMode === 'permanent'
                      ? '永久删除与归档内容一致的已同步副本'
                      : '将与归档内容一致的已同步副本移入回收站'}
                  。
                </p>

                {!job.keep && (
                  <label>
                    校验通过后处理已同步副本
                    <span className="lib-select-control"><HardDriveIcon size={14} aria-hidden="true" className="lib-action-glyph" /><select
                      value={
                        !reclaimAfterCommit
                          ? 'keep'
                          : deleteMode === 'permanent'
                            ? 'permanent'
                            : 'recycle'
                      }
                      onChange={(e) => {
                        const v = e.target.value;
                        setConfirmedPermanent(false);
                        if (v === 'keep') {
                          setReclaimAfterCommit(false);
                        } else {
                          setReclaimAfterCommit(true);
                          setDeleteMode(v === 'permanent' ? 'permanent' : 'recycle');
                        }
                      }}
                    >
                      <option value="keep">保留原文件（推荐）</option>
                      <option value="recycle">移入系统回收站释放空间</option>
                      <option value="permanent">永久删除（不进回收站，须逐条核对清单）</option>
                    </select></span>
                  </label>
                )}
              </>
            )}

            {/* Reclaim / Leftover details */}
            {(job.action === 'reclaim' || job.action === 'leftover') && (
              <>
                {plan && (
                  <div className="lib-plan-summary">
                    <small>
                      待核验释放：<b>{plan.deletable.length}</b> 个文件（{size(plan.deletableBytes)}
                      ） · <b>严格保护跳过</b>（新增/修改）：<b>{plan.protected.length}</b> 个
                    </small>
                    {protectedItems.length > 0 && (
                      <details>
                        <summary>
                          <ShieldIcon size={14} aria-hidden="true" className="lib-action-glyph" /> 查看受保护、绝对不会删除的文件（{protectedItems.length} 个）
                        </summary>
                        <div className="lib-item-list">
                          {protectedItems.map((item) => (
                            <div key={item.relPath}>
                              <ShieldIcon size={14} /><MiddleEllipsis text={item.relPath} title={item.relPath}/>
                              <small>
                                {item.state === 'added' ? '本地新增' : '本地已修改'} ·{' '}
                                {size(item.size)}
                              </small>
                            </div>
                          ))}
                        </div>
                      </details>
                    )}
                  </div>
                )}

                <label>
                  删除方式
                  <span className="lib-select-control"><TrashIcon size={14} aria-hidden="true" className="lib-action-glyph" /><select
                    value={deleteMode}
                    onChange={(e) => {
                      setDeleteMode(e.target.value === 'permanent' ? 'permanent' : 'recycle');
                      setConfirmedPermanent(false);
                    }}
                  >
                    <option value="recycle">
                      移入系统回收站（推荐；网络盘或无回收站时自动跳过保护）
                    </option>
                    <option value="permanent">
                      永久删除（彻底删除，不经过回收站，须逐条核对清单）
                    </option>
                  </select></span>
                </label>
              </>
            )}

            {/* Unpack (Exit Archive) details */}
            {job.action === 'unpack' && (
              <>
                <div className="lib-alert-danger">
                  <b>历史版本风险提醒：</b>
                  当前归档包含 <b>v1 ~ v{plan?.versions ?? job.items[0]?.archiveInfo?.versions ?? 1}</b>{' '}
                  版本记录。退出归档仅还原最新版到项目目录；如果移除 `.zpaq` 分卷，旧历史版本将无法再回溯。
                </div>
                <label>
                  全量还原并逐文件 SHA-256 核对通过后，如何处理旧 .zpaq 分卷？
                  <span className="lib-select-control"><ArchiveIcon size={14} aria-hidden="true" className="lib-action-glyph" /><select
                    value={unpackMode}
                    onChange={(e) => {
                      setUnpackMode(e.target.value as typeof unpackMode);
                      setConfirmedPermanent(false);
                    }}
                  >
                    <option value="backup">迁移 .zpaq 分卷到项目外备份目录（最安全，推荐）</option>
                    <option value="recycle">将 .zpaq 分卷移入系统回收站</option>
                    <option value="keep">仅全部还原并解除归档态，暂留 .zpaq 在原目录</option>
                    <option value="permanent">
                      永久删除 .zpaq 分卷（不进回收站，须逐条核对清单）
                    </option>
                  </select></span>
                </label>
              </>
            )}

            {/* 4-LAYER PERMANENT DELETE SAFETY GUARD */}
            {isPermanentSelected && (
              <div className="lib-alert-danger">
                <strong><TriangleAlertIcon size={14} /> 极高危操作：永久删除清单核对（不经过回收站，无法恢复）</strong>
                <p>
                  后端在真正删除每个文件前仍会执行归档完整性校验 + SHA-256 比对 +
                  删前瞬间未修改复核。请逐条核对以下即将被永久删除的内容（共{' '}
                  <b>{deletableItems.length}</b> 项，{size(plan?.deletableBytes ?? 0)}）：
                </p>
                {deletableItems.length > 8 && (
                  <input
                    type="search"
                    placeholder="筛选核对待永久删除的文件路径…"
                    value={deleteFilter}
                    onChange={(e) => setDeleteFilter(e.target.value)}
                  />
                )}
                <div className="lib-item-list lib-item-list--danger">
                  {filteredDeletable.length > 0 ? (
                    filteredDeletable.map((item) => (
                      <div key={item.relPath}>
                        <code><MiddleEllipsis text={item.relPath}/></code>
                        <small>{size(item.size)}</small>
                      </div>
                    ))
                  ) : (
                    <small>
                      {planLoading
                        ? '正在生成精确删除清单…'
                        : '批量操作或多项目模式将在执行时按逐文件 SHA-256 校验后永久删除已同步副本。'}
                    </small>
                  )}
                </div>
                <label className="lib-check-row">
                  <input
                    type="checkbox"
                    checked={confirmedPermanent}
                    onChange={(e) => setConfirmedPermanent(e.target.checked)}
                  />
                  <span>
                    我已逐条核对以上永久删除清单，知晓这些文件不会进入回收站且无法撤销
                  </span>
                </label>
              </div>
            )}

            {/* Checkout / Discard / Migrate / Orphan Thumbs explanations */}
            {['restore', 'recover', 'extract', 'extractFolder'].includes(job.action) && (
              <p>
                将先解压到项目同盘暂存区并执行<b>全量冲突预检</b>：遇到任何本地已修改文件立即停止、0
                文件落盘，绝不覆盖你的修改；无冲突时落盘并恢复原始修改时间。
              </p>
            )}
            {job.action === 'discardLocal' && (
              <p>
                安全恢复流程：会先将你当前的本地修改版<b>移入系统回收站</b>
                （绝不直接覆盖销毁），再从归档恢复原版并还原原始时间。
              </p>
            )}
            {job.action === 'migrateFolio' && (
              <p>
                无损复制 `.folio-meta/thumbs/`（保留原始目录层级与可读文件名）、封面和标注到
                `.filelane/`。<b>不会删除或修改原 `.folio-meta` 目录</b>。
              </p>
            )}
            {job.action === 'reconcile' && (
              <p>
                将验证 `.zpaq` 完整性并通过 `zpaqfranz l` 读取真实归档内容，重建 `.filelane/archive.json`
                清单与分卷摘要，保留已有的 SHA-256 校验记录。
              </p>
            )}
            {job.action === 'pruneOrphanThumbs' && (
              <div className="lib-plan-summary">
                <p>仅清理 `.filelane/thumbs/` 中不再被引用的过期缩略图（不动原文件与 `.folio-meta`）：</p>
                {orphanPreview && (
                  <div className="lib-item-list">
                    {orphanPreview.length === 0 ? (
                      <small>没有检测到过期缩略图。</small>
                    ) : (
                      orphanPreview.map((item) => (
                        <div key={item.relPath}>
                          <code><MiddleEllipsis text={item.relPath}/></code>
                          <small>{size(item.size)}</small>
                        </div>
                      ))
                    )}
                  </div>
                )}
              </div>
            )}
            {job.action === 'lock' && (
              <p>
                将在 Windows NTFS 层为本项目的 `.zpaq` 分卷与索引加上精细防删锁（拒绝删除/写入/重命名，<b>完整保留读取权限</b>）。同步软件和只读挂载可正常读取上传，FileLane 增量归档时会自动临时解锁并重新上锁。
              </p>
            )}
            {job.action === 'unlock' && (
              <p>
                将尝试解除本项目的 FileLane NTFS 防删锁并核验结果。只有确认已解除后，再检查 Windows 或同步软件的其他权限、占用及同步状态，确认可安全移动或迁移。
              </p>
            )}
            {job.action === 'lockLibrary' && (
              <p>
                将扫描项目库「{job.libraryName}」内的全部已归档项目，批量为所有 `.zpaq` 分卷开启 NTFS 防删锁（允许同步软件正常读取上传，禁止外部或同步软件误删）。
              </p>
            )}
            {job.action === 'unlockLibrary' && (
              <p>
                将批量尝试解除项目库「{job.libraryName}」内可识别的 FileLane NTFS 防删锁。请确认整库结果，并检查 Windows 或同步软件的其他权限、占用及同步状态后再迁移；迁移完成后建议重新执行「整库批量上锁」。
              </p>
            )}
            {job.action === 'exportUnlockScript' && (
              <p>
                导出的脚本使用 Windows 自带的 PowerShell，不需要安装 FileLane，也不会自动请求管理员权限。它只解除清单内可验证的本地 NTFS 防删锁；无法确认来源的权限、重解析路径和云占位文件会被跳过并列出，可回到 FileLane 中处理。
              </p>
            )}
            {job.action === 'clear' && (
              <p>将清空 FileLane 的临时预览缓存，不会影响项目目录和归档包。</p>
            )}

            <div className="lib-row">
              <button onClick={() => setJob(undefined)}><XIcon size={14} aria-hidden="true" className="lib-action-glyph" /> 取消</button>
              <button
                className={isPermanentSelected ? 'danger' : 'primary'}
                disabled={confirmDisabled}
                onClick={() => void execute()}
              >
                {isPermanentSelected ? <TrashIcon size={14} aria-hidden="true" className="lib-action-glyph" /> : archiveActionGlyph(job.action)} {isPermanentSelected
                  ? `确认永久删除 (${deletableItems.length || job.items.length})`
                  : `确认${labels[job.action]}`}
              </button>
            </div>
          </div>
        </div>
      )}

      {report && (
        <div className="lib-overlay">
          <div role="dialog" className="lib-dialog-wide">
            <strong><TriangleAlertIcon size={14} aria-hidden="true" className="lib-action-glyph" /> 归档任务未完成</strong>
            <div className="lib-row">
              {retry && (
                <button
                  onClick={() => {
                    reportResult('');
                    openConfirm(retry);
                  }}
                >
                  <RotateCwIcon size={14} aria-hidden="true" className="lib-action-glyph" /> 重试未完成项
                </button>
              )}
              <button
                onClick={() => {
                  reportResult('');
                  setProgressOpen(true);
                }}
              >
                <LayoutDashboardIcon size={14} aria-hidden="true" className="lib-action-glyph" /> 在进度中心查看明细
              </button>
            </div>
            <pre>{report}</pre>
            {onOpenTools && /zpaqfranz|winfsp/i.test(report) && (
              <button
                className="primary"
                onClick={() => {
                  reportResult('');
                  onOpenTools();
                }}
              >
                <SettingsIcon size={14} aria-hidden="true" className="lib-action-glyph" /> 打开工具管理
              </button>
            )}
            <button onClick={() => reportResult('')}><XIcon size={14} aria-hidden="true" className="lib-action-glyph" /> 关闭</button>
          </div>
        </div>
      )}
    </>
  );

  return {
    panel,
    actionBlockReason,
    fromCanvas: (p: Project) =>
      openConfirm({ items: [p], keep: true, action: p.archive ? 'append' : 'pack' }),
    checkoutFolder: (p: Project, folderRel: string) =>
      openConfirm({ items: [p], action: 'extractFolder', folderRel }),
    discardLocal: (p: Project, file: Entry) =>
      openConfirm({ items: [p], action: 'discardLocal', file }),
    lockLibrary: (libraryRoot: string, libraryName: string) =>
      openConfirm({ items: [], action: 'lockLibrary', libraryRoot, libraryName }),
    unlockLibrary: (libraryRoot: string, libraryName: string) =>
      openConfirm({ items: [], action: 'unlockLibrary', libraryRoot, libraryName }),
    exportUnlockScript: (libraryRoot: string, libraryName: string) =>
      openConfirm({ items: [], action: 'exportUnlockScript', libraryRoot, libraryName }),
    button,
    controls,
    workflowTasks,
    progressOpen,
    setProgressOpen,
    clearWorkflowHistory: () =>
      setWorkflowTasks((prev) => prev.filter((t) => t.status === 'running')),
    triggerNextAction,
    queue: running && hasQueueControls.current && (
      <>
        <button
          disabled={cancelled}
          onClick={() => {
            pause.current = !paused;
            setPaused(!paused);
          }}
        >
          {paused ? <PlayIcon size={14} aria-hidden="true" className="lib-action-glyph" /> : <PauseIcon size={14} aria-hidden="true" className="lib-action-glyph" />} {paused ? '继续队列' : '暂停队列'}
        </button>
        <button
          disabled={cancelled}
          onClick={() => {
            stop.current = true;
            setCancelled(true);
          }}
        >
          <SquareIcon size={14} aria-hidden="true" className="lib-action-glyph" /> {cancelled ? '等待当前操作结束' : '停止后续操作'}
        </button>
      </>
    ),
    running,
    status,
    volume: (p: Project) =>
      p.artifacts?.find((v) => isProjectArchiveVolumeFileName(v.relPath, p.archive ?? ''))?.relPath,
  };
}
