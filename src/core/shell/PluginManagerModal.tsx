import { useEffect, useState, useSyncExternalStore } from 'react';
import { IPC_COMMANDS } from '@shared/protocol';
import type { FrontendKernel } from '../kernel/kernel';

interface PluginManagerModalProps {
  kernel: FrontendKernel;
  open: boolean;
  onClose: () => void;
}

interface BackendPluginRow {
  id: string;
  enabled: boolean;
  error: string | null;
}

export function PluginManagerModal({ kernel, open, onClose }: PluginManagerModalProps) {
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
    if (!open) {
      return;
    }
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, onClose]);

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

  return (
    <div
      className="fl-modal-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label="Plugin Manager"
      onClick={(event) => {
        if (event.target === event.currentTarget) {
          onClose();
        }
      }}
    >
      <div className="fl-modal">
        <div className="fl-modal-header">
          <h2 className="fl-modal-title">Plugin Manager</h2>
          <button type="button" className="fl-btn" onClick={onClose}>
            Close
          </button>
        </div>

        <div className="fl-modal-body">
          <section>
            <h3 className="fl-section-heading">Frontend Plugins ({plugins.length})</h3>
            {plugins.length === 0 ? (
              <div className="fl-plugin-desc">No frontend plugins registered in this host.</div>
            ) : (
              <div className="fl-plugin-list">
                {plugins.map((plugin) => (
                  <div key={plugin.manifest.id} className="fl-plugin-row">
                    <div className="fl-plugin-info">
                      <div className="fl-plugin-name-row">
                        <span className="fl-plugin-name">{plugin.manifest.name}</span>
                        <span className="fl-plugin-badge">{plugin.manifest.category}</span>
                        <span className="fl-plugin-badge">v{plugin.manifest.version}</span>
                        {plugin.active && (
                          <span className="fl-plugin-badge fl-plugin-badge-active">active</span>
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
                      {plugin.enabled ? 'On' : 'Off'}
                    </label>
                  </div>
                ))}
              </div>
            )}
          </section>

          <section>
            <h3 className="fl-section-heading">Backend Plugins</h3>
            {loadingBackend ? (
              <div className="fl-plugin-desc">Loading backend plugin status…</div>
            ) : !backendPlugins || backendPlugins.length === 0 ? (
              <div className="fl-plugin-desc">No backend plugins reported by host.</div>
            ) : (
              <div className="fl-plugin-list">
                {backendPlugins.map((plugin) => (
                  <div key={plugin.id} className="fl-plugin-row">
                    <div className="fl-plugin-info">
                      <div className="fl-plugin-name-row">
                        <span className="fl-plugin-name">{plugin.id}</span>
                        {plugin.enabled && (
                          <span className="fl-plugin-badge fl-plugin-badge-active">enabled</span>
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
                      {plugin.enabled ? 'On' : 'Off'}
                    </label>
                  </div>
                ))}
              </div>
            )}
          </section>
        </div>
      </div>
    </div>
  );
}
