import { useCallback, useSyncExternalStore } from 'react';
import type { Context } from 'cordis';
import type { FolderPaneExtension } from '@shared/folderPane';

/** Optional scoped Cordis service. Reading at drop time also rejects a disposed provider. */
export function getFolderPane(ctx: Context): FolderPaneExtension | undefined {
  return ctx.get('folderPane') as FolderPaneExtension | undefined;
}

/** Notify existing node renderers without replacing the workspace or mutating its graph. */
export function useFolderPane(ctx: Context) {
  const subscribe = useCallback((notify: () => void) =>
    ctx.on('internal/service', (name: string) => { if (name === 'folderPane') notify(); }), [ctx]);
  const read = useCallback(() => getFolderPane(ctx), [ctx]);
  return useSyncExternalStore(subscribe, read, read);
}
