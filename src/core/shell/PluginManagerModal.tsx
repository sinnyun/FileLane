import { XIcon } from '@shared/icons';
import { useEffect, useState, useSyncExternalStore } from 'react';
import { IPC_COMMANDS } from '@shared/protocol';
import type { FrontendKernel } from '../kernel/kernel';

interface PluginManagerModalProps {
  kernel: FrontendKernel;
  open: boolean;
  embedded?: boolean;
  onClose: () => void;
}

interface BackendPluginRow {
  id: string;
  enabled: boolean;
  error: string | null;
}

export function PluginManagerModal({ kernel, open, onClose, embedded }: PluginManagerModalProps) {
  const plugins = useSyncExternalStore(
    (listener) => kernel.subscribe(listener),
    () => kernel.getPlugins(),
  );
  const [backendPlugins, setBackendPlugins] = useState<BackendPluginRow[] | null>(null);

  useEffect(() => {
    if (!open) {
      return;
    }
    let cancelled = false;
    void (async () => {
      try {
        const [config, hostInfo] = await Promise.all([
          kernel.bridge.invoke(IPC_COMMANDS.HOST_READ_PLUGINS_CONFIG, undefined),
          kernel.bridge.invoke(IPC_COMMANDS.HOST_GET_INFO, undefined),
        ]);
        if (cancelled) {
          return;
        }
        const ids = new Set<string>([
          ...Object.keys(config.backend),
          ...hostInfo.enabledBackendPlugins,
        ]);
        const rows: BackendPluginRow[] = Array.from(ids).map((id) => ({
          id,
          enabled: config.backend[id]?.enabled ?? hostInfo.enabledBackendPlugins.includes(id),
          error: null,
        }));
        setBackendPlugins(rows);
      } catch (err) {
        if (!cancelled) {
          console.warn('[PluginManagerModal] Failed to load backend plugin state:', err);
          setBackendPlugins([]);
        }
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [kernel, open]);

  const loadingBackend = open && backendPlugins === null;

  useEffect(() => {
    if (!open || embedded) {
      return;
    }
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, onClose, embedded]);

  if (!open) {
    return null;
  }

  const handleToggleFrontend = async (id: string, nextEnabled: boolean) => {
    if (nextEnabled) {
      await kernel.enablePlugin(id);
    } else {
      await kernel.disablePlugin(id);
    }
  };

  const handleToggleBackend = async (id: string, nextEnabled: boolean) => {
    try {
      const result = await kernel.bridge.invoke(IPC_COMMANDS.HOST_SET_BACKEND_PLUGIN, {
        pluginId: id,
        enabled: nextEnabled,
      });
      setBackendPlugins((prev) =>
        (prev ?? []).map((row) =>
          row.id === id ? { ...row, enabled: result.enabled, error: null } : row,
        ),
      );
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      setBackendPlugins((prev) =>
        (prev ?? []).map((row) => (row.id === id ? { ...row, error: message } : row)),
      );
    }
  };

  const content = (
    <div className="fl-modal-body">
      <section>
        <h3 className="fl-section-heading">前端插件 ({plugins.length})</h3>
        {plugins.length === 0 ? (
          <div className="fl-plugin-desc">当前宿主未注册任何前端插件。</div>
        ) : (
          <div className="fl-plugin-list">
            {plugins.map((plugin) => (
              <div key={plugin.manifest.id} className="fl-plugin-row">
                <div className="fl-plugin-info">
                  <div className="fl-plugin-name-row">
                    <span className="fl-plugin-name">{plugin.manifest.name}</span>
                    <span className="fl-plugin-badge">{plugin.manifest.category}</span>
                    <span className="fl-plugin-badge">v{plugin.manifest.version}</span>
                    {plugin.status === 'waiting' && (
                      <span className="fl-plugin-badge">等待服务 {plugin.missing.join('、')}</span>
                    )}
                    {plugin.status === 'starting' && (
                      <span className="fl-plugin-badge">启动中</span>
                    )}
                    {plugin.active && (
                      <span className="fl-plugin-badge fl-plugin-badge-active">已激活</span>
                    )}
                  </div>
                  <div className="fl-plugin-desc">{plugin.manifest.description}</div>
                  {plugin.error && <div className="fl-plugin-error">{plugin.error}</div>}
                </div>
                <label className="fl-toggle-label">
                  <input
                    type="checkbox"
                    checked={plugin.enabled}
                    onChange={(event) => {
                      void handleToggleFrontend(plugin.manifest.id, event.target.checked);
                    }}
                  />
                  {plugin.enabled ? '开启' : '关闭'}
                </label>
              </div>
            ))}
          </div>
        )}
      </section>

      <section>
        <h3 className="fl-section-heading">后端插件</h3>
        {loadingBackend ? (
          <div className="fl-plugin-desc">正在加载后端插件状态…</div>
        ) : !backendPlugins || backendPlugins.length === 0 ? (
          <div className="fl-plugin-desc">宿主未报告任何后端插件。</div>
        ) : (
          <div className="fl-plugin-list">
            {backendPlugins.map((plugin) => (
              <div key={plugin.id} className="fl-plugin-row">
                <div className="fl-plugin-info">
                  <div className="fl-plugin-name-row">
                    <span className="fl-plugin-name">{plugin.id}</span>
                    {plugin.enabled && (
                      <span className="fl-plugin-badge fl-plugin-badge-active">已启用</span>
                    )}
                  </div>
                  {plugin.error && <div className="fl-plugin-error">{plugin.error}</div>}
                </div>
                <label className="fl-toggle-label">
                  <input
                    type="checkbox"
                    checked={plugin.enabled}
                    onChange={(event) => {
                      void handleToggleBackend(plugin.id, event.target.checked);
                    }}
                  />
                  {plugin.enabled ? '开启' : '关闭'}
                </label>
              </div>
            ))}
          </div>
        )}
      </section>
    </div>
  );
  if (embedded) return content;
  return (
    <div
      className="fl-modal-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label="插件管理"
      onClick={(event) => {
        if (event.target === event.currentTarget) {
          onClose();
        }
      }}
    >
      <div className="fl-modal">
        <div className="fl-modal-header">
          <h2 className="fl-modal-title">插件管理</h2>
          <button type="button" className="fl-btn" onClick={onClose}>
            <XIcon size={14} />关闭
          </button>
        </div>

        {content}
      </div>
    </div>
  );
}
