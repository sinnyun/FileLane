import { useEffect, useState, useSyncExternalStore } from 'react';
import { getVersion } from '@tauri-apps/api/app';
import type { Context } from 'cordis';
import { listeners, state, runUpdate } from '../logic/update';
export function UpdatePanel({ ctx }: { ctx: Context }) {
  const [token, setToken] = useState('');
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
      <label>
        GitHub 只读令牌（仅本次使用）
        <input
          type="password"
          autoComplete="off"
          value={token}
          onChange={(e) => setToken(e.target.value)}
          placeholder="FileLane · Contents: Read"
        />
      </label>
      <button
        type="button"
        disabled={busy || !token.trim()}
        onClick={() => {
          void runUpdate(token);
          setToken('');
        }}
        style={{ padding: '8px 14px', borderRadius: 7, background: 'var(--fl-surface-elevated)' }}
      >
        检查更新
      </button>
      <p role="status">{message}</p>
    </>
  );
}
