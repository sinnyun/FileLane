import { RotateCwIcon } from '@shared/icons';
import { useEffect, useState, useSyncExternalStore } from 'react';
import { getVersion } from '@tauri-apps/api/app';
import type { Context } from 'cordis';
import { listeners, state, runUpdate } from '../logic/update';
export function UpdatePanel({ ctx }: { ctx: Context }) {
  const [version, setVersion] = useState('');
  const { busy, message } = useSyncExternalStore(
    (notify) => {
      listeners.add(notify);
      return () => listeners.delete(notify);
    },
    () => state,
  );
  useEffect(() => {
    if (ctx.bridge.isTauri())
      void getVersion()
        .then(setVersion)
        .catch(() => setVersion('未知'));
  }, [ctx]);
  if (!ctx.bridge.isTauri()) return <p>请在 Windows 桌面客户端中检查更新。</p>;
  return (
    <>
      <p>当前版本 FileLane {version}</p>
      <p>从 GitHub 获取正式版。确认后将下载并验证安装包。</p>
      <button
        type="button"
        disabled={busy}
        onClick={runUpdate}
        style={{ display: 'inline-flex', alignItems: 'center', gap: 6, padding: '8px 14px', borderRadius: 7, background: 'var(--fl-surface-elevated)' }}
      >
        <RotateCwIcon size={14} aria-hidden="true" /> 检查更新
      </button>
      <p role="status">{message}</p>
    </>
  );
}
