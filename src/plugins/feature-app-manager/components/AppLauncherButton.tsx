import { useState } from 'react';
import type { Context } from 'cordis';
import { FloatingPanel } from '@core/floating-panel';
import { LayoutGridIcon } from '@shared/icons';
import { AppManagerPanel } from './AppManagerPanel';

export function AppLauncherButton({ ctx }: { ctx: Context }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button
        type="button"
        title="应用与工具管理"
        aria-label="应用与工具管理"
        aria-haspopup="dialog"
        onClick={() => setOpen(true)}
      >
        <LayoutGridIcon size={16} />
      </button>
      {open && (
        <FloatingPanel
          ctx={ctx}
          panelId="app-manager"
          mode="native-modal"
          scope="window"
          ariaLabel="应用与工具管理"
          initialSize={{ width: 940, height: 680 }}
          minSize={{ width: 520, height: 420 }}
          onClose={() => setOpen(false)}
          closeAriaLabel="关闭应用与工具管理"
          header={<span className="inline-flex items-center gap-2"><LayoutGridIcon size={14} aria-hidden="true" /> 应用与工具管理</span>}
        >
          <div style={{ padding: '12px 16px', overflow: 'auto', height: '100%' }}>
            <AppManagerPanel ctx={ctx} />
          </div>
        </FloatingPanel>
      )}
    </>
  );
}
