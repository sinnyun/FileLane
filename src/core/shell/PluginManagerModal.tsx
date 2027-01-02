import { matchesPlugin, PLUGIN_FUNCTIONS, PluginFilterControls, PluginManagementContext, type PluginManagementSource } from '@shared/PluginFilters';
import { HardDriveIcon, LayersIcon, LinkIcon, PlayIcon, PuzzleIcon, RotateCwIcon, XIcon } from '@shared/icons';
import { useEffect, useState, useSyncExternalStore } from 'react';
import { IPC_COMMANDS } from '@shared/protocol';
import type { FrontendKernel } from '../kernel/kernel';
import { backendGroup, backendName, backendSearch, frontendGroup, frontendSearch, functionLabel, managementStates, type BackendPluginRow } from './pluginManagement';
import './PluginManager.css';

interface PluginManagerModalProps {
  kernel: FrontendKernel;
  open: boolean;
  embedded?: boolean;
  onClose: () => void;
}

const sources = [
  ['all','全部',LayersIcon],
  ['builtin','内置',HardDriveIcon],
  ['installed','已安装扩展',PuzzleIcon],
  ['repository','扩展仓库',LinkIcon],
] as const;
function FunctionBadges({ groups }: { groups: readonly string[] }) {
  return <>{groups.map(group => <span className="fl-plugin-badge" key={group}>{functionLabel(group)}</span>)}</>;
}

