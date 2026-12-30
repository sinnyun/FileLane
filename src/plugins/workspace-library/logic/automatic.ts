import type { Context } from 'cordis';
import { IPC_COMMANDS } from '@shared/protocol';
import type { ArchiveInfo, Library } from '../types';
import { lockKey } from './lockEvidence';
const registry = 'filelane.library.auto.v1';

export interface Backup {
  work: string;
  /** Local project roots updated by this check; never a cloud upload receipt. */
  updated?: string[];
  archives?: Record<string, ArchiveInfo>;
  review?: string[];
  checking?: boolean;
  tracked: number;
  last?: number;

  pending?: number;
  issues?: string[];
}

type Listener = (path: string, data?: Backup) => void;
const services = new WeakMap<Context, ReturnType<typeof createService>>();

function createService(ctx: Context) {
  const active = new Map<string, Backup>();
  const registered = new Set<string>();
  const latestHeaders = new Map<string, Record<string, ArchiveInfo>>();
  try {
    const paths: unknown = JSON.parse(localStorage.getItem(registry) ?? '[]');
    if (Array.isArray(paths))
      for (const path of paths) if (typeof path === 'string') registered.add(path);
  } catch {
    ctx.ui.pushToast('读取自动归档更新列表失败，请打开项目库以恢复', 'warning');
  }
  const listeners = new Set<Listener>();
  const running = new Set<string>();
  const warnings = new Map<string, string>();
  let stopped = false;

  function update(path: string, data?: Backup) {
    if (stopped) return;
    if (data) {
      active.set(path, data);
      if (data.archives && Object.keys(data.archives).length) {
        latestHeaders.set(path, { ...latestHeaders.get(path), ...data.archives });
      }
    } else {
      active.delete(path);
      latestHeaders.delete(path);
    }
    for (const notify of listeners) notify(path, data);
    const warning =
      data?.issues?.[0] ||
      (data?.review?.length
        ? '原归档有外部变更，已保留本地工作文件，请打开「归档冲突与同步」核对'
        : '');
    if (warning && warnings.get(path) !== warning) ctx.ui.pushToast(warning, 'warning', 8000);
    warnings.set(path, warning);
  }
  async function tick(path: string) {
    if (stopped || running.has(path) || !active.has(path)) return;
    running.add(path);
    const previous = active.get(path)!;
    const checking = { ...previous, updated: [], archives: undefined, checking: true };
    update(path, checking);
    try {
      const report = (await ctx.bridge.invoke(IPC_COMMANDS.LIBRARY_ARCHIVE, {
        action: 'autoTick',
        path,
      })) as Backup;
      if (active.get(path) === checking) update(path, report);
    } catch (error) {
      const prior = active.get(path);
      if (prior === checking)
        update(path, {
          ...prior,
          checking: false,
          issues: ['自动更新未完成，将重试 · ' + String(error)],
        });
    } finally {
      running.delete(path);
    }
  }
  function configure(path: string, backup?: Backup) {
    if (stopped) return;
    if (registered.has(path) !== !!backup) {
      if (backup) registered.add(path);
      else registered.delete(path);
      try {
        localStorage.setItem(registry, JSON.stringify([...registered]));
      } catch {
        ctx.ui.pushToast('无法保存自动归档更新列表，下次启动请打开项目库', 'warning');
      }
    }
    if (!backup || !active.has(path)) update(path, backup);
    if (backup) void tick(path);
  }
  function start() {
    // A disconnected drive at startup must not silently disable the next backup.
    const loading = new Set<string>();
    async function resume(path: string) {
      if (loading.has(path) || stopped) return;
      if (active.has(path)) return tick(path);
      loading.add(path);
      try {
        const result = (await ctx.bridge.invoke(IPC_COMMANDS.LIBRARY_ARCHIVE, {
          action: 'status',
          path,
        })) as { automatic?: Backup };
        if (!active.has(path) && registered.has(path)) {
          configure(path, result.automatic);
        }
      } catch (error) {
        if (!stopped && !warnings.has(path)) {
          warnings.set(path, String(error));
          ctx.ui.pushToast('自动归档更新等待项目库恢复 · ' + path, 'warning');
        }
      } finally {
        loading.delete(path);
      }
    }
    function poll() {
      for (const path of registered) void resume(path);
    }
    poll();
    const timer = setInterval(poll, 30000);
    return () => {
      stopped = true;
      clearInterval(timer);
      services.delete(ctx.root ?? ctx);
      listeners.clear();
      active.clear();
    };
  }
  function subscribe(listener: Listener) {
    listeners.add(listener);
    for (const [path, data] of active)
      listener(path, { ...data, archives: latestHeaders.get(path) });
    return () => {
      listeners.delete(listener);
    };
  }
  return { start, configure, subscribe, check: tick };
}

export function backups(ctx: Context) {
  const root = ctx.root ?? ctx;
  let service = services.get(root);
  if (!service) {
    service = createService(ctx);
    services.set(root, service);
  }
  return service;
}

/** Apply only confirmed local archive headers, never traverse a project to refresh its badge. */
export function applyArchiveHeaders(
  libs: Library[],
  path: string,
  headers?: Record<string, ArchiveInfo>,
) {
  if (!headers) return libs;
  const valid = new Map(
    Object.entries(headers)
      .filter(
        ([, h]) =>
          h?.mode === 'archived' &&
          typeof h.archiveFileName === 'string' &&
          !!h.archiveFileName &&
          (h.volumeCount ?? 0) >= 1,
      )
      .map(([root, h]) => [lockKey(root), h]),
  );
  if (!valid.size) return libs;
  let updated = false;
  const result = libs.map((lib) => {
    if (lockKey(path) !== lockKey(lib.path)) return lib;
    let changed = false;
    const projects = lib.projects.map((project) => {
      const header = valid.get(lockKey(project.path));
      if (!header) return project;
      changed = true;
      return { ...project, archive: header.archiveFileName, archiveInfo: header };
    });
    if (!changed) return lib;
    updated = true;
    return { ...lib, projects };
  });
  return updated ? result : libs;
}
