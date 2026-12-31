import { useEffect, useState, useSyncExternalStore } from 'react';
import type { Context } from 'cordis';
import {
  CheckIcon, DownloadIcon, EyeIcon, ImageIcon, InfoIcon, PauseIcon,
  PlayIcon, PuzzleIcon, RotateCwIcon, ShieldIcon, TrashIcon, TriangleAlertIcon, XIcon,
} from '@shared/icons';
import type { ExtensionCapabilityKind, ExtensionRecord } from '@shared/extensionHost';
import type { ExtensionHostService } from '../logic/service';
import { capabilityDescriptors } from '../logic/capabilities';
import { backgroundKey } from '../logic/backgroundJobs';
import { BackgroundSettings } from './BackgroundSettings';
import '../extensionSettings.css';

const CAPABILITIES = {
  thumbnail: { label: '缩略图', icon: ImageIcon, integrated: true },
  preview: { label: '文件预览', icon: EyeIcon, integrated: true },
  tool: { label: '文件工具', icon: PuzzleIcon, integrated: false },
  inspector: { label: '检查器', icon: InfoIcon, integrated: false },
  background: { label: '后台任务', icon: RotateCwIcon, integrated: false },
} satisfies Record<ExtensionCapabilityKind, { label: string; icon: typeof PuzzleIcon; integrated: boolean }>;

type Confirmation =
  | { kind: 'install'; path: string }
  | { kind: 'enable' | 'uninstall'; record: ExtensionRecord };

function Status({ record }: { record: ExtensionRecord }) {
  return record.error ? (
    <span className="fl-extension-status is-error"><TriangleAlertIcon size={14} /> 启动或加载失败</span>
  ) : record.enabled && record.active ? (
    <span className="fl-extension-status is-active"><CheckIcon size={14} /> 已启用</span>
  ) : record.enabled ? (
    <span className="fl-extension-status"><InfoIcon size={14} /> 已开启，未运行</span>
  ) : (
    <span className="fl-extension-status"><PauseIcon size={14} /> 已禁用</span>
  );
}

export function ExtensionSettings({ ctx }: { ctx: Context }) {
  const host = ctx.extensionHost;
  return host ? <ExtensionSettingsBody host={host} native={ctx.bridge.isTauri()} /> : (
    <p className="fl-settings-note">功能扩展宿主尚未启动。</p>
  );
}

