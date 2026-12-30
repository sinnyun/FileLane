import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { Context } from 'cordis';
import {
  CheckIcon,
  DesktopIcon,
  DownloadIcon,
  ExternalLinkIcon,
  FolderOpenIcon,
  HardDriveIcon,
  LayersIcon,
  LayoutGridIcon,
  LinkIcon,
  MinusIcon,
  PencilIcon,
  PlayIcon,
  PlusIcon,
  PuzzleIcon,
  RotateCwIcon,
  SaveIcon,
  SearchIcon,
  SettingsIcon,
  SparklesIcon,
  TrashIcon,
  TriangleAlertIcon,
  XIcon,
} from '@shared/icons';
import {
  IPC_EVENTS,
  type AppCategory,
  type AppDownloadSource,
  type AppInstallKind,
  type ManagedAppSpec,
  type ManagedAppsRequest,
  type ManagedAppsSnapshot,
  type ManagedAppStatus,
  type TraceDrawPingResponse,
} from '@shared/protocol';
import { createAppManagerClientService } from '../logic/service';
import { ReleaseAssetPicker } from './ReleaseAssetPicker';
import type { ManagedReleaseSelection } from '@shared/protocol';
import './AppManagerPanel.css';

type FilterId = 'all' | 'installed' | AppCategory;
type PageId = 'catalog' | 'downloaded' | 'add' | 'settings';

const FILTER_ICONS = {
  all: LayoutGridIcon, installed: CheckIcon, builtin: PuzzleIcon, system: SettingsIcon,
  dev: SearchIcon, productivity: DesktopIcon, custom: PencilIcon,
} satisfies Record<FilterId, typeof SettingsIcon>;

const FILTER_OPTIONS: readonly { id: FilterId; label: string }[] = [
  { id: 'all', label: '全部' },
  { id: 'installed', label: '已安装' },
  { id: 'builtin', label: '内置工具' },
  { id: 'system', label: '系统与清理' },
  { id: 'dev', label: '开发与检索' },
  { id: 'productivity', label: '浏览器与套件' },
  { id: 'custom', label: '自定义' },
];

const PAGE_OPTIONS: readonly { id: PageId; label: string; icon: typeof SettingsIcon }[] = [
  { id: 'catalog', label: '应用目录', icon: LayoutGridIcon },
  { id: 'downloaded', label: '已下载', icon: DownloadIcon },
  { id: 'add', label: '添加软件', icon: PlusIcon },
  { id: 'settings', label: '存放与镜像', icon: HardDriveIcon },
];

const CATEGORY_LABELS: Record<AppCategory, string> = {
  builtin: '内置工具',
  system: '系统与清理',
  dev: '开发与检索',
  productivity: '浏览器与套件',
  custom: '自定义',
};

const SOURCE_LABELS: Record<ManagedAppStatus['source'], string> = {
  custom: '自定义路径',
  managed: '托管副本',
  system: '系统检测',
  localfolio: 'LocalFolio 副本',
  none: '未安装',
};

interface CustomFormState {
  id: string;
  name: string;
  category: AppCategory;
  description: string;
  sourceKind: 'githubRelease' | 'directUrl' | 'manualPage';
  repo: string;
  releaseTag: string;
  includePrerelease: boolean;
  url: string;
  installKind: AppInstallKind;
  assetPatterns: string;
  executableName: string;
}

const EMPTY_FORM: CustomFormState = {
  id: '',
  name: '',
  category: 'custom',
  description: '',
  sourceKind: 'githubRelease',
  repo: '',
  releaseTag: '',
  includePrerelease: false,
  url: '',
  installKind: 'auto',
  assetPatterns: '',
  executableName: '',
};

function mergeReleaseFields(
  prev: ManagedAppsSnapshot | null,
  next: ManagedAppsSnapshot,
  keepReleases: boolean,
): ManagedAppsSnapshot {
  if (!keepReleases || !prev) return next;
  const prevById = new Map(prev.apps.map((a) => [a.spec.id, a]));
  return {
    ...next,
    apps: next.apps.map((app) => {
      const old = prevById.get(app.spec.id);
      if (!old || app.latestVersion || app.error) return app;
      return {
        ...app,
        latestVersion: old.latestVersion,
        latestReleaseUrl: old.latestReleaseUrl,
        hasUpdate: old.latestVersion
          ? app.installed && app.installedVersion !== old.latestVersion && old.hasUpdate
          : false,
      };
    }),
  };
}

