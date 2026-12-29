import { CheckIcon, DownloadIcon, ExternalLinkIcon, FolderInputIcon, FolderOpenIcon, RotateCwIcon, SaveIcon, SettingsIcon, UndoIcon, XIcon } from '@shared/icons';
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
        <div className="lib-row">
          <strong><SettingsIcon size={14} aria-hidden="true" className="lib-action-glyph" /> 工具管理 · 压缩与虚拟挂载</strong>
          <button disabled={isBusy || loading} onClick={() => void refresh()}>
            <RotateCwIcon size={14} aria-hidden="true" className="lib-action-glyph" /> {loading ? '检测中…' : '重新检测'}
          </button>
          {!embedded && (
            <button disabled={isBusy} onClick={() => setOpen(false)}>
              <XIcon size={14} aria-hidden="true" className="lib-action-glyph" /> 关闭
            </button>
          )}
        </div>

        <small>
          统一管理项目库归档所需的 <b>zpaqfranz</b> 压缩引擎与只读虚拟盘挂载驱动 <b>WinFsp</b>。
        </small>

        {progressText && (
          <div className="lib-tool-progress" role="status">
            {progressText}
          </div>
        )}
        {error && <p className="lib-warn">{error}</p>}

        {/* zpaqfranz card */}
        <section className="lib-tool-card">
          <div className="lib-tool-header">
            <div>
              <b>zpaqfranz（压缩与归档引擎）</b>
              <small className="lib-tool-desc">
                用于项目库分卷打包（backup -chunk）、校验与按需提取，要求版本 ≥{' '}
                {zpaq?.minimumVersion ?? '65.11'}。
              </small>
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
            <span>
              版本：{zpaq?.version ? `v${zpaq.version}` : '未检测到'} · 来源：
              {zpaq ? SOURCE_LABELS[zpaq.source] : '—'}
            </span>
            {zpaq?.path && <small className="lib-tool-path">{zpaq.path}</small>}
          </div>

          <div className="lib-row">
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
              <DownloadIcon size={14} aria-hidden="true" className="lib-action-glyph" /> {busyTool === 'zpaq' ? '处理中…' : zpaq?.installed ? '升级 / 重装' : '一键下载安装'}
            </button>
            <button
              disabled={isBusy}
              onClick={() =>
                void runToolAction('zpaq', '导入 zpaqfranz.exe', { action: 'importZpaq' })
              }
            >
              <FolderInputIcon size={14} aria-hidden="true" className="lib-action-glyph" /> 导入本地 exe
            </button>
            <button
              disabled={isBusy}
              onClick={() => void callTools(kernel, { action: 'reveal', tool: 'zpaq' })}
            >
              <FolderOpenIcon size={14} aria-hidden="true" className="lib-action-glyph" /> 打开目录
            </button>
            <button
              disabled={isBusy}
              onClick={() => void callTools(kernel, { action: 'openHomepage', tool: 'zpaq' })}
            >
              <ExternalLinkIcon size={14} aria-hidden="true" className="lib-action-glyph" /> 官方发布页
            </button>
          </div>

          <label>
            自定义 zpaqfranz.exe 路径（留空使用托管副本）
            <div className="lib-row">
              <input
                type="text"
                placeholder={zpaq?.managedPath ?? '例如：D:\\Tools\\zpaqfranz.exe'}
                value={customPathDraft}
                onChange={(e) => setCustomPathDraft(e.target.value)}
                style={{ flex: 1 }}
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
                  <UndoIcon size={14} aria-hidden="true" className="lib-action-glyph" /> 恢复默认
                </button>
              )}
            </div>
          </label>
        </section>

        {/* WinFsp card */}
        <section className="lib-tool-card">
          <div className="lib-tool-header">
            <div>
              <b>WinFsp（只读虚拟盘挂载驱动）</b>
              <small className="lib-tool-desc">
                为 zpaqfranz-full.exe 提供 Windows 用户态文件系统驱动，启用 `.zpaq`
                只读挂载与历史版本浏览。
              </small>
            </div>
            <span className={`lib-tool-badge ${winfsp?.installed ? 'is-ok' : 'is-missing'}`}>
              {winfsp?.installed ? '已安装' : '未安装'}
            </span>
          </div>

          <div className="lib-tool-meta">
            <span>版本：{winfsp?.version ?? (winfsp?.installed ? '已安装' : '未检测到')}</span>
            {winfsp?.path && <small className="lib-tool-path">{winfsp.path}</small>}
          </div>

          <div className="lib-row">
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
              <DownloadIcon size={14} aria-hidden="true" className="lib-action-glyph" /> {busyTool === 'winfsp'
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
              <FolderInputIcon size={14} aria-hidden="true" className="lib-action-glyph" /> 运行本地 MSI
            </button>
            {winfsp?.installed && (
              <button
                disabled={isBusy}
                onClick={() => void callTools(kernel, { action: 'reveal', tool: 'winfsp' })}
              >
                <FolderOpenIcon size={14} aria-hidden="true" className="lib-action-glyph" /> 打开目录
              </button>
            )}
            <button
              disabled={isBusy}
              onClick={() => void callTools(kernel, { action: 'openHomepage', tool: 'winfsp' })}
            >
              <ExternalLinkIcon size={14} aria-hidden="true" className="lib-action-glyph" /> 官方下载页
            </button>
          </div>
        </section>

        {/* Mirror settings */}
        <section className="lib-tool-card">
          <label>
            GitHub 下载镜像前缀（可选）
            <div className="lib-row">
              <input
                type="text"
                placeholder="例如：https://ghfast.top/，留空直连 GitHub"
                value={mirrorDraft}
                onChange={(e) => setMirrorDraft(e.target.value)}
                style={{ flex: 1 }}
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
                <SaveIcon size={14} aria-hidden="true" className="lib-action-glyph" /> 保存镜像设置
              </button>
            </div>
          </label>
        </section>

        {/* Active virtual mounts */}
        {snapshot && snapshot.activeMounts.length > 0 && (
          <section className="lib-tool-card">
            <b>当前已挂载虚拟盘（{snapshot.activeMounts.length}）</b>
            {snapshot.activeMounts.map((mountPath) => (
              <div key={mountPath} className="lib-row" style={{ justifyContent: 'space-between' }}>
                <small className="lib-tool-path">{mountPath}</small>
                <button disabled={isBusy} onClick={() => void handleUnmount(mountPath)}>
                  <XIcon size={14} aria-hidden="true" className="lib-action-glyph" /> 卸载
                </button>
              </div>
            ))}
          </section>
        )}
      </div>
    </div>
  ) : null;

  return { open: openDialog, refresh, dialog, snapshot };
}