function ExtensionSettingsBody({ host, native }: { host: ExtensionHostService; native: boolean }) {
  const state = useSyncExternalStore(host.subscribe, host.getSnapshot);
  useEffect(() => { void host.refresh(); }, []);
  const background = useSyncExternalStore(host.background.subscribe, host.background.getSnapshot);
  const hasBackground = state.records.some(record => capabilityDescriptors(record, 'background').length > 0);
  useEffect(() => {
    if (!native || !hasBackground) return;
    const refresh = () => { void host.background.refresh(); };
    refresh();
    const timer = window.setInterval(refresh, 1500);
    return () => window.clearInterval(timer);
  }, [native, hasBackground]);
  const [confirm, setConfirm] = useState<Confirmation | null>(null);
  const [picking, setPicking] = useState(false);
  const [pickError, setPickError] = useState<string | null>(null);
  const busy = Boolean(state.pending || picking);
  const ready = native && state.loaded && !busy;
  const locked = !ready || Boolean(confirm);

  const pick = async () => {
    if (locked) return;
    setPicking(true);
    setPickError(null);
    try {
      const path = await host.selectPackage();
      if (path) setConfirm({ kind: 'install', path });
    } catch (error) { setPickError(String(error)); }
    finally { setPicking(false); }
  };
  const execute = async () => {
    if (!confirm || !ready) return;
    let success: boolean;
    if (confirm.kind === 'install') success = await host.install(confirm.path);
    else if (confirm.kind === 'enable') success = await host.setEnabled(confirm.record.manifest.id, true);
    else success = await host.uninstall(confirm.record.manifest.id);
    if (success) setConfirm(null);
  };

  return (
    <div className="fl-extension-settings" aria-busy={busy} onKeyDown={event => {
      if (event.key === 'Escape' && confirm && !busy) {
        event.stopPropagation();
        setConfirm(null);
      }
    }}>
      <div className="fl-extension-actions">
        <strong>已安装 {state.records.length} 个 · 已启用 {state.records.filter(record => record.active && record.enabled && !record.error).length} 个</strong>
        <div>
          <button type="button" className="fl-setting-action" disabled={locked} onClick={() => void host.refresh()}>
            <RotateCwIcon size={14} /> 刷新列表
          </button>
          <button type="button" className="fl-setting-action is-primary" disabled={locked} onClick={() => void pick()}>
            <DownloadIcon size={14} /> 安装 / 更新 ZIP
          </button>
        </div>
      </div>
      <p className="fl-extension-note"><ShieldIcon size={16} /> 独立扩展仓库发布 ZIP 包，先下载再安装；仅启用你信任的扩展。新安装和更新后的包默认关闭，启用后扩展在宿主外运行，但不是系统权限沙箱。</p>
      {!native && <p className="fl-settings-note">当前为网页模式，请在桌面端安装和管理扩展。</p>}
      {hasBackground && background.error && <div role="alert" className="fl-extension-error"><TriangleAlertIcon size={15} /> 后台任务状态：{background.error}</div>}
      {(state.error || pickError) && <div role="alert" className="fl-extension-error">
        <TriangleAlertIcon size={15} /> {state.error || pickError}
      </div>}
      {confirm && (
        <div className="fl-settings-confirm fl-extension-confirm" role="group" aria-label="确认扩展操作">
          <div>
            <strong>{confirm.kind === 'install' ? '安装或更新扩展' :
              confirm.kind === 'enable' ? '启用 ' + confirm.record.manifest.name : '卸载 ' + confirm.record.manifest.name}</strong>
            {confirm.kind === 'install' ? (
              <><p title={confirm.path}>{confirm.path}</p><p>同 ID 的更高版本将替换旧版本，功能需要重新启用。</p></>
            ) : confirm.kind === 'enable' ? (
              <p>扩展的程序会获得当前用户权限。仅对可信来源启用。</p>
            ) : (
              <p>将移除扩展和对应功能贡献，不删除你的源文件或资产记录。</p>
            )}
          </div>
          <button type="button" className="fl-setting-action" disabled={busy} onClick={() => setConfirm(null)}>
            <XIcon size={14} /> 取消
          </button>
          <button type="button" className="fl-setting-action is-primary" disabled={!ready} onClick={() => void execute()}>
            <CheckIcon size={14} /> 确认{confirm.kind === 'install' ? '安装' : confirm.kind === 'enable' ? '启用' : '卸载'}
          </button>
        </div>
      )}
      {busy && <p role="status" className="fl-settings-note">正在处理…</p>}
      {!state.records.length && state.loaded && !state.error && <div className="fl-extension-empty">
        <PuzzleIcon size={28} />
        <strong>还没有安装功能扩展</strong>
        <span>选择扩展 ZIP 开始安装；常规文件浏览仍可正常使用。</span>
      </div>}
      <ul className="fl-extension-list">
        {state.records.map(record => {
          const manifest = record.manifest;
          return (
            <li key={manifest.id} data-extension-id={manifest.id} className="fl-extension-card">
              <div className="fl-extension-main">
                <span className="fl-extension-mark"><PuzzleIcon size={22} /></span>
                <div className="fl-extension-info">
                  <div className="fl-extension-name"><strong>{manifest.name}</strong> <small>v{manifest.version}</small></div>
                  <code>{manifest.id}</code>
                  {manifest.description && <p>{manifest.description}</p>}
                </div>
                <Status record={record} />
              </div>
              <div className="fl-extension-capabilities" aria-label="声明的扩展能力">
                {manifest.capabilities.map((capability, index) => {
                  const def = CAPABILITIES[capability.kind];
                  if (!def) return null;
                  const Icon = def.icon;
                  const integrated = def.integrated || manifest.worker.protocolVersion === 2;
                  return <span key={capability.id || capability.kind + index}
                    title={integrated ? '已接入宿主' : '旧版协议仅声明；升级到 V2 后启用此能力'}>
                    <Icon size={14} /> {capability.label || def.label}{capability.extensions?.length ? ' · ' + capability.extensions.join(', ') : ''}
                    {!integrated && <small>仅声明</small>}
                  </span>;
                })}
              </div>
              {capabilityDescriptors(record, 'background').map(capability => {
                const job = background.jobs.find(value => value.extensionId === manifest.id && value.capabilityId === capability.capabilityId);
                return job ? <BackgroundSettings key={backgroundKey(job) + JSON.stringify([job.paths, job.trigger, job.intervalSeconds])}
                  store={host.background} job={job} state={background} active={record.active && record.enabled && !record.error}
                  locked={locked} extensions={capability.extensions} /> :
                  <p className="fl-settings-note" key={capability.capabilityId}>等待后台任务配置：{capability.label}</p>;
              })}
              {record.error && <div className="fl-extension-error"><TriangleAlertIcon size={14} /> {record.error}</div>}
              <div className="fl-extension-card-actions">
                {record.enabled ? (
                  <button type="button" className="fl-setting-action" disabled={locked}
                    aria-label={'禁用 ' + manifest.name} onClick={() => void host.setEnabled(manifest.id, false)}>
                    <PauseIcon size={14} /> 禁用
                  </button>
                ) : (
                  <button type="button" className="fl-setting-action is-primary" disabled={locked}
                    aria-label={'启用 ' + manifest.name} onClick={() => setConfirm({ kind: 'enable', record })}>
                    <PlayIcon size={14} /> 启用
                  </button>
                )}
                <button type="button" className="fl-setting-action" disabled={locked}
                  aria-label={'卸载 ' + manifest.name} onClick={() => setConfirm({ kind: 'uninstall', record })}>
                  <TrashIcon size={14} /> 卸载
                </button>
              </div>
            </li>
          );
        })}
      </ul>
    </div>
  );
}
