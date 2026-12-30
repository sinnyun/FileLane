import { useCallback, useEffect, useMemo, useRef } from 'react';
import type { Context } from 'cordis';
import type { CanvasItem, Viewport } from '@shared/domain';
import { acquireDirectoryWatch, watchPathKey } from '@core/services/directoryWatch';
import { readFolderGroupBy } from '../logic/folderOrganization';

type Workbench = {
  getPane(id: string): { path: string; pathStatus?: unknown } | undefined;
  hiddenIds(): ReadonlySet<string>;
};
type Spec = { path: string; recursive: boolean; item: CanvasItem };

export function canvasFolderWatchSpecs(items: ReadonlyMap<string, CanvasItem>, hidden: ReadonlySet<string>, workbench?: Workbench): Spec[] {
  const result: Spec[] = [];
  const workbenchHidden = workbench?.hiddenIds();
  for (const item of items.values()) {
    if (item.kind !== 'folder' || !item.sourcePath || item.archiveSource || item.metadata.lazyDirectory !== true ||
      item.metadata.diskMissing === true || item.metadata.swimlane === true || workbenchHidden?.has(item.id)) continue;
    const pane = workbench?.getPane(item.id);
    if (pane?.pathStatus || (!pane && (hidden.has(item.id) || item.metadata.folderCapsule === true))) continue;
    result.push({ path: pane?.path ?? item.sourcePath, recursive: readFolderGroupBy(item.metadata) === 'folder', item });
  }
  return result;
}

/** Keep subscriptions independent of React Flow's virtual-node mount/unmount cycles.
 * Compute folder candidates from topology; normal pan/zoom iterates only those
 * candidates and reconciles paths without rerendering the canvas or rereading files.
 */
export function useCanvasFolderWatches(ctx: Context, items: ReadonlyMap<string, CanvasItem>,
  hidden: ReadonlySet<string>, workbench?: Workbench, extensionRevision?: unknown): void {
  const specs = useMemo(() => canvasFolderWatchSpecs(items, hidden, workbench), [items, hidden, workbench, extensionRevision]);
  const liveSpecs = useRef(specs);
  const leases = useRef(new Map<string, () => void>());
  const reconcile = useCallback((viewport: Viewport) => {
    const wanted = new Map<string, Spec>();
    const { minX, minY, maxX, maxY } = viewport.bounds;
    // A small screen-space lead keeps a folder watched while it enters/leaves
    // React Flow's viewport during a pan. Do not watch unrelated off-screen items.
    const pad = 80 / Math.max(.01, viewport.zoom);
    for (const spec of liveSpecs.current) {
      const { position, size } = spec.item;
      if (position.x > maxX + pad || position.y > maxY + pad ||
          position.x + size.width < minX - pad || position.y + size.height < minY - pad) continue;
      const key = (spec.recursive ? 'tree:' : 'dir:') + watchPathKey(spec.path);
      wanted.set(key, spec);
    }
    for (const [key, spec] of wanted) {
      if (!leases.current.has(key)) leases.current.set(key, acquireDirectoryWatch(ctx.bridge, spec.path, spec.recursive));
    }
    for (const [key, release] of leases.current) if (!wanted.has(key)) { release(); leases.current.delete(key); }
  }, [ctx]);
  useEffect(() => {
    liveSpecs.current = specs;
    reconcile(ctx.canvasState.getState().viewport);
  }, [ctx, specs, reconcile]);
  useEffect(() => {
    // Existing 120ms viewport notifications already coalesce pan/zoom.
    const dispose = ctx.canvasState.subscribeViewport(reconcile);
    reconcile(ctx.canvasState.getState().viewport);
    return () => {
      dispose();
      for (const release of leases.current.values()) release();
      leases.current.clear();
    };
  }, [ctx, reconcile]);
}
