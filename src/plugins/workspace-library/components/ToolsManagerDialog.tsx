import {
  CheckIcon,
  DownloadIcon,
  ExternalLinkIcon,
  FolderInputIcon,
  FolderOpenIcon,
  HardDriveIcon,
  LinkIcon,
  PuzzleIcon,
  RotateCwIcon,
  SaveIcon,
  SettingsIcon,
  UndoIcon,
  XIcon,
} from '@shared/icons';
import { useCallback, useEffect, useRef, useState } from 'react';
import type { Context } from 'cordis';
import { IPC_COMMANDS, IPC_EVENTS } from '@shared/protocol';
import type { Project } from '../logic/model';
import { archiveRequest } from './ArchivePanel';

export interface ZpaqToolStatus {
  installed: boolean;
  source: 'custom' | 'managed' | 'localfolio' | 'none';
  path: string | null;
  version: string | null;
  minimumVersion: string;
  versionOk: boolean;
  supportsChunks: boolean;
  managedPath: string | null;
  customPath: string | null;
  homepage: string;
}

export interface WinFspToolStatus {
  installed: boolean;
  path: string | null;
  version: string | null;
  homepage: string;
}

export interface ToolsSettings {
  mirrorPrefix: string;
  customZpaqPath: string | null;
}

export interface ToolsStatusSnapshot {
  zpaq: ZpaqToolStatus;
  winfsp: WinFspToolStatus;
  settings: ToolsSettings;
  activeMounts: string[];
  message?: string;
  cancelled?: boolean;
}

type BusyTool = 'zpaq' | 'winfsp' | 'settings' | null;
type ToolPage = 'tools' | 'mounts' | 'settings';

const TOOL_PAGES: readonly { id: ToolPage; label: string; icon: typeof SettingsIcon }[] = [
  { id: 'tools', label: '工具组件', icon: PuzzleIcon },
  { id: 'mounts', label: '虚拟盘', icon: HardDriveIcon },
  { id: 'settings', label: '路径与镜像', icon: LinkIcon },
];

const SOURCE_LABELS: Record<ZpaqToolStatus['source'], string> = {
  custom: '自定义路径',
  managed: '托管副本',
  localfolio: 'LocalFolio 副本',
  none: '未安装',
};

function callTools(
  kernel: Context,
  request: Record<string, unknown>,
): Promise<ToolsStatusSnapshot> {
  return kernel.bridge.invoke(IPC_COMMANDS.LIBRARY_TOOLS, request) as Promise<ToolsStatusSnapshot>;
}

