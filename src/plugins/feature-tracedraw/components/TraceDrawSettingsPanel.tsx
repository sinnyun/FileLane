import { useCallback, useEffect, useRef, useState } from 'react';
import type { Context } from 'cordis';
import {
  CheckIcon,
  DownloadIcon,
  ExternalLinkIcon,
  FolderOpenIcon,
  LinkIcon,
  PuzzleIcon,
  RotateCwIcon,
  SaveIcon,
  XIcon,
} from '@shared/icons';
import {
  IPC_EVENTS,
  type TraceDrawPingResponse,
  type TraceDrawToolsSnapshot,
} from '@shared/protocol';
import { createTraceDrawClientService } from '../logic/service';
import './TraceDrawSettingsPanel.css';

const SOURCE_LABELS: Record<TraceDrawToolsSnapshot['tracedraw']['source'], string> = {
  custom: '自定义路径',
  managed: '托管副本',
  system: '系统检测',
  none: '未安装',
};

type PanelPage = 'tools' | 'settings';

const PANEL_PAGES: readonly { id: PanelPage; label: string; icon: typeof PuzzleIcon }[] = [
  { id: 'tools', label: '工具状态', icon: PuzzleIcon },
  { id: 'settings', label: '路径与连接', icon: LinkIcon },
];

