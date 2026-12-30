import { useMemo, useSyncExternalStore } from 'react';
import type { Context } from 'cordis';
import { FloatingPanel } from '@core/floating-panel';
import { LayoutGridIcon } from '@shared/icons';
import { createAppManagerClientService } from '../logic/service';
import { AppManagerPanel } from './AppManagerPanel';

export function AppLauncherButton({ ctx }: { ctx: Context }) {
  const service = useMemo(() => ctx.apps ?? createAppManagerClientService(ctx), [ctx]);
  const open = useSyncExternalStore(
    (listener) => service.subscribe(listener),
    () => service.isOpen(),
    () => false,
  );
  return (
    <>
      <button
        type="button"
        title="应用与工具管理"
        aria-label="应用与工具管理"
        aria-haspopup="dialog"
        aria-expanded={open}
        onClick={() => service.togglePanel()}
      >
        <LayoutGridIcon size={16} />
      </button>
      {open && (
        <FloatingPanel
          ctx={ctx}
          panelId="app-manager"
          mode="modeless"
          scope="window"
          collapsible
          ariaLabel="应用与工具管理"
          initialSize={{ width: 940, height: 680 }}
          minSize={{ width: 520, height: 420 }}
          onClose={() => service.closePanel()}
          closeAriaLabel="关闭应用与工具管理"
          header={<div className="fl-am-header"><LayoutGridIcon size={15} aria-hidden="true" /><strong>应用与工具管理</strong></div>}
        >
          <AppManagerPanel ctx={ctx} />
        </FloatingPanel>
      )}
    </>
  );
}