export function useToolsManager(
  kernel: Context,
  onStatusMessage: (msg: string) => void,
  embedded = false,
) {
  const [open, setOpen] = useState(false);
  const [page, setPage] = useState<ToolPage>('tools');
  const [snapshot, setSnapshot] = useState<ToolsStatusSnapshot | null>(null);
  const [loading, setLoading] = useState(false);
  const [busyTool, setBusyTool] = useState<BusyTool>(null);
  const [progressText, setProgressText] = useState('');
  const [error, setError] = useState('');
  const [mirrorDraft, setMirrorDraft] = useState('');
  const [customPathDraft, setCustomPathDraft] = useState('');
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const applySnapshot = useCallback((next: ToolsStatusSnapshot) => {
    if (!mountedRef.current) return;
    setSnapshot(next);
    setMirrorDraft(next.settings.mirrorPrefix ?? '');
    setCustomPathDraft(next.settings.customZpaqPath ?? '');
  }, []);

  const refresh = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const next = await callTools(kernel, { action: 'status' });
      applySnapshot(next);
    } catch (err) {
      if (mountedRef.current) setError(String(err));
    } finally {
      if (mountedRef.current) setLoading(false);
    }
  }, [applySnapshot, kernel]);

  const openDialog = useCallback(() => {
    setOpen(true);
    setPage('tools');
    void refresh();
  }, [refresh]);

  const runToolAction = useCallback(
    async (
      tool: Exclude<BusyTool, null>,
      title: string,
      request: Record<string, unknown>,
      listenProgress = false,
    ) => {
      if (busyTool) return;
      setBusyTool(tool);
      setError('');
      setProgressText(listenProgress ? `正在准备 ${title}…` : '');
      const taskId = listenProgress
        ? kernel.tasks.startTask({ category: 'other', title, total: 1 })
        : null;
      const disposeProgress = listenProgress
        ? kernel.on(IPC_EVENTS.LIBRARY_PROGRESS, (payload) => {
            if (!mountedRef.current || !payload?.message) return;
            setProgressText(payload.message);
            if (taskId) kernel.tasks.updateTask(taskId, { detail: payload.message });
          })
        : null;

      try {
        const next = await callTools(kernel, request);
        applySnapshot(next);
        if (next.message && !next.cancelled) {
          onStatusMessage(next.message);
        }
        if (taskId) {
          if (next.cancelled) {
            kernel.tasks.cancelTask(taskId);
          } else {
            kernel.tasks.completeTask(taskId);
          }
        }
      } catch (err) {
        const msg = String(err);
        if (mountedRef.current) setError(msg);
        if (taskId) kernel.tasks.failTask(taskId, msg);
        onStatusMessage(`${title}失败：${msg}`);
      } finally {
        disposeProgress?.();
        if (mountedRef.current) {
          setBusyTool(null);
          setProgressText('');
        }
      }
    },
    [applySnapshot, busyTool, kernel, onStatusMessage],
  );

  const handleUnmount = useCallback(
    async (mountPath: string) => {
      setBusyTool('winfsp');
      setError('');
      try {
        await archiveRequest(kernel, 'unmount', { path: mountPath } as Project);
        onStatusMessage(`已卸载虚拟盘：${mountPath}`);
        await refresh();
      } catch (err) {
        setError(String(err));
      } finally {
        if (mountedRef.current) setBusyTool(null);
      }
    },
    [kernel, onStatusMessage, refresh],
  );

  const zpaq = snapshot?.zpaq;
  const winfsp = snapshot?.winfsp;
  const isBusy = busyTool !== null;
  const mountCount = snapshot?.activeMounts.length ?? 0;

  const dialog = open ? (
    <div
      className="lib-overlay"
      onClick={() => {
        if (!isBusy && !embedded) setOpen(false);
      }}
    >
      <div
        role="dialog"
        aria-label="工具管理 · 压缩与虚拟挂载"
        className="lib-tools-dialog"
        onClick={(e) => e.stopPropagation()}
      >
        <header className="lib-tools-head">
          <div className="lib-tools-title">
            <span className="lib-tools-title-icon" aria-hidden="true">
              <SettingsIcon size={16} />
            </span>
            <div>
              <strong>工具管理 · 压缩与虚拟挂载</strong>
              <small>
                统一管理项目库归档所需的 <b>zpaqfranz</b> 压缩引擎与只读虚拟盘挂载驱动{' '}
                <b>WinFsp</b>。
              </small>
            </div>
          </div>
          <div className="lib-tools-head-actions">
            <button disabled={isBusy || loading} onClick={() => void refresh()}>
              <RotateCwIcon size={14} aria-hidden="true" className="lib-action-glyph" />{' '}
              {loading ? '检测中…' : '重新检测'}
            </button>
            {!embedded && (
              <button disabled={isBusy} onClick={() => setOpen(false)}>
                <XIcon size={14} aria-hidden="true" className="lib-action-glyph" /> 关闭
              </button>
            )}
          </div>
        </header>

        <div className="lib-tools-tabs" role="tablist" aria-label="工具管理分页">
          {TOOL_PAGES.map((item) => {
            const Icon = item.icon;
            const active = page === item.id;
            return (
              <button
                key={item.id}
                type="button"
                role="tab"
                aria-selected={active}
                aria-label={item.label}
                className={active ? 'is-active' : undefined}
                onClick={() => setPage(item.id)}
              >
                <Icon size={14} aria-hidden="true" />
                <span>{item.label}</span>
                {item.id === 'mounts' && mountCount > 0 && (
                  <span className="lib-tools-tab-count" aria-hidden="true">
                    {mountCount}
                  </span>
                )}
              </button>
            );
          })}
        </div>

        <div className="lib-tools-body">
          {progressText && (
            <div className="lib-tool-progress" role="status">
              {progressText}
            </div>
          )}
          {error && <p className="lib-warn">{error}</p>}

          {page === 'tools' && (
            <div className="lib-tool-grid">
              <section className="lib-tool-card">
                <div className="lib-tool-header">
                  <div className="lib-tool-heading">
                    <span className="lib-tool-icon" aria-hidden="true">
                      <DownloadIcon size={16} />
                    </span>
                    <div>
                      <b>zpaqfranz（压缩与归档引擎）</b>
                      <small className="lib-tool-desc">
                        用于项目库分卷打包（backup -chunk）、校验与按需提取，要求版本 ≥{' '}
                        {zpaq?.minimumVersion ?? '65.11'}。
                      </small>
                    </div>
                  </div>
                  <span
                    className={`lib-tool-badge ${
                      zpaq?.installed ? (zpaq.versionOk ? 'is-ok' : 'is-warn') : 'is-missing'
                    }`}
                  >
                    {zpaq?.installed ? (zpaq.versionOk ? '已就绪' : '版本过低') : '未安装'}
                  </span>
                </div>

                <div className="lib-tool-meta">
                  <div className="lib-tool-meta-row">
                    <span>版本</span>
                    <b>{zpaq?.version ? `v${zpaq.version}` : '未检测到'}</b>
                  </div>
                  <div className="lib-tool-meta-row">
                    <span>来源</span>
                    <b>{zpaq ? SOURCE_LABELS[zpaq.source] : '—'}</b>
                  </div>
                  {zpaq?.path && (
                    <div className="lib-tool-meta-row is-path">
                      <span>路径</span>
                      <code className="lib-tool-path">{zpaq.path}</code>
                    </div>
                  )}
                </div>

                <div className="lib-row lib-tool-actions">
                  <button
                    className={zpaq?.installed && zpaq.versionOk ? undefined : 'primary'}
                    disabled={isBusy}
                    onClick={() =>
                      void runToolAction(
                        'zpaq',
                        '下载安装 zpaqfranz',
                        { action: 'installZpaq', mirrorPrefix: mirrorDraft },
                        true,
                      )
                    }
                  >
                    <DownloadIcon size={14} aria-hidden="true" className="lib-action-glyph" />{' '}
                    {busyTool === 'zpaq'
                      ? '处理中…'
                      : zpaq?.installed
                        ? '升级 / 重装'
                        : '一键下载安装'}
                  </button>
                  <button
                    disabled={isBusy}
                    onClick={() =>
                      void runToolAction('zpaq', '导入 zpaqfranz.exe', { action: 'importZpaq' })
                    }
                  >
                    <FolderInputIcon size={14} aria-hidden="true" className="lib-action-glyph" />{' '}
                    导入本地 exe
                  </button>
                  <button
                    disabled={isBusy}
                    onClick={() => void callTools(kernel, { action: 'reveal', tool: 'zpaq' })}
                  >
                    <FolderOpenIcon size={14} aria-hidden="true" className="lib-action-glyph" />{' '}
                    打开目录
                  </button>
                  <button
                    disabled={isBusy}
                    onClick={() => void callTools(kernel, { action: 'openHomepage', tool: 'zpaq' })}
                  >
                    <ExternalLinkIcon size={14} aria-hidden="true" className="lib-action-glyph" />{' '}
                    官方发布页
                  </button>
                </div>
              </section>

              <section className="lib-tool-card">
                <div className="lib-tool-header">
                  <div className="lib-tool-heading">
                    <span className="lib-tool-icon" aria-hidden="true">
                      <HardDriveIcon size={16} />
                    </span>
                    <div>
                      <b>WinFsp（只读虚拟盘挂载驱动）</b>
                      <small className="lib-tool-desc">
                        为 zpaqfranz-full.exe 提供 Windows 用户态文件系统驱动，启用 `.zpaq`
                        只读挂载与历史版本浏览。
                      </small>
                    </div>
                  </div>
                  <span className={`lib-tool-badge ${winfsp?.installed ? 'is-ok' : 'is-missing'}`}>
                    {winfsp?.installed ? '已安装' : '未安装'}
                  </span>
                </div>

                <div className="lib-tool-meta">
                  <div className="lib-tool-meta-row">
                    <span>版本</span>
                    <b>{winfsp?.version ?? (winfsp?.installed ? '已安装' : '未检测到')}</b>
                  </div>
                  {winfsp?.path && (
                    <div className="lib-tool-meta-row is-path">
                      <span>路径</span>
                      <code className="lib-tool-path">{winfsp.path}</code>
                    </div>
                  )}
                </div>

                <div className="lib-row lib-tool-actions">
                  <button
                    className={winfsp?.installed ? undefined : 'primary'}
                    disabled={isBusy}
                    onClick={() =>
                      void runToolAction(
                        'winfsp',
                        '下载并安装 WinFsp',
                        { action: 'installWinFsp', mirrorPrefix: mirrorDraft },
                        true,
                      )
                    }
                  >
                    <DownloadIcon size={14} aria-hidden="true" className="lib-action-glyph" />{' '}
                    {busyTool === 'winfsp'
                      ? '处理中…'
                      : winfsp?.installed
                        ? '重新安装'
                        : '下载并启动安装器'}
                  </button>
                  <button
                    disabled={isBusy}
                    onClick={() =>
                      void runToolAction(
                        'winfsp',
                        '运行本地 WinFsp MSI',
                        { action: 'importWinFsp' },
                        true,
                      )
                    }
                  >
                    <FolderInputIcon size={14} aria-hidden="true" className="lib-action-glyph" />{' '}
                    运行本地 MSI
                  </button>
                  {winfsp?.installed && (
                    <button
                      disabled={isBusy}
                      onClick={() => void callTools(kernel, { action: 'reveal', tool: 'winfsp' })}
                    >
                      <FolderOpenIcon size={14} aria-hidden="true" className="lib-action-glyph" />{' '}
                      打开目录
                    </button>
                  )}
                  <button
                    disabled={isBusy}
                    onClick={() => void callTools(kernel, { action: 'openHomepage', tool: 'winfsp' })}
                  >
                    <ExternalLinkIcon size={14} aria-hidden="true" className="lib-action-glyph" />{' '}
                    官方下载页
                  </button>
                </div>
              </section>
            </div>
          )}

          {page === 'mounts' && (
            <div className="lib-tool-grid">
              {snapshot && snapshot.activeMounts.length > 0 ? (
                <section className="lib-tool-card">
                  <div className="lib-tool-header">
                    <div className="lib-tool-heading">
                      <span className="lib-tool-icon" aria-hidden="true">
                        <HardDriveIcon size={16} />
                      </span>
                      <div>
                        <b>当前已挂载虚拟盘</b>
                        <small className="lib-tool-desc">
                          从项目库归档挂载的只读 `.zpaq` 虚拟盘，可在此查看路径并卸载。
                        </small>
                      </div>
                    </div>
                    <span className="lib-tool-badge is-ok">{mountCount} 个</span>
                  </div>
                  <div className="lib-mount-list">
                    {snapshot.activeMounts.map((mountPath) => (
                      <div key={mountPath} className="lib-mount-row">
                        <code className="lib-tool-path">{mountPath}</code>
                        <button disabled={isBusy} onClick={() => void handleUnmount(mountPath)}>
                          <XIcon size={14} aria-hidden="true" className="lib-action-glyph" /> 卸载
                        </button>
                      </div>
                    ))}
                  </div>
                </section>
              ) : (
                <div className="lib-tool-empty">
                  <span className="lib-tool-empty-icon" aria-hidden="true">
                    <HardDriveIcon size={22} />
                  </span>
                  <b>{loading ? '正在检测挂载状态…' : '当前没有已挂载的虚拟盘'}</b>
                  <small>在项目库归档中挂载 `.zpaq` 压缩包后，可在此查看并卸载。</small>
                </div>
              )}
            </div>
          )}

          {page === 'settings' && (
            <div className="lib-tool-grid">
              <section className="lib-tool-card">
                <div className="lib-tool-header">
                  <div className="lib-tool-heading">
                    <span className="lib-tool-icon" aria-hidden="true">
                      <FolderOpenIcon size={16} />
                    </span>
                    <div>
                      <b>zpaqfranz 自定义路径</b>
                      <small className="lib-tool-desc">
                        留空时使用托管副本；也可以指定本地已有的 zpaqfranz.exe。
                      </small>
                    </div>
                  </div>
                </div>
                <label className="lib-tool-field">
                  <span>自定义 zpaqfranz.exe 路径（留空使用托管副本）</span>
                  <div className="lib-tool-input-row">
                    <input
                      type="text"
                      placeholder={zpaq?.managedPath ?? '例如：D:\\Tools\\zpaqfranz.exe'}
                      value={customPathDraft}
                      onChange={(e) => setCustomPathDraft(e.target.value)}
                    />
                    <button
                      disabled={isBusy}
                      onClick={() =>
                        void runToolAction('settings', '保存 zpaqfranz 路径', {
                          action: 'saveSettings',
                          customZpaqPath: customPathDraft,
                        })
                      }
                    >
                      <CheckIcon size={14} aria-hidden="true" className="lib-action-glyph" /> 应用路径
                    </button>
                    {customPathDraft && (
                      <button
                        disabled={isBusy}
                        onClick={() =>
                          void runToolAction('settings', '恢复默认路径', {
                            action: 'saveSettings',
                            customZpaqPath: '',
                          })
                        }
                      >
                        <UndoIcon size={14} aria-hidden="true" className="lib-action-glyph" />{' '}
                        恢复默认
                      </button>
                    )}
                  </div>
                </label>
              </section>

              <section className="lib-tool-card">
                <div className="lib-tool-header">
                  <div className="lib-tool-heading">
                    <span className="lib-tool-icon" aria-hidden="true">
                      <LinkIcon size={16} />
                    </span>
                    <div>
                      <b>GitHub 下载镜像</b>
                      <small className="lib-tool-desc">
                        下载 zpaqfranz 与 WinFsp 时使用的 GitHub 镜像前缀，与软件管理共用。
                      </small>
                    </div>
                  </div>
                </div>
                <label className="lib-tool-field">
                  <span>GitHub 下载镜像前缀（可选）</span>
                  <div className="lib-tool-input-row">
                    <input
                      type="text"
                      placeholder="例如：https://ghfast.top/，留空直连 GitHub"
                      value={mirrorDraft}
                      onChange={(e) => setMirrorDraft(e.target.value)}
                    />
                    <button
                      disabled={isBusy}
                      onClick={() =>
                        void runToolAction('settings', '保存镜像设置', {
                          action: 'saveSettings',
                          mirrorPrefix: mirrorDraft,
                        })
                      }
                    >
                      <SaveIcon size={14} aria-hidden="true" className="lib-action-glyph" />{' '}
                      保存镜像设置
                    </button>
                  </div>
                </label>
              </section>
            </div>
          )}
        </div>
      </div>
    </div>
  ) : null;

  return { open: openDialog, refresh, dialog, snapshot };
}