export function TraceDrawSettingsPanel({ ctx }: { ctx: Context }) {
  const service = ctx.tracedraw ?? createTraceDrawClientService(ctx);
  const [page, setPage] = useState<PanelPage>('tools');
  const [snapshot, setSnapshot] = useState<TraceDrawToolsSnapshot | null>(null);
  const [mirrorDraft, setMirrorDraft] = useState('');
  const [customPathDraft, setCustomPathDraft] = useState('');
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState(false);
  const [progressText, setProgressText] = useState('');
  const [statusMessage, setStatusMessage] = useState('');
  const [error, setError] = useState('');
  const [pingResult, setPingResult] = useState<TraceDrawPingResponse | null>(null);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const applySnapshot = useCallback((next: TraceDrawToolsSnapshot) => {
    if (!mountedRef.current) return;
    setSnapshot(next);
    setMirrorDraft(next.settings.mirrorPrefix ?? '');
    setCustomPathDraft(next.settings.customTracedrawPath ?? '');
  }, []);

  const refresh = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const next = await service.getStatus();
      applySnapshot(next);
    } catch (err) {
      if (mountedRef.current) setError(String(err));
    } finally {
      if (mountedRef.current) setLoading(false);
    }
  }, [applySnapshot, service]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const runAction = useCallback(
    async (
      title: string,
      action: () => Promise<TraceDrawToolsSnapshot>,
      listenProgress = false,
    ) => {
      if (busy) return;
      setBusy(true);
      setError('');
      setStatusMessage('');
      setProgressText(listenProgress ? `正在准备 ${title}…` : '');
      const taskId = listenProgress
        ? ctx.tasks.startTask({ category: 'other', title, total: 1 })
        : null;
      const dispose = listenProgress
        ? ctx.on(IPC_EVENTS.TRACEDRAW_PROGRESS, (payload) => {
            if (!mountedRef.current || !payload?.message) return;
            setProgressText(payload.message);
            if (taskId) ctx.tasks.updateTask(taskId, { detail: payload.message });
          })
        : null;

      try {
        const next = await action();
        applySnapshot(next);
        if (mountedRef.current && next.message && !next.cancelled) {
          setStatusMessage(next.message);
        }
        if (taskId) {
          if (next.cancelled) ctx.tasks.cancelTask(taskId);
          else ctx.tasks.completeTask(taskId);
        }
      } catch (err) {
        const msg = String(err);
        if (mountedRef.current) setError(msg);
        if (taskId) ctx.tasks.failTask(taskId, msg);
      } finally {
        dispose?.();
        if (mountedRef.current) {
          setBusy(false);
          setProgressText('');
        }
      }
    },
    [applySnapshot, busy, ctx],
  );

  const handlePing = useCallback(async () => {
    if (busy) return;
    setBusy(true);
    setError('');
    setStatusMessage('');
    setPingResult(null);
    try {
      const res = await service.pingMcp();
      if (!mountedRef.current) return;
      setPingResult(res);
      setStatusMessage(`MCP 连接成功，共发现 ${res.tools.length} 个工具`);
    } catch (err) {
      if (mountedRef.current) setError(`MCP 连接测试失败：${String(err)}`);
    } finally {
      if (mountedRef.current) setBusy(false);
    }
  }, [busy, service]);

  const td = snapshot?.tracedraw;

  return (
    <div className="fl-td-settings">
      <div className="fl-td-tabs" role="tablist" aria-label="TraceDraw 分页">
        {PANEL_PAGES.map((item) => {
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
            </button>
          );
        })}
      </div>

      <div className="fl-td-body">
        {progressText && (
          <p className="fl-td-progress" role="status">
            {progressText}
          </p>
        )}
        {statusMessage && (
          <p className="fl-td-ok" role="status">
            <CheckIcon size={14} aria-hidden="true" /> {statusMessage}
          </p>
        )}
        {error && (
          <p className="fl-td-error" role="alert">
            {error}
          </p>
        )}

        {page === 'tools' ? (
          <>
            <section className="fl-td-card">
              <div className="fl-td-header">
                <div className="fl-td-heading">
                  <span className="fl-td-icon" aria-hidden="true">
                    <PuzzleIcon size={16} />
                  </span>
                  <div>
                    <strong>TraceDraw（开源 .cdr 矢量引擎 · MCP）</strong>
                    <small>
                      用于读取、脚本化批量替换模板图层、转曲、自动标注与导出 `.cdr` 文件，无需安装
                      CorelDRAW。
                    </small>
                  </div>
                </div>
                <span className={`fl-td-badge ${td?.installed ? 'is-ok' : 'is-missing'}`}>
                  {td?.installed ? '已就绪' : '未安装'}
                </span>
              </div>

              <div className="fl-td-meta">
                <div className="fl-td-meta-row">
                  <span>版本</span>
                  <b>{td?.version ? `v${td.version}` : '未检测到'}</b>
                </div>
                <div className="fl-td-meta-row">
                  <span>来源</span>
                  <b>{td ? SOURCE_LABELS[td.source] : '—'}</b>
                </div>
                {td?.path && (
                  <div className="fl-td-meta-row is-path">
                    <span>路径</span>
                    <code className="fl-td-path">{td.path}</code>
                  </div>
                )}
              </div>

              <div className="fl-td-actions">
                <button
                  type="button"
                  className={td?.installed ? undefined : 'primary'}
                  disabled={busy || loading}
                  onClick={() =>
                    void runAction(
                      '下载安装 TraceDraw',
                      () => service.manageTool({ action: 'install', mirrorPrefix: mirrorDraft }),
                      true,
                    )
                  }
                >
                  <DownloadIcon size={14} aria-hidden="true" />
                  <span>{td?.installed ? '重新下载托管副本' : '一键下载安装'}</span>
                </button>

                <button
                  type="button"
                  disabled={busy || loading}
                  onClick={() =>
                    void runAction('选择本地 TraceDraw', () =>
                      service.manageTool({ action: 'pickCustomPath' }),
                    )
                  }
                >
                  <FolderOpenIcon size={14} aria-hidden="true" />
                  <span>选择本地 tracedraw.exe</span>
                </button>

                <button
                  type="button"
                  disabled={busy || loading || !td?.installed}
                  onClick={() => void handlePing()}
                >
                  <LinkIcon size={14} aria-hidden="true" /> <span>测试 MCP 连接</span>
                </button>

                <button type="button" disabled={busy || loading} onClick={() => void refresh()}>
                  <RotateCwIcon size={14} aria-hidden="true" />{' '}
                  <span>{loading ? '检测中…' : '重新检测'}</span>
                </button>

                <button
                  type="button"
                  disabled={busy}
                  onClick={() =>
                    void runAction('打开 TraceDraw 发布页', () =>
                      service.manageTool({ action: 'openHomepage' }),
                    )
                  }
                >
                  <ExternalLinkIcon size={14} aria-hidden="true" />
                  <span>发布页</span>
                </button>
              </div>
            </section>

            {pingResult && (
              <section className="fl-td-ping-box">
                <div className="fl-td-ping-title">
                  <span>MCP 协议：{pingResult.protocolVersion ?? '未知'}</span>
                  <span>工具数：{pingResult.tools.length}</span>
                </div>
                {pingResult.tools.length > 0 ? (
                  <ul className="fl-td-tool-list">
                    {pingResult.tools.map((tool) => (
                      <li key={tool.name}>
                        <code>{tool.name}</code>
                        {tool.description && <span>{tool.description}</span>}
                      </li>
                    ))}
                  </ul>
                ) : (
                  <small>握手成功，但服务端未返回工具列表。</small>
                )}
              </section>
            )}
          </>
        ) : (
          <section className="fl-td-card">
            <div className="fl-td-header">
              <div className="fl-td-heading">
                <span className="fl-td-icon" aria-hidden="true">
                  <LinkIcon size={16} />
                </span>
                <div>
                  <strong>路径与下载镜像</strong>
                  <small>配置 TraceDraw 可执行文件来源与 GitHub 下载镜像前缀。</small>
                </div>
              </div>
            </div>
            <div className="fl-td-form">
              <label className="fl-td-field">
                <span>GitHub 镜像前缀（与项目库工具共用）</span>
                <input
                  type="text"
                  value={mirrorDraft}
                  placeholder="例如 https://ghfast.top/"
                  onChange={(e) => setMirrorDraft(e.target.value)}
                />
              </label>

              <label className="fl-td-field">
                <span>自定义 tracedraw.exe 路径</span>
                <div className="fl-td-inline">
                  <input
                    type="text"
                    value={customPathDraft}
                    placeholder="留空则优先使用托管副本或系统路径"
                    onChange={(e) => setCustomPathDraft(e.target.value)}
                  />
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() =>
                      void runAction('保存 TraceDraw 设置', () =>
                        service.manageTool({
                          action: 'saveSettings',
                          mirrorPrefix: mirrorDraft,
                          customTracedrawPath: customPathDraft,
                        }),
                      )
                    }
                  >
                    <SaveIcon size={14} aria-hidden="true" /> 保存
                  </button>
                  {td?.customPath && (
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() =>
                        void runAction('清除自定义路径', () =>
                          service.manageTool({ action: 'clearCustomPath' }),
                        )
                      }
                    >
                      <XIcon size={14} aria-hidden="true" /> 清除
                    </button>
                  )}
                </div>
              </label>
            </div>
          </section>
        )}
      </div>
    </div>
  );
}