export function AppManagerPanel({ ctx }: { ctx: Context }) {
  const service = useMemo(() => ctx.apps ?? createAppManagerClientService(ctx), [ctx]);
  const [snapshot, setSnapshot] = useState<ManagedAppsSnapshot | null>(null);
  const [filter, setFilter] = useState<FilterId>('all');
  const [query, setQuery] = useState('');
  const [loading, setLoading] = useState(false);
  const [pending, setPending] = useState<{ id: string; action: 'uninstall' | 'clearAppData' } | null>(null);
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [pickerAppId, setPickerAppId] = useState<string | null>(null);
  const [releaseSelection, setReleaseSelection] = useState<ManagedReleaseSelection | null>(null);
  const [progressText, setProgressText] = useState('');
  const [statusMessage, setStatusMessage] = useState('');
  const [error, setError] = useState('');

  const [page, setPage] = useState<PageId>('catalog');
  const [storageDraft, setStorageDraft] = useState('');
  const [mirrorDraft, setMirrorDraft] = useState('');

  const [form, setForm] = useState<CustomFormState>(EMPTY_FORM);
  const [githubUrlDraft, setGithubUrlDraft] = useState('');

  const [pingResult, setPingResult] = useState<TraceDrawPingResponse | null>(null);
  const [activeMounts, setActiveMounts] = useState<string[]>([]);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const applySnapshot = useCallback((next: ManagedAppsSnapshot, keepReleases = false, keepSettingsDraft = false) => {
    if (!mountedRef.current) return;
    setSnapshot((prev) => mergeReleaseFields(prev, next, keepReleases));
    if (!keepSettingsDraft) {
      setStorageDraft(next.settings.storageDir ?? '');
      setMirrorDraft(next.settings.mirrorPrefix ?? '');
    }
  }, []);

  const refreshMounts = useCallback(async () => {
    const mounts = await service.getActiveLibraryMounts();
    if (mountedRef.current) setActiveMounts(mounts);
  }, [service]);

  const refresh = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const next = await service.getStatus();
      applySnapshot(next, true);
      void refreshMounts();
    } catch (err) {
      if (mountedRef.current) setError(String(err));
    } finally {
      if (mountedRef.current) setLoading(false);
    }
  }, [applySnapshot, refreshMounts, service]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  useEffect(() => {
    if (busyKey || loading) return;
    const onFocus = () => {
      setPending(null);
      void refresh();
    };
    window.addEventListener('focus', onFocus);
    return () => window.removeEventListener('focus', onFocus);
  }, [busyKey, loading, refresh]);

  const runAction = useCallback(
    async (
      key: string,
      title: string,
      request: ManagedAppsRequest,
      options?: { listenProgress?: boolean; keepReleases?: boolean; keepSettingsDraft?: boolean },
    ) => {
      if (busyKey) return;
      const listenProgress = options?.listenProgress ?? false;
      const keepReleases = options?.keepReleases ?? true;
      setBusyKey(key);
      setError('');
      setStatusMessage('');
      setProgressText(listenProgress ? `正在准备 ${title}…` : '');

      const taskId = listenProgress
        ? ctx.tasks.startTask({ category: 'other', title, total: 1 })
        : null;
      const dispose = listenProgress
        ? ctx.on(IPC_EVENTS.APPS_PROGRESS, (payload) => {
            if (!mountedRef.current || !payload?.message ||
              (request.appId && payload.appId !== request.appId)) return;
            setProgressText(payload.message);
            if (taskId) ctx.tasks.updateTask(taskId, { detail: payload.message });
          })
        : null;

      try {
        const next = await service.manage(request);
        applySnapshot(next, keepReleases, options?.keepSettingsDraft);
        if (mountedRef.current && next.message && !next.cancelled) {
          setStatusMessage(next.message);
        }
        if (taskId) {
          if (next.cancelled) ctx.tasks.cancelTask(taskId);
          else ctx.tasks.completeTask(taskId);
        }
        return next;
      } catch (err) {
        const msg = String(err);
        if (mountedRef.current) setError(msg);
        if (taskId) ctx.tasks.failTask(taskId, msg);
        return null;
      } finally {
        dispose?.();
        if (mountedRef.current) {
          setBusyKey(null);
          setProgressText('');
        }
      }
    },
    [applySnapshot, busyKey, ctx, service],
  );

  const handleCloseOnExit = useCallback(async (appId: string, name: string, closeOnExit: boolean) => {
    if (busyKey || loading) return;
    const next = await runAction('close-policy-' + appId, '保存退出策略', {
      action: 'setCloseOnExit', appId, closeOnExit,
    }, { keepSettingsDraft: true });
    if (!mountedRef.current || !next || next.cancelled) return;
    const saved = next.apps.find(item => item.spec.id === appId);
    if (saved?.lifecycleKind !== 'collaborative' || !saved.closeOnExitSupported || saved.closeOnExit !== closeOnExit) {
      setStatusMessage('');
      setError(`${name} 的退出策略未保存，已显示实际状态，请刷新或重试。`);
      return;
    }
    setStatusMessage(`${name} 已保存退出策略：${closeOnExit ? '请求正常关闭' : '继续独立运行'}`);
  }, [busyKey, loading, runAction]);

  const queryReleases = useCallback(async (id: string, tag?: string) => {
    setPickerAppId(id);
    setReleaseSelection(null);
    const next = await runAction('release-' + id, '查询发布版本', {
      action: 'listReleaseAssets', appId: id, releaseTag: tag, mirrorPrefix: mirrorDraft,
    });
    if (mountedRef.current && next?.releaseSelection?.appId === id) {
      setReleaseSelection(next.releaseSelection);
    }
  }, [runAction, mirrorDraft]);

  const handlePingTraceDraw = useCallback(async () => {
    if (busyKey) return;
    setBusyKey('tracedraw-ping');
    setError('');
    setStatusMessage('');
    setPingResult(null);
    try {
      const res = await service.pingTraceDraw();
      if (!mountedRef.current) return;
      setPingResult(res);
      setStatusMessage(`TraceDraw MCP 连接成功，共发现 ${res.tools.length} 个工具`);
    } catch (err) {
      if (mountedRef.current) setError(`TraceDraw MCP 连接测试失败：${String(err)}`);
    } finally {
      if (mountedRef.current) setBusyKey(null);
    }
  }, [busyKey, service]);

  const handleUnmount = useCallback(
    async (mountPath: string) => {
      if (busyKey) return;
      setBusyKey('winfsp-unmount');
      setError('');
      try {
        await service.unmountLibraryArchive(mountPath);
        if (mountedRef.current) setStatusMessage(`已卸载虚拟盘：${mountPath}`);
        await refreshMounts();
      } catch (err) {
        if (mountedRef.current) setError(String(err));
      } finally {
        if (mountedRef.current) setBusyKey(null);
      }
    },
    [busyKey, refreshMounts, service],
  );

  const handleEditCustom = useCallback((spec: ManagedAppSpec) => {
    const src = spec.source;
    setForm({
      id: spec.id,
      name: spec.name,
      category: spec.category,
      description: spec.description,
      sourceKind: src.kind,
      repo: src.kind === 'githubRelease' ? `${src.owner}/${src.repo}` : '',
      releaseTag: src.kind === 'githubRelease' ? src.releaseTag ?? '' : '',
      includePrerelease: src.kind === 'githubRelease' ? src.includePrerelease : false,
      url:
        src.kind === 'directUrl'
          ? src.downloadUrl
          : src.kind === 'manualPage'
            ? src.downloadPageUrl
            : '',
      installKind: spec.installKind ?? 'auto',
      assetPatterns: src.kind === 'githubRelease' ? src.assetPatterns.join(', ') : '',
      executableName: spec.executableName ?? '',
    });
    setPage('add');
  }, []);

  const handleAddFromGithubUrl = useCallback(async () => {
    const raw = githubUrlDraft.trim();
    if (!raw) {
      setError('请粘贴 GitHub 仓库或 Release 链接');
      return;
    }
    if (busyKey) return;
    setBusyKey('github-import');
    setError('');
    setStatusMessage('');
    try {
      const next = await service.manage({
        action: 'addFromGithubUrl',
        githubUrl: raw,
        mirrorPrefix: mirrorDraft,
      });
      applySnapshot(next, true);
      if (mountedRef.current) {
        setGithubUrlDraft('');
        setFilter('all');
        setPage('catalog');
        if (next.message) setStatusMessage(next.message);
      }
    } catch (err) {
      if (mountedRef.current) setError(String(err));
    } finally {
      if (mountedRef.current) setBusyKey(null);
    }
  }, [applySnapshot, busyKey, githubUrlDraft, mirrorDraft, service]);

  const handleResolveGithubForForm = useCallback(async () => {
    const raw = form.repo.trim();
    if (!raw) {
      setError('请先输入 GitHub 仓库链接或 owner/repo');
      return;
    }
    if (busyKey) return;
    setBusyKey('github-resolve');
    setError('');
    setStatusMessage('');
    try {
      const next = await service.manage({
        action: 'resolveGithubUrl',
        githubUrl: raw,
        mirrorPrefix: mirrorDraft,
      });
      const resolved = next.resolvedApp;
      if (resolved && mountedRef.current) {
        const src = resolved.source;
        setForm((prev) => ({
          ...prev,
          name: resolved.name,
          category: resolved.category,
          description: resolved.description,
          repo: src.kind === 'githubRelease' ? `${src.owner}/${src.repo}` : prev.repo,
          releaseTag: src.kind === 'githubRelease' ? src.releaseTag ?? '' : prev.releaseTag,
          includePrerelease: src.kind === 'githubRelease' ? src.includePrerelease : prev.includePrerelease,
          assetPatterns:
            src.kind === 'githubRelease' ? src.assetPatterns.join(', ') : prev.assetPatterns,
          installKind: resolved.installKind ?? 'auto',
          executableName: resolved.executableName ?? '',
        }));
        if (next.message) setStatusMessage(next.message);
      }
    } catch (err) {
      if (mountedRef.current) setError(String(err));
    } finally {
      if (mountedRef.current) setBusyKey(null);
    }
  }, [busyKey, form.repo, mirrorDraft, service]);

  const handleSubmitCustom = useCallback(() => {
    const name = form.name.trim();
    if (!name) {
      setError('请填写软件名称');
      return;
    }
    let source: AppDownloadSource;
    let homepageUrl = form.url.trim();
    if (form.sourceKind === 'githubRelease') {
      const cleaned = form.repo.trim().split(/[?#]/)[0]
        .replace(/^https?:\/\/(www\.)?github\.com\//i, '')
        .replace(/^github\.com\//i, '')
        .replace(/\/+$/, '');
      const [owner, rawRepo, ...suffix] = cleaned.split('/').map((s) => s.trim());
      const repo = rawRepo?.replace(/\.git$/i, '');
      if (!owner || !repo || !/^[\w.-]+$/.test(owner) || !/^[\w.-]+$/.test(repo) ||
          ['.', '..'].includes(owner) || ['.', '..'].includes(repo)) {
        setError('请按 owner/repo 或 GitHub 仓库链接格式填写');
        return;
      }
      let tag = form.releaseTag.trim();
      if (suffix[0] === 'releases' && ['tag', 'download'].includes(suffix[1]) && suffix[2]) {
        const rawTag = suffix[1] === 'tag' ? suffix.slice(2).join('/') : suffix[2];
        try { tag = decodeURIComponent(rawTag); } catch {
          setError('Release 链接中的版本格式不正确'); return;
        }
      }
      source = {
        kind: 'githubRelease',
        owner,
        repo,
        assetPatterns: form.assetPatterns
          .split(',')
          .map((s) => s.trim())
          .filter(Boolean),
        includePrerelease: form.includePrerelease,
        releaseTag: tag || null,
      };
      homepageUrl = `https://github.com/${owner}/${repo}`;
    } else if (form.sourceKind === 'directUrl') {
      if (!homepageUrl) {
        setError('请填写直链下载地址');
        return;
      }
      source = { kind: 'directUrl', downloadUrl: homepageUrl };
    } else {
      if (!homepageUrl) {
        setError('请填写官方下载页 URL');
        return;
      }
      source = { kind: 'manualPage', downloadPageUrl: homepageUrl };
    }

    const spec: ManagedAppSpec = {
      id: form.id.trim(),
      name,
      category: form.category,
      description: form.description.trim() || '用户自定义添加的外部软件',
      homepageUrl,
      source,
      installKind: form.installKind,
      executableName: form.executableName.trim() || null,
    };

    void runAction('custom-save', `保存自定义软件 ${name}`, {
      action: 'upsertCustomApp',
      app: spec,
    }).then((result) => {
      if (result && mountedRef.current) {
        setPage('catalog');
        setForm(EMPTY_FORM);
      }
    });
  }, [form, runAction]);

  const apps = snapshot?.apps ?? [];
  const counts = useMemo(
    () => ({
      total: apps.length,
      installed: apps.filter((item) => item.installed).length,
      updates: apps.filter((item) => item.installed && item.hasUpdate).length,
      downloaded: apps.filter((item) => item.downloaded).length,
    }),
    [apps],
  );

  const filteredApps = useMemo(() => {
    if (page === 'add' || page === 'settings') return [];
    const list = snapshot?.apps ?? [];
    const term = query.trim().toLowerCase();
    return list.filter((item) => {
      if (page === 'downloaded') {
        if (!item.downloaded) return false;
      } else {
        if (filter === 'installed' && !item.installed) return false;
        if (filter !== 'all' && filter !== 'installed' && item.spec.category !== filter) {
          return false;
        }
      }
      if (!term) return true;
      const haystack = [
        item.spec.name,
        item.spec.description,
        item.spec.homepageUrl,
        item.spec.notes ?? '',
        item.spec.id,
      ]
        .join(' ')
        .toLowerCase();
      return haystack.includes(term);
    });
  }, [filter, page, query, snapshot]);

  const isBusy = loading || busyKey !== null;

  return (
    <div className="fl-am">
      <div className="fl-am-top">
        <div className="fl-am-toolbar">
          <div className="fl-am-search">
            <span className="fl-am-search-icon" aria-hidden="true">
              <SearchIcon size={14} />
            </span>
            <input
              type="search"
              aria-label="搜索应用或工具"
              placeholder="搜索软件、仓库或功能…"
              value={query}
              onChange={(e) => {
                setQuery(e.target.value);
                if (e.target.value.trim()) setPage('catalog');
              }}
            />
          </div>

          <button
            type="button"
            className="fl-am-btn"
            disabled={isBusy || loading}
            onClick={() =>
              void runAction(
                'check-all',
                '检查全部软件更新',
                { action: 'checkAllUpdates', mirrorPrefix: mirrorDraft },
                { keepReleases: false },
              )
            }
          >
            <RotateCwIcon size={14} aria-hidden="true" />
            <span>{busyKey === 'check-all' ? '检查中…' : '检查全部更新'}</span>
          </button>

          <button
            type="button"
            className="fl-am-btn"
            disabled={isBusy}
            aria-expanded={page === 'add'}
            onClick={() => {
              setForm(EMPTY_FORM);
              setPage('add');
            }}
          >
            <PlusIcon size={14} aria-hidden="true" />
            <span>添加软件</span>
          </button>

          <button
            type="button"
            className="fl-am-btn"
            aria-expanded={page === 'settings'}
            onClick={() => setPage('settings')}
          >
            <SettingsIcon size={14} aria-hidden="true" />
            <span>存放与镜像</span>
          </button>

          <button
            type="button"
            className="fl-am-btn"
            disabled={isBusy || loading}
            onClick={() => void refresh()}
            aria-label="刷新状态"
          >
            <RotateCwIcon size={14} aria-hidden="true" />
            <span>{loading ? '检测中…' : '刷新'}</span>
          </button>
        </div>

        <div className="fl-am-pages" role="tablist" aria-label="应用管理分页">
          {PAGE_OPTIONS.map((opt) => {
            const Icon = opt.icon;
            const count =
              opt.id === 'catalog'
                ? counts.total
                : opt.id === 'downloaded'
                  ? counts.downloaded
                  : null;
            return (
              <button
                key={opt.id}
                type="button"
                role="tab"
                aria-selected={page === opt.id}
                aria-label={opt.label}
                className={`fl-am-page-tab ${page === opt.id ? 'is-active' : ''}`}
                onClick={() => {
                  setPage(opt.id);
                  if (opt.id === 'add') setForm(EMPTY_FORM);
                }}
              >
                <Icon size={14} aria-hidden="true" />
                <span>{opt.label}</span>
                {count !== null && count > 0 && (
                  <span className="fl-am-page-count" aria-hidden="true">
                    {count}
                  </span>
                )}
              </button>
            );
          })}
        </div>
      </div>

      <div className="fl-am-content">
        {progressText && (
          <p className="fl-am-banner is-progress" role="status">
            {progressText}
          </p>
        )}
        {statusMessage && (
          <p className="fl-am-banner is-ok" role="status">
            <CheckIcon size={14} aria-hidden="true" />
            <span>{statusMessage}</span>
          </p>
        )}
        {error && (
          <p className="fl-am-banner is-error" role="alert">
            <TriangleAlertIcon size={14} aria-hidden="true" />
            <span>{error}</span>
          </p>
        )}

        {(page === 'catalog' || page === 'downloaded') && (
          <>
            <div className="fl-am-page-head">
              <div>
                <h2>{page === 'catalog' ? '应用目录' : '已下载安装包'}</h2>
                <p>
                  {page === 'catalog'
                    ? '浏览、安装与更新内置工具和外部软件。'
                    : '查看已下载的安装包；下载后仍需手动确认安装。'}
                </p>
              </div>
              <div className="fl-am-stats" aria-label="应用统计">
                <span>
                  <small>全部</small>
                  <b>{counts.total}</b>
                </span>
                <span>
                  <small>已安装</small>
                  <b>{counts.installed}</b>
                </span>
                <span>
                  <small>可更新</small>
                  <b>{counts.updates}</b>
                </span>
                <span>
                  <small>已下载</small>
                  <b>{counts.downloaded}</b>
                </span>
              </div>
            </div>

            {page === 'catalog' && <p className="fl-am-exit-policy-note">
              普通独立软件（含自定义软件）仅由 FileLane 下载、安装和启动，不管理其退出。只有协作工具可选择「随 FileLane 退出」（默认关闭、独立启动）；开启后仅新受管启动的实例纳入联动，已受管实例可随时关闭此项取消本次退出联动。正常退出仅请求关闭受管窗口，不会强制结束或主动关闭此前独立打开的软件。内部引擎沿用自身生命周期。
            </p>}
            <div
              className="fl-am-filters"
              role="tablist"
              aria-label="应用分类筛选"
              hidden={page === 'downloaded'}
            >
              {FILTER_OPTIONS.map((opt) => {
                const Icon = FILTER_ICONS[opt.id];
                return (
                  <button
                    key={opt.id}
                    type="button"
                    role="tab"
                    aria-selected={filter === opt.id}
                    className={`fl-am-pill ${filter === opt.id ? 'is-active' : ''}`}
                    onClick={() => setFilter(opt.id)}
                  >
                    <Icon size={14} aria-hidden="true" /> {opt.label}
                  </button>
                );
              })}
            </div>

            <div className="fl-am-list">
              {filteredApps.length === 0 ? (
                <div className="fl-am-empty">
                  {loading
                    ? '正在检测应用状态…'
                    : page === 'downloaded'
                      ? '还没有已下载的安装包'
                      : '没有匹配的应用或工具'}
                </div>
              ) : (
                filteredApps.map((item) => {
                  const { spec } = item;
                  const isGithub = spec.source.kind === 'githubRelease';
                  const isTraceDraw = spec.integrationKind === 'tracedraw';
                  const isWinFsp = spec.integrationKind === 'winfsp';
                  const CategoryIcon = FILTER_ICONS[spec.category];
                  const badgeClass = item.installed
                    ? item.hasUpdate
                      ? 'is-update'
                      : !item.versionOk
                        ? 'is-warn'
                        : 'is-ok'
                    : item.downloaded
                      ? 'is-warn'
                      : 'is-missing';
                  const badgeLabel = item.installed
                    ? item.hasUpdate
                      ? '有更新'
                      : !item.versionOk
                        ? '版本过低'
                        : '已就绪'
                    : item.downloaded
                      ? '已下载 · 未检测到程序'
                      : '未安装';

                  return (
                    <article key={spec.id} className="fl-am-card">
                      <div className="fl-am-card-header">
                        <span className="fl-am-card-icon" aria-hidden="true">
                          <CategoryIcon size={16} />
                        </span>
                        <div className="fl-am-card-heading">
                          <div className="fl-am-card-title">
                            <strong>{spec.name}</strong>
                            <span className="fl-am-tag">{CATEGORY_LABELS[spec.category]}</span>
                            {spec.builtin && item.lifecycleKind !== 'independent' && <span className="fl-am-tag">核心集成</span>}
                            {item.minimumVersion && (
                              <span className="fl-am-tag">≥ {item.minimumVersion}</span>
                            )}
                          </div>
                          <p className="fl-am-card-desc">{spec.description}</p>
                          {spec.notes && <p className="fl-am-card-note">{spec.notes}</p>}
                        </div>
                        <span className={`fl-am-badge ${badgeClass}`}>{badgeLabel}</span>
                      </div>

                      <div className="fl-am-meta">
                        <span>
                          来源：{SOURCE_LABELS[item.source]}
                          {item.installedVersion ? ` · 当前：v${item.installedVersion}` : ''}
                          {item.latestVersion ? ` · 最新：v${item.latestVersion}` : ''}
                        </span>
                        {item.path && <code className="fl-am-path">{item.path}</code>}
                        {item.error && (
                          <span className="fl-am-error-note">检测提示：{item.error}</span>
                        )}
                      </div>

                      {page === 'catalog' && (item.lifecycleKind === 'collaborative' && item.closeOnExitSupported ? (
                        <div className="fl-am-exit-policy">
                          <span className="fl-am-tag">协作工具</span>
                          <label className="fl-am-exit-switch" title="开启后下次启动才纳入联动；关闭此项可取消本次已受管实例的退出联动">
                            <input type="checkbox" role="switch" checked={item.closeOnExit === true}
                              disabled={isBusy} aria-label={spec.name + ' 随 FileLane 退出'}
                              aria-describedby={'fl-am-exit-state-' + spec.id}
                              onChange={event => void handleCloseOnExit(spec.id, spec.name, event.currentTarget.checked)} />
                            <span>随 FileLane 退出</span>
                          </label>
                          <small id={'fl-am-exit-state-' + spec.id}>
                            {busyKey === 'close-policy-' + spec.id
                              ? '保存中…'
                              : item.closeOnExit === true ? '下次受管启动 · 正常退出时请求关闭窗口' : '独立启动 · 不联动退出'}
                          </small>
                        </div>
                      ) : (
                        <div className="fl-am-exit-policy is-unavailable">
                          <small>{item.lifecycleKind === 'independent'
                            ? '独立软件 · 独立启动，关闭 FileLane 不影响'
                            : item.lifecycleKind === 'internal'
                              ? '内部工具 · 按 FileLane 内部生命周期管理'
                              : item.lifecycleKind === 'collaborative'
                                ? '协作工具 · 当前环境不支持联动退出'
                                : '暂未取得生命周期分类，关闭 FileLane 不管理此程序'}</small>
                        </div>
                      ))}

                      <div className="fl-am-actions">
                        {item.installed && item.launchable && (
                          <button
                            type="button"
                            className="fl-am-btn is-primary"
                            disabled={isBusy}
                            onClick={() =>
                              void runAction(`launch-${spec.id}`, `启动 ${spec.name}`, {
                                action: 'launch',
                                appId: spec.id,
                              })
                            }
                          >
                            <PlayIcon size={14} aria-hidden="true" />
                            <span>启动</span>
                          </button>
                        )}

                        {isGithub ? (
                          <button
                            type="button"
                            className={
                              'fl-am-btn ' +
                              (!item.installed || item.hasUpdate ? 'is-primary' : '')
                            }
                            disabled={isBusy}
                            aria-expanded={pickerAppId === spec.id}
                            onClick={() => {
                              if (pickerAppId === spec.id) {
                                setPickerAppId(null);
                                setReleaseSelection(null);
                              } else void queryReleases(spec.id);
                            }}
                          >
                            <DownloadIcon size={14} aria-hidden="true" />
                            <span>
                              {busyKey === 'release-' + spec.id ? '查询中…' : '选择发布安装包'}
                            </span>
                          </button>
                        ) : (
                          <button
                            type="button"
                            className={`fl-am-btn ${!item.installed || item.hasUpdate ? 'is-primary' : ''}`}
                            disabled={isBusy}
                            onClick={() =>
                              void runAction(
                                `install-${spec.id}`,
                                `${item.installed ? '更新/重装' : '下载安装'} ${spec.name}`,
                                {
                                  action: 'install',
                                  appId: spec.id,
                                  mirrorPrefix: mirrorDraft,
                                },
                                { listenProgress: true },
                              )
                            }
                          >
                            <DownloadIcon size={14} aria-hidden="true" />
                            <span>
                              {busyKey === `install-${spec.id}`
                                ? '处理中…'
                                : item.installed
                                  ? item.hasUpdate
                                    ? '更新'
                                    : '重装/下载'
                                  : '一键下载安装'}
                            </span>
                          </button>
                        )}

                        {item.downloaded && (
                          <>
                            <button
                              type="button"
                              className={item.installed ? 'fl-am-btn' : 'fl-am-btn is-primary'}
                              disabled={isBusy}
                              onClick={() =>
                                void runAction(
                                  'install-downloaded-' + spec.id,
                                  '安装 ' + spec.name,
                                  { action: 'installDownloaded', appId: spec.id },
                                  { listenProgress: true },
                                )
                              }
                            >
                              <PlayIcon size={14} aria-hidden="true" />
                              <span>
                                {item.installed
                                  ? '从下载包重新安装'
                                  : item.downloaded.kind === 'installerExe' ||
                                      item.downloaded.kind === 'installerMsi'
                                    ? '运行安装程序'
                                    : '安装已下载软件'}
                              </span>
                            </button>
                            <button
                              type="button"
                              className="fl-am-btn"
                              disabled={isBusy}
                              onClick={() =>
                                void runAction(
                                  'reveal-download-' + spec.id,
                                  '打开下载位置',
                                  { action: 'revealDownload', appId: spec.id },
                                )
                              }
                            >
                              <FolderOpenIcon size={14} aria-hidden="true" />
                              <span>打开下载位置</span>
                            </button>
                          </>
                        )}

                        {isGithub && (
                          <button
                            type="button"
                            className="fl-am-btn"
                            disabled={isBusy}
                            onClick={() =>
                              void runAction(`check-${spec.id}`, `检查 ${spec.name} 更新`, {
                                action: 'checkUpdate',
                                appId: spec.id,
                                mirrorPrefix: mirrorDraft,
                              })
                            }
                          >
                            <RotateCwIcon size={14} aria-hidden="true" />
                            <span>检查更新</span>
                          </button>
                        )}

                        {!isWinFsp && (
                          <button
                            type="button"
                            className="fl-am-btn"
                            disabled={isBusy}
                            onClick={() =>
                              void runAction(`pick-${spec.id}`, `关联本地 ${spec.name}`, {
                                action: 'pickCustomPath',
                                appId: spec.id,
                              })
                            }
                          >
                            <FolderOpenIcon size={14} aria-hidden="true" />
                            <span>
                              {item.downloaded && !item.installed
                                ? '已安装？关联主程序'
                                : '关联本地程序'}
                            </span>
                          </button>
                        )}

                        {isTraceDraw && (
                          <button
                            type="button"
                            className="fl-am-btn"
                            disabled={isBusy || !item.installed}
                            onClick={() => void handlePingTraceDraw()}
                          >
                            <LinkIcon size={14} aria-hidden="true" />
                            <span>测试 MCP 连接</span>
                          </button>
                        )}

                        <button
                          type="button"
                          className="fl-am-btn"
                          disabled={isBusy}
                          onClick={() =>
                            void runAction(`reveal-${spec.id}`, `打开 ${spec.name} 目录`, {
                              action: 'reveal',
                              appId: spec.id,
                            })
                          }
                        >
                          <FolderOpenIcon size={14} aria-hidden="true" />
                          <span>打开目录</span>
                        </button>

                        <button
                          type="button"
                          className="fl-am-btn"
                          disabled={isBusy}
                          onClick={() =>
                            void runAction(`open-${spec.id}`, `打开 ${spec.name} 官方仓库`, {
                              action: 'openHomepage',
                              appId: spec.id,
                            })
                          }
                        >
                          <ExternalLinkIcon size={14} aria-hidden="true" />
                          <span>官方仓库</span>
                        </button>

                        {item.customPath && (
                          <button
                            type="button"
                            className="fl-am-btn"
                            disabled={isBusy}
                            onClick={() =>
                              void runAction(
                                `clear-${spec.id}`,
                                `清除 ${spec.name} 自定义路径`,
                                { action: 'clearCustomPath', appId: spec.id },
                              )
                            }
                          >
                            <XIcon size={14} aria-hidden="true" />
                            <span>清除自定义路径</span>
                          </button>
                        )}

                        {item.downloaded && (
                          <button
                            type="button"
                            className="fl-am-btn is-danger"
                            disabled={isBusy}
                            onClick={() => setPending({ id: spec.id, action: 'clearAppData' })}
                          >
                            <TrashIcon size={14} aria-hidden="true" /> 清理下载数据
                          </button>
                        )}

                        {item.installed &&
                          (item.source === 'system' || item.source === 'custom') && (
                            <button
                              type="button"
                              className="fl-am-btn"
                              disabled={isBusy}
                              onClick={() =>
                                void runAction(
                                  'open-installed-' + spec.id,
                                  'Windows 卸载设置',
                                  { action: 'openInstalledApps', appId: spec.id },
                                )
                              }
                            >
                              <SettingsIcon size={14} aria-hidden="true" />
                              <span>卸载程序（Windows 设置）</span>
                            </button>
                          )}

                        {item.installed && item.source === 'managed' && !isWinFsp && (
                          <button
                            type="button"
                            className="fl-am-btn is-danger"
                            disabled={isBusy}
                            onClick={() => setPending({ id: spec.id, action: 'uninstall' })}
                          >
                            <TrashIcon size={14} aria-hidden="true" />
                            <span>卸载托管程序</span>
                          </button>
                        )}

                        {!spec.builtin && (
                          <>
                            <button
                              type="button"
                              className="fl-am-btn"
                              disabled={isBusy}
                              onClick={() => handleEditCustom(spec)}
                            >
                              <PencilIcon size={14} aria-hidden="true" /> <span>编辑</span>
                            </button>
                            <button
                              type="button"
                              className="fl-am-btn is-danger"
                              disabled={isBusy}
                              onClick={() =>
                                void runAction(`remove-${spec.id}`, `移除 ${spec.name}`, {
                                  action: 'removeCustomApp',
                                  appId: spec.id,
                                })
                              }
                            >
                              <TrashIcon size={14} aria-hidden="true" />
                              <span>删除条目</span>
                            </button>
                          </>
                        )}
                      </div>

                      {pending?.id === spec.id && (
                        <div className="fl-am-confirm" role="group" aria-label="确认操作">
                          <span>
                            {pending.action === 'uninstall'
                              ? `卸载 ${spec.name} 并删除托管副本及其目录内的数据？`
                              : `删除 ${item.downloaded?.name} 和下载记录？已安装程序和个人设置会保留。`}
                          </span>
                          <button
                            type="button"
                            className="fl-am-btn"
                            onClick={() => setPending(null)}
                          >
                            取消
                          </button>
                          <button
                            type="button"
                            className="fl-am-btn is-danger"
                            disabled={isBusy}
                            onClick={() => {
                              setPending(null);
                              void runAction(
                                `${pending.action}-${spec.id}`,
                                pending.action === 'uninstall'
                                  ? `卸载 ${spec.name}`
                                  : `清理 ${spec.name} 下载数据`,
                                { action: pending.action, appId: spec.id },
                              );
                            }}
                          >
                            确认删除
                          </button>
                        </div>
                      )}

                      {item.downloaded && (
                        <div className="fl-am-extra">
                          <strong>已下载：{item.downloaded.name}</strong>
                          <div>
                            发布版本：{item.downloaded.tag} ·{' '}
                            {item.downloaded.digest ? '已核验发布摘要' : '发布方未提供摘要'}
                          </div>
                          <code className="fl-am-path">{item.downloaded.path}</code>
                        </div>
                      )}
                      {isGithub && pickerAppId === spec.id && (
                        <ReleaseAssetPicker
                          key={spec.id}
                          selection={releaseSelection}
                          initialTag={
                            spec.source.kind === 'githubRelease'
                              ? spec.source.releaseTag ?? ''
                              : ''
                          }
                          busy={isBusy}
                          onQuery={(tag) => void queryReleases(spec.id, tag)}
                          onClose={() => {
                            setPickerAppId(null);
                            setReleaseSelection(null);
                          }}
                          onDownload={(tag, assetId) => {
                            void runAction(
                              'download-' + spec.id,
                              '下载 ' + spec.name,
                              {
                                action: 'downloadReleaseAsset',
                                appId: spec.id,
                                releaseTag: tag,
                                assetId,
                                mirrorPrefix: mirrorDraft,
                              },
                              { listenProgress: true },
                            );
                          }}
                        />
                      )}

                      {isTraceDraw && pingResult && (
                        <div className="fl-am-extra">
                          <div>
                            MCP 协议：{pingResult.protocolVersion ?? '未知'} · 工具数：
                            {pingResult.tools.length}
                          </div>
                          {pingResult.tools.length > 0 && (
                            <ul className="fl-am-tool-list">
                              {pingResult.tools.map((tool) => (
                                <li key={tool.name}>
                                  <code>{tool.name}</code>
                                  {tool.description ? ` — ${tool.description}` : ''}
                                </li>
                              ))}
                            </ul>
                          )}
                        </div>
                      )}

                      {isWinFsp && activeMounts.length > 0 && (
                        <div className="fl-am-extra">
                          <div>当前已挂载虚拟盘（{activeMounts.length}）</div>
                          {activeMounts.map((mountPath) => (
                            <div key={mountPath} className="fl-am-mount-row">
                              <code className="fl-am-path">{mountPath}</code>
                              <button
                                type="button"
                                className="fl-am-btn"
                                disabled={isBusy}
                                onClick={() => void handleUnmount(mountPath)}
                              >
                                <MinusIcon size={14} aria-hidden="true" /> 卸载
                              </button>
                            </div>
                          ))}
                        </div>
                      )}
                    </article>
                  );
                })
              )}
            </div>
          </>
        )}

        {page === 'add' && (
          <>
            <div className="fl-am-page-head">
              <div>
                <h2>添加软件</h2>
                <p>粘贴 GitHub 链接快速识别，或手动定义下载来源与安装方式。</p>
              </div>
            </div>
            <div className="fl-am-panel-grid">
              <section className="fl-am-drawer fl-am-quick-import-card">
                <div className="fl-am-drawer-title">
                  <span>
                    <SparklesIcon size={14} aria-hidden="true" /> GitHub 链接智能添加
                  </span>
                </div>
                <p className="fl-am-card-note">
                  粘贴仓库地址、owner/repo 或 Release 链接，自动识别最新安装包、匹配规则与主程序。
                </p>
                <div className="fl-am-inline fl-am-quick-import">
                  <input
                    type="text"
                    aria-label="GitHub 仓库链接"
                    placeholder="GitHub 仓库链接、owner/repo 或 Release 链接"
                    value={githubUrlDraft}
                    onChange={(e) => setGithubUrlDraft(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') {
                        e.preventDefault();
                        void handleAddFromGithubUrl();
                      }
                    }}
                  />
                  <button
                    type="button"
                    className="fl-am-btn is-primary"
                    disabled={isBusy || !githubUrlDraft.trim()}
                    onClick={() => void handleAddFromGithubUrl()}
                  >
                    <SparklesIcon size={14} aria-hidden="true" />
                    <span>{busyKey === 'github-import' ? '识别中…' : '智能识别添加'}</span>
                  </button>
                </div>
              </section>

              <section className="fl-am-drawer">
                <div className="fl-am-drawer-title">
                  <span>
                    {form.id ? (
                      <PencilIcon size={14} aria-hidden="true" />
                    ) : (
                      <PlusIcon size={14} aria-hidden="true" />
                    )}{' '}
                    {form.id ? '编辑自定义软件' : '添加自定义软件'}
                  </span>
                  {form.id && (
                    <button
                      type="button"
                      className="fl-am-btn"
                      aria-label="取消编辑"
                      onClick={() => setForm(EMPTY_FORM)}
                    >
                      <XIcon size={14} aria-hidden="true" />
                    </button>
                  )}
                </div>

                <div className="fl-am-grid-2">
                  <label className="fl-am-field">
                    <span>软件名称</span>
                    <input
                      type="text"
                      value={form.name}
                      placeholder="例如 Everything"
                      onChange={(e) => setForm((f) => ({ ...f, name: e.target.value }))}
                    />
                  </label>
                  <label className="fl-am-field">
                    <span>
                      <LayersIcon size={14} aria-hidden="true" /> 分类
                    </span>
                    <select
                      value={form.category}
                      onChange={(e) =>
                        setForm((f) => ({ ...f, category: e.target.value as AppCategory }))
                      }
                    >
                      <option value="system">系统与清理</option>
                      <option value="dev">开发与检索</option>
                      <option value="productivity">浏览器与套件</option>
                      <option value="custom">自定义</option>
                    </select>
                  </label>
                </div>

                <label className="fl-am-field">
                  <span>简介</span>
                  <input
                    type="text"
                    value={form.description}
                    placeholder="简述用途或备注"
                    onChange={(e) => setForm((f) => ({ ...f, description: e.target.value }))}
                  />
                </label>

                <div className="fl-am-grid-2">
                  <label className="fl-am-field">
                    <span>
                      <LinkIcon size={14} aria-hidden="true" /> 下载来源
                    </span>
                    <select
                      value={form.sourceKind}
                      onChange={(e) =>
                        setForm((f) => ({
                          ...f,
                          sourceKind: e.target.value as CustomFormState['sourceKind'],
                        }))
                      }
                    >
                      <option value="githubRelease">GitHub Release</option>
                      <option value="directUrl">直链下载 URL</option>
                      <option value="manualPage">官方下载页</option>
                    </select>
                  </label>
                  <label className="fl-am-field">
                    <span>
                      <DownloadIcon size={14} aria-hidden="true" /> 安装方式
                    </span>
                    <select
                      value={form.installKind}
                      onChange={(e) =>
                        setForm((f) => ({
                          ...f,
                          installKind: e.target.value as AppInstallKind,
                        }))
                      }
                    >
                      <option value="auto">自动识别（按后缀）</option>
                      <option value="portableZip">便携 ZIP 解压</option>
                      <option value="portableExe">便携单文件 EXE</option>
                      <option value="installerExe">EXE 安装向导</option>
                      <option value="installerMsi">MSI 安装包</option>
                      <option value="manual">仅打开官网下载</option>
                    </select>
                  </label>
                </div>

                {form.sourceKind === 'githubRelease' ? (
                  <div className="fl-am-grid-2">
                    <label className="fl-am-field">
                      <span>GitHub 仓库（owner/repo 或完整链接）</span>
                      <div className="fl-am-inline">
                        <input
                          type="text"
                          value={form.repo}
                          placeholder="例如 owner/repo 或 https://github.com/owner/repo"
                          onChange={(e) => setForm((f) => ({ ...f, repo: e.target.value }))}
                        />
                        <button
                          type="button"
                          className="fl-am-btn"
                          disabled={isBusy || !form.repo.trim()}
                          onClick={() => void handleResolveGithubForForm()}
                        >
                          <SparklesIcon size={14} aria-hidden="true" />
                          <span>{busyKey === 'github-resolve' ? '识别中…' : '自动识别'}</span>
                        </button>
                      </div>
                    </label>
                    <label className="fl-am-field">
                      <span>固定发布版本（可选）</span>
                      <input
                        type="text"
                        value={form.releaseTag}
                        placeholder="留空自动跟随最新稳定版"
                        onChange={(e) => setForm((f) => ({ ...f, releaseTag: e.target.value }))}
                      />
                    </label>
                    <label className="fl-am-field">
                      <span>
                        <input
                          type="checkbox"
                          checked={form.includePrerelease}
                          onChange={(e) =>
                            setForm((f) => ({ ...f, includePrerelease: e.target.checked }))
                          }
                        />{' '}
                        包含预发布版本
                      </span>
                    </label>
                    <label className="fl-am-field">
                      <span>安装包匹配规则（逗号分隔，可选）</span>
                      <input
                        type="text"
                        value={form.assetPatterns}
                        placeholder="例如 *win*x64*.zip, *setup*.exe"
                        onChange={(e) => setForm((f) => ({ ...f, assetPatterns: e.target.value }))}
                      />
                    </label>
                  </div>
                ) : (
                  <label className="fl-am-field">
                    <span>
                      {form.sourceKind === 'directUrl' ? '直链下载地址' : '官方下载页 URL'}
                    </span>
                    <input
                      type="url"
                      value={form.url}
                      placeholder="https://..."
                      onChange={(e) => setForm((f) => ({ ...f, url: e.target.value }))}
                    />
                  </label>
                )}

                <div className="fl-am-inline fl-am-form-submit">
                  <label className="fl-am-field fl-am-field-grow">
                    <span>主程序文件名提示（可选）</span>
                    <input
                      type="text"
                      value={form.executableName}
                      placeholder="例如 app.exe"
                      onChange={(e) =>
                        setForm((f) => ({ ...f, executableName: e.target.value }))
                      }
                    />
                  </label>
                  <button
                    type="button"
                    className="fl-am-btn is-primary"
                    disabled={isBusy}
                    onClick={handleSubmitCustom}
                  >
                    <SaveIcon size={14} aria-hidden="true" /> 保存软件
                  </button>
                </div>
              </section>
            </div>
          </>
        )}

        {page === 'settings' && (
          <>
            <div className="fl-am-page-head">
              <div>
                <h2>存放与镜像</h2>
                <p>配置外部软件的默认安装位置与 GitHub 下载镜像。</p>
              </div>
            </div>
            <div className="fl-am-panel-grid">
              <section className="fl-am-drawer">
                <div className="fl-am-drawer-title">
                  <span>
                    <HardDriveIcon size={14} aria-hidden="true" /> 外部软件存放目录
                  </span>
                </div>
                <label className="fl-am-field">
                  <span>
                    外部软件默认存放目录（留空则使用{' '}
                    {snapshot?.settings.defaultStorageDir ||
                      '%LOCALAPPDATA%\\FileLane\\tools'}
                    ）
                  </span>
                  <div className="fl-am-inline">
                    <input
                      type="text"
                      value={storageDraft}
                      placeholder={snapshot?.settings.defaultStorageDir ?? ''}
                      onChange={(e) => setStorageDraft(e.target.value)}
                    />
                    <button
                      type="button"
                      className="fl-am-btn"
                      disabled={isBusy}
                      onClick={() =>
                        void runAction('pick-dir', '选择存放目录', { action: 'pickStorageDir' })
                      }
                    >
                      <FolderOpenIcon size={14} aria-hidden="true" />
                      <span>选择目录</span>
                    </button>
                    <button
                      type="button"
                      className="fl-am-btn"
                      disabled={isBusy}
                      onClick={() =>
                        void runAction('open-dir', '打开存放目录', { action: 'openStorageDir' })
                      }
                    >
                      <FolderOpenIcon size={14} aria-hidden="true" /> <span>打开目录</span>
                    </button>
                  </div>
                </label>
                <p className="fl-am-card-note">
                  留空时使用默认位置{' '}
                  <code className="fl-am-path">
                    {snapshot?.settings.defaultStorageDir || '%LOCALAPPDATA%\\FileLane\\tools'}
                  </code>
                  。
                </p>
              </section>

              <section className="fl-am-drawer">
                <div className="fl-am-drawer-title">
                  <span>
                    <DownloadIcon size={14} aria-hidden="true" /> GitHub 下载镜像
                  </span>
                </div>
                <label className="fl-am-field">
                  <span>GitHub 下载镜像前缀（与归档/CDR 工具共用）</span>
                  <div className="fl-am-inline">
                    <input
                      type="text"
                      value={mirrorDraft}
                      placeholder="例如 https://ghfast.top/，留空直连 GitHub"
                      onChange={(e) => setMirrorDraft(e.target.value)}
                    />
                    <button
                      type="button"
                      className="fl-am-btn is-primary"
                      disabled={isBusy}
                      onClick={() =>
                        void runAction('save-settings', '保存存放与镜像设置', {
                          action: 'saveSettings',
                          storageDir: storageDraft,
                          mirrorPrefix: mirrorDraft,
                        })
                      }
                    >
                      <SaveIcon size={14} aria-hidden="true" /> 保存设置
                    </button>
                  </div>
                </label>
                <p className="fl-am-card-note">
                  镜像留空时直连 GitHub。保存会将存放目录与镜像前缀一起写入。
                </p>
              </section>
            </div>
          </>
        )}
      </div>
    </div>
  );
}
