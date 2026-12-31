import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import type { Context } from 'cordis';
import { InfoIcon, TriangleAlertIcon } from '@shared/icons';
import { IPC_COMMANDS } from '@shared/protocol';
import type { ExtensionInspectorGroup } from '@shared/extensionHost';
import { type FileInspectorContribution, fileExtensionOf } from '../services/assetMedia.service';
import { isLocalExtensionPath } from './fileExtensionActions';
import { useLiveThumbRevision } from '../file-browser/logic/liveThumbRevision';
import { ExtensionReportView } from './ExtensionReportView';

const noMediaSubscription = () => () => {};
const noMediaVersion = () => 0;

export function FileInspectorOutlet({ ctx, path, revision }: { ctx: Context; path: string | null; revision: string | number }) {
  const assetMedia = ctx.assetMedia;
  const liveRevision = useLiveThumbRevision(ctx, path || undefined);
  useSyncExternalStore(assetMedia?.subscribe ?? noMediaSubscription, assetMedia?.getInspectorVersion ?? noMediaVersion);
  if (!path || !isLocalExtensionPath(path) || !ctx.bridge.isTauri()) return null;
  const inspectors = assetMedia?.getFileInspectors(fileExtensionOf(path)) ?? [];
  if (!inspectors.length) return null;
  const key = JSON.stringify([path, revision, liveRevision, inspectors.map(provider => [provider.id, provider.version])]);
  return <InspectorRequest key={key} ctx={ctx} path={path} inspectors={inspectors} />;
}

function InspectorRequest({ ctx, path, inspectors }: { ctx: Context; path: string; inspectors: readonly FileInspectorContribution[] }) {
  const root = useRef<HTMLElement | null>(null);
  const settled = useRef(false);
  const [visible, setVisible] = useState(typeof IntersectionObserver === 'undefined');
  const [groups, setGroups] = useState<ExtensionInspectorGroup[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    if (!root.current || typeof IntersectionObserver === 'undefined') return;
    const observer = new IntersectionObserver(entries => setVisible(entries.some(entry => entry.isIntersecting)), { rootMargin: '80px' });
    observer.observe(root.current);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    if (!visible || settled.current) return;
    let live = true;
    const requestId = crypto.randomUUID();
    void ctx.bridge.invoke(IPC_COMMANDS.EXTENSION_HOST_INSPECT, { path, requestId })
      .then(result => {
        if (!live) return;
        settled.current = true;
        setGroups(result.groups);
      }).catch(err => {
        if (!live) return;
        settled.current = true;
        setError(String(err));
      });
    return () => {
      live = false;
      if (!settled.current) void ctx.bridge.invoke(IPC_COMMANDS.EXTENSION_HOST_CANCEL_TASK, { requestId }).catch(() => {});
    };
  }, [visible, path]);

  return (
    <section ref={root} className="fl-extension-inspector" aria-label="扩展检查器" data-extension-inspector={path} aria-busy={!groups && !error}>
      <strong><InfoIcon size={14} /> 扩展检查器</strong>
      {error ? <span role="alert" className="fl-extension-inspector-error"><TriangleAlertIcon size={14} /> {error}</span> :
       !groups ? <span role="status" className="fl-extension-report-muted">读取当前文件信息…</span> :
        inspectors.map(provider => {
          const group = groups.find(item => item.extensionId === provider.extensionId && item.capabilityId === provider.capabilityId);
          return <div key={provider.id} className="fl-extension-inspector-group" data-extension-inspector-provider={provider.id}>
            <strong>{provider.label}{group?.cached && <small className='fl-extension-report-muted'>· 缓存</small>}</strong>
            {group?.error ? <span role="alert" className="fl-extension-inspector-error"><TriangleAlertIcon size={14} /> {group.error}</span> :
              group?.report ? <ExtensionReportView report={group.report} /> :
              <span className="fl-extension-report-muted">暂无结果</span>}
          </div>;
        })}
    </section>
  );
}