export function PluginManagerModal({ kernel, open, onClose, embedded }: PluginManagerModalProps) {
  const plugins = useSyncExternalStore(
    (listener) => kernel.subscribe(listener),
    () => kernel.getPlugins(),
  );
  const settings = useSyncExternalStore(
    (listener) => kernel.ui.subscribe(listener),
    () => kernel.ui.getSnapshot().settings,
  );
  const PackageManager = settings.find(section => section.id === 'feature-extension-host')?.component;
  const [backendLoadError, setBackendLoadError] = useState<string | null>(null);
  const [backendPlugins, setBackendPlugins] = useState<BackendPluginRow[] | null>(null);
  const [refresh, setRefresh] = useState(0);
  const [pending, setPending] = useState<ReadonlySet<string>>(new Set());
  const [source, changeSource] = useState<PluginManagementSource>('all');
  const [query, setQuery] = useState('');
  const [group, setGroup] = useState('');
  const [state, setState] = useState('');
  const setSource = (next: PluginManagementSource) => {
    changeSource(next);
    if (!(state in managementStates(next))) setState('');
  };

  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    setBackendLoadError(null);
    setBackendPlugins(null);
    void (async () => {
      try {
        const [config, hostInfo] = await Promise.all([
          kernel.bridge.invoke(IPC_COMMANDS.HOST_READ_PLUGINS_CONFIG, undefined),
          kernel.bridge.invoke(IPC_COMMANDS.HOST_GET_INFO, undefined),
        ]);
        if (cancelled) return;
        const ids = new Set([
          ...Object.keys(config.backend), ...hostInfo.enabledBackendPlugins,
          ...(hostInfo.registeredBackendPlugins ?? []),
        ]);
        setBackendPlugins(Array.from(ids).sort().map((id) => ({
          id, enabled: config.backend[id]?.enabled ?? true,
          active: hostInfo.enabledBackendPlugins.includes(id),
          registered: hostInfo.registeredBackendPlugins?.includes(id), error: null,
        })));
      } catch (err) {
        if (!cancelled) {
          setBackendPlugins([]);
          setBackendLoadError(String(err));
        }
      }
    })();
    return () => { cancelled = true; };
  }, [kernel, open, refresh]);

  useEffect(() => {
    if (!open || embedded) return;
    const onKeyDown = (event: KeyboardEvent) => { if (event.key === 'Escape') onClose(); };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, onClose, embedded]);

  const frontRows = plugins.filter(plugin => matchesPlugin(frontendSearch(plugin),query,group,state));
  const backRows = (backendPlugins ?? []).filter(plugin => matchesPlugin(backendSearch(plugin),query,group,state));
  const frontendHost = plugins.find(plugin => plugin.manifest.id === 'feature-extension-host');
  const backendHost = backendPlugins?.find(plugin => plugin.id === 'extension_host');
  const showBuiltin = source === 'all' || source === 'builtin';
  const showPackage = source !== 'builtin';

  if (!open) return null;

  const begin = (key: string) => setPending(previous => new Set([...previous,key]));
  const end = (key: string) => setPending(previous => { const next = new Set(previous); next.delete(key); return next; });
  const toggleFrontend = async (id: string, nextEnabled: boolean) => {
    const key = 'frontend:' + id;
    if (pending.has(key)) return;
    begin(key);
    try { await (nextEnabled ? kernel.enablePlugin(id) : kernel.disablePlugin(id)); }
    finally { end(key); }
  };
  const toggleBackend = async (id: string, nextEnabled: boolean) => {
    const key = 'backend:' + id;
    if (pending.has(key)) return;
    begin(key);
    try {
      const result = await kernel.bridge.invoke(IPC_COMMANDS.HOST_SET_BACKEND_PLUGIN, { pluginId: id, enabled: nextEnabled });
      setBackendPlugins((prev) => (prev ?? []).map(row => row.id === id ?
        { ...row, enabled: result.enabled, active: result.active, error: null } : row));
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      setBackendPlugins((prev) => (prev ?? []).map(row => row.id === id ? { ...row, error: message } : row));
    } finally { end(key); }
  };

  const frontUnavailable = frontendHost && (!frontendHost.enabled || frontendHost.status === 'failed');
  const backUnavailable = backendHost && (!backendHost.enabled || !backendHost.active || backendHost.registered === false);
  const content = (
    <div className="fl-modal-body fl-plugin-manager">
      <div className="fl-plugin-toolbar">
      <div className="fl-plugin-navigation" role="group" aria-label="插件来源">
        {sources.map(([id,label,Icon]) => <button key={id} type="button" className="fl-setting-action"
          aria-pressed={source === id} onClick={() => setSource(id)}><Icon size={15} aria-hidden="true" /> {label}</button>)}
      </div>
      <PluginFilterControls query={query} group={group} state={state} setQuery={setQuery} setGroup={setGroup} setState={setState}
        groups={PLUGIN_FUNCTIONS} states={managementStates(source)} reset={() => {setQuery(''); setGroup(''); setState('');}} />
      </div>
      {showBuiltin && <>
        <section className="fl-plugin-source">
          <header className="fl-plugin-source-head">
            <h3 className="fl-section-heading">前端插件 ({plugins.length})</h3>
            <small>内置 · {plugins.filter(plugin => plugin.active).length} 已激活</small>
          </header>
          <div className="fl-plugin-list">
            {!frontRows.length && <p className="fl-plugin-desc">{plugins.length ? '无匹配的前端插件' : '当前宿主未注册前端插件。'}</p>}
            {frontRows.map(plugin => <div key={plugin.manifest.id} className="fl-plugin-row" data-plugin-key={'frontend:' + plugin.manifest.id}>
              <div className="fl-plugin-info">
                <div className="fl-plugin-name-row">
                  <span className="fl-plugin-name">{plugin.manifest.name}</span>
                  <FunctionBadges groups={frontendGroup(plugin)}/>
                  {plugin.active && <span className="fl-plugin-badge fl-plugin-badge-active">已激活</span>}
                  {plugin.status === 'waiting' && <span className="fl-plugin-badge">等待服务</span>}
                  {plugin.status === 'starting' && <span className="fl-plugin-badge">启动中</span>}
                  {!plugin.active && !['waiting','starting'].includes(plugin.status) && <span className="fl-plugin-badge">{plugin.enabled ? '未运行' : '已关闭'}</span>}
                </div>
                <div className="fl-plugin-desc" title={plugin.manifest.description}>
                  {plugin.manifest.id !== plugin.manifest.name && <code>{plugin.manifest.id}</code>} <small>v{plugin.manifest.version}</small>
                  {plugin.missing.length > 0 && <span>缺少 {plugin.missing.join('、')}</span>}
                </div>
                {plugin.error && <div className="fl-plugin-error" role="alert">{plugin.error}</div>}
              </div>
              <div className="fl-plugin-row-actions">
                {plugin.enabled && plugin.status === 'failed' && <button type="button" className="fl-setting-action"
                  disabled={pending.has('frontend:' + plugin.manifest.id)} onClick={() => void toggleFrontend(plugin.manifest.id,true)}><RotateCwIcon size={14} /> 重试</button>}
                <label className="fl-toggle-label"><input type="checkbox" checked={plugin.enabled}
                  aria-label={plugin.manifest.name + ' 启用偏好'} disabled={pending.has('frontend:' + plugin.manifest.id)}
                  onChange={event => void toggleFrontend(plugin.manifest.id,event.target.checked)} />
                  {plugin.enabled ? '开启' : '关闭'}</label>
              </div>
            </div>)}
          </div>
        </section>
        <section className="fl-plugin-source">
          <header className="fl-plugin-source-head">
            <h3 className="fl-section-heading">后端插件</h3>
            <small>内置原生 · {backendPlugins?.filter(plugin => plugin.active).length ?? 0} 已装载</small>
            <button type="button" className="fl-setting-action" disabled={backendPlugins === null || pending.size > 0}
              onClick={() => setRefresh(value => value + 1)}><RotateCwIcon size={14} /> 刷新状态</button>
          </header>
          {backendLoadError ? <div className="fl-plugin-error" role="alert">无法读取插件配置：{backendLoadError}。原文件未被覆盖。</div> :
            !backendPlugins ? <p className="fl-plugin-desc" role="status">正在加载后端插件状态…</p> :
            <div className="fl-plugin-list">
              {!backRows.length && <p className="fl-plugin-desc">{backendPlugins.length ? '无匹配的后端插件' : '宿主未报告后端插件。'}</p>}
              {backRows.map(plugin => <div key={plugin.id} className="fl-plugin-row" data-plugin-key={'backend:' + plugin.id}>
                <div className="fl-plugin-info">
                  <div className="fl-plugin-name-row">
                    <span className="fl-plugin-name">{backendName(plugin)}</span>
                    <FunctionBadges groups={backendGroup(plugin)}/>
                    {plugin.registered === false ? <span className="fl-plugin-badge">此版本未编入 · 保留偏好</span> :
                      <span className={plugin.active ? 'fl-plugin-badge fl-plugin-badge-active' : 'fl-plugin-badge'}>{plugin.active ? '已装载' : '未装载'}</span>}
                  </div>
                  {backendName(plugin) !== plugin.id && <code className="fl-plugin-desc">{plugin.id}</code>}
                  {plugin.error && <div className="fl-plugin-error" role="alert">{plugin.error}</div>}
                </div>
                <div className="fl-plugin-row-actions">
                  {plugin.enabled && !plugin.active && plugin.registered !== false && <button type="button" className="fl-setting-action"
                    disabled={pending.has('backend:' + plugin.id)} onClick={() => void toggleBackend(plugin.id,true)}><RotateCwIcon size={14}/> 重试</button>}
                  <label className="fl-toggle-label"><input type="checkbox" checked={plugin.enabled}
                    aria-label={plugin.id + ' 启用偏好'} disabled={plugin.registered === false || pending.has('backend:' + plugin.id)}
                    onChange={event => void toggleBackend(plugin.id,event.target.checked)} />
                    {plugin.enabled ? '开启' : '关闭'}</label>
                </div>
              </div>)}
            </div>}
        </section>
      </>}
      <section className="fl-plugin-source" hidden={!showPackage} aria-label="独立功能扩展">
        <header className="fl-plugin-source-head">
          <h3 className="fl-section-heading">{source === 'repository' ? '仓库中可用的扩展' : '独立功能扩展'}</h3>
        </header>
        {frontUnavailable && <div className="fl-plugin-recovery">
          <span>扩展界面未运行，已安装包与偏好仍保留。</span>
          <button type="button" className="fl-setting-action is-primary" disabled={pending.has('frontend:feature-extension-host')}
            onClick={() => void toggleFrontend('feature-extension-host',true)}><PlayIcon size={14} /> 启用扩展界面</button>
        </div>}
        {backUnavailable && <div className="fl-plugin-recovery">
          <span>{backendHost.registered === false ? '当前版本未编入原生扩展宿主。' : '原生扩展宿主未运行，安装与启停暂不可用。'}</span>
          {backendHost.registered !== false && <button type="button" className="fl-setting-action is-primary"
            disabled={pending.has('backend:extension_host')} onClick={() => void toggleBackend('extension_host',true)}><PlayIcon size={14} /> 启用原生扩展宿主</button>}
        </div>}
        {PackageManager ? <PluginManagementContext.Provider value={{source,query,group,state,setSource,canManagePackages:!backUnavailable && !backendLoadError}}>
          <PackageManager key={backendHost ? String(backendHost.active) : 'unknown'} ctx={kernel.ctx}/>
        </PluginManagementContext.Provider> : !frontUnavailable && <p className="fl-plugin-desc">功能扩展管理组件暂不可用。</p>}
      </section>
    </div>
  );

  if (embedded) return content;
  return <div className="fl-modal-backdrop" role="dialog" aria-modal="true" aria-label="插件管理"
      onClick={event => { if (event.target === event.currentTarget) onClose(); }}>
    <div className="fl-modal">
      <div className="fl-modal-header"><h2 className="fl-modal-title">插件管理</h2>
        <button type="button" className="fl-btn" onClick={onClose}><XIcon size={14} />关闭</button>
      </div>
      {content}
    </div>
  </div>;
}
