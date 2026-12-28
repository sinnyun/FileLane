import RBush from 'rbush';
import type { InternalNode } from '@xyflow/react';
import type { CanvasFlowNode } from '../types';
import { plainOverviewNote } from './noteOverviewStore';
import { isVersionStackItem, isAudioItem, isColorSwatchItem } from './nodes/helpers';

export type HybridEntry = {
  id: string;
  z: number;
  order: number;
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
  node: InternalNode<CanvasFlowNode>;
};
export type HybridRun = {
  key: string;
  order: number;
  z: number;
  entries: HybridEntry[];
  overlap: boolean;
};
const compare = (a: HybridEntry, b: HybridEntry) => a.z - b.z || a.order - b.order;
const renderBox = (e: HybridEntry) => ({
  ...e,
  minX: e.minX - 2,
  minY: e.minY - 20,
  maxX: e.maxX + 2,
  maxY: e.maxY + 2,
});
export function canStaticHybrid(n: InternalNode<CanvasFlowNode>): boolean {
  return (
    n.type === 'canvasItem' &&
    !n.hidden &&
    !n.parentId &&
    n.internals.z >= 0 &&
    !!n.data?.item &&
    !isVersionStackItem(n.data.item) &&
    !isAudioItem(n.data.item) &&
    !isColorSwatchItem(n.data.item) &&
    !n.data.item.sourcePath &&
    !n.data.item.archiveSource &&
    !n.data.schema &&
    !n.data.collapsed &&
    plainOverviewNote(n.data.item, 0.16) &&
    (n.measured?.width ?? n.width ?? 0) >= 64 &&
    (n.measured?.height ?? n.height ?? 0) >= 80
  );
}
/** XYFlow's native Fit ignores unmeasured nodes, and its renderer forces
 * initial native mount while handleBounds is absent. Never remove that shell
 * until the engine's real ResizeObserver geometry registration completed. */
export function verifiedNativeGeometry(n: InternalNode<CanvasFlowNode>): boolean {
  return (
    !!n.internals.handleBounds &&
    Number.isFinite(n.measured?.width) &&
    Number.isFinite(n.measured?.height) &&
    (n.measured?.width ?? 0) > 0 &&
    (n.measured?.height ?? 0) > 0
  );
}
export function eligibleHybrid(
  nodes: ReadonlyMap<string, InternalNode<CanvasFlowNode>>,
  zoom: number,
  edgeCount: number,
  mixed = false,
) {
  if (nodes.size < 900 || zoom <= 0 || zoom > 0.12 || edgeCount) return false;
  if (!mixed) return Array.from(nodes.values()).every(canStaticHybrid);
  let eligible = 0;
  for (const n of nodes.values()) {
    if (canStaticHybrid(n)) {
      eligible++;
      continue;
    }
    const item = n.data?.item;
    // Full-native fallback for unbounded hit geometry. Real simple file,
    // image, empty-folder and locked cards may coexist; unknown transformed
    // containers/expanded nested content cannot be safely approximated.
    if (
      n.type !== 'canvasItem' ||
      !item ||
      isVersionStackItem(item) ||
      isAudioItem(item) ||
      isColorSwatchItem(item) ||
      item.metadata.folderCapsule === true ||
      n.hidden ||
      n.parentId ||
      item.parentGroupId ||
      item.rotation !== 0 ||
      n.data.schema ||
      n.data.collapsed ||
      item.kind === 'group' ||
      item.kind === 'archive' ||
      (item.kind === 'folder' &&
        ((n.data.childCount ?? 0) > 0 || (n.data.childPreviews?.length ?? 0) > 0))
    )
      return false;
  }
  return eligible >= 500;
}
/** Lookup stays in the engine. Only a derived presentation index persists. */
export class HybridGeometry {
  private byId = new Map<string, HybridEntry>();
  private tree = new RBush<HybridEntry>();
  private entries: HybridEntry[] = [];
  private previousRuns = new Map<string, HybridRun>();
  update(nodes: ReadonlyMap<string, InternalNode<CanvasFlowNode>>, visibleIds: readonly string[]) {
    const seen = new Set<string>();
    const bulk = this.byId.size === 0;
    const next: HybridEntry[] = visibleIds.flatMap((id, order) => {
      const node = nodes.get(id);
      if (!node) return [];
      seen.add(id);
      const p = node.internals.positionAbsolute,
        w = node.measured?.width ?? node.width ?? 0,
        h = node.measured?.height ?? node.height ?? 0;
      const old = this.byId.get(id);
      if (
        old &&
        old.minX === p.x &&
        old.minY === p.y &&
        old.maxX === p.x + w &&
        old.maxY === p.y + h &&
        old.order === order &&
        old.z === node.internals.z &&
        old.node === node
      )
        return [old];
      const entry = {
        id,
        order,
        z: node.internals.z,
        minX: p.x,
        minY: p.y,
        maxX: p.x + w,
        maxY: p.y + h,
        node,
      };
      if (old) this.tree.remove(old);
      if (!bulk) this.tree.insert(entry);
      this.byId.set(id, entry);
      return [entry];
    });
    for (const [id, e] of this.byId)
      if (!seen.has(id)) {
        this.tree.remove(e);
        this.byId.delete(id);
      }
    if (bulk) this.tree.load(next);
    this.entries = next;
  }
  hit = (x: number, y: number) =>
    this.tree.search({ minX: x, minY: y, maxX: x, maxY: y }).sort(compare).at(-1)?.id ?? null;
  plan(active: ReadonlySet<string>, mixed = false) {
    if (mixed) return this.mixedPlan(active);
    const nativeIds: string[] = [],
      nativePositions: number[] = [],
      runs: HybridRun[] = [];
    let pending: HybridRun | undefined;
    const flush = () => {
      if (!pending) return;
      const old = this.previousRuns.get(pending.key);
      if (
        old &&
        old.entries.length === pending.entries.length &&
        old.entries.every((e, i) => e === pending!.entries[i])
      ) {
        pending.overlap = old.overlap;
      } else {
        const runTree = new RBush<HybridEntry>();
        for (const e of pending.entries) {
          const bounds = renderBox(e);
          if (runTree.collides(bounds)) {
            pending.overlap = true;
            break;
          }
          runTree.insert(bounds);
        }
      }
      runs.push(pending);
      pending = undefined;
    };
    // Exact original DOM order; at equal z the later sibling is on top.
    // Distinct native and static z may interleave without any overlap promotion.
    for (const e of this.entries) {
      if (
        !verifiedNativeGeometry(e.node) ||
        active.has(e.id) ||
        e.node.selected ||
        e.node.dragging
      ) {
        flush();
        nativeIds.push(e.id);
        nativePositions.push(e.order);
        continue;
      }
      if (!pending || pending.z !== e.z) {
        flush();
        pending = { key: 'run-' + e.id, z: e.z, order: e.order, entries: [], overlap: false };
      }
      pending.entries.push(e);
    }
    flush();
    this.previousRuns = new Map(runs.map((r) => [r.key, r]));
    return {
      nativeIds,
      nativePositions,
      runs,
      staticEntries: runs.flatMap((r) => r.entries),
      hit: this.hit,
    };
  }
  /** Mixed path: permanent native widgets keep their actual DOM/interaction.
   * Any static body that could visually cover an earlier native hit target is
   * promoted as well. Disjoint same-z static runs can then safely share a plane. */
  private mixedPlan(active: ReadonlySet<string>) {
    const native = new Set<string>();
    const bodyTree = new RBush<HybridEntry>();
    const earlierVisualByZ = new Map<number, RBush<HybridEntry>>();
    // A static body can never be allowed to take a hit through an underlying
    // real card. Also promote higher same-z statics whose visual envelope
    // intersects an earlier native: remaining static entries of one z can
    // safely share their earliest DOM position.
    for (const e of [...this.entries].sort(compare)) {
      const structural = !canStaticHybrid(e.node);
      const earlier = earlierVisualByZ.get(e.z);
      if (
        structural ||
        !verifiedNativeGeometry(e.node) ||
        active.has(e.id) ||
        e.node.selected ||
        e.node.dragging ||
        bodyTree.collides(e) ||
        earlier?.collides(renderBox(e))
      ) {
        native.add(e.id);
        const visual = structural
          ? { ...e, minX: e.minX - 64, minY: e.minY - 64, maxX: e.maxX + 64, maxY: e.maxY + 64 }
          : renderBox(e);
        bodyTree.insert(structural ? visual : e);
        let tree = earlier;
        if (!tree) {
          tree = new RBush();
          earlierVisualByZ.set(e.z, tree);
        }
        tree.insert(visual);
      }
    }
    const crossing = new Map<number, number>();
    const byZ = new Map<string, HybridRun>(),
      nativeIds: string[] = [],
      nativePositions: number[] = [];
    for (const e of this.entries) {
      if (native.has(e.id)) {
        nativeIds.push(e.id);
        nativePositions.push(e.order);
        const item = e.node.data?.item;
        // Active native previews can move without updating nodeLookup. Never
        // cross their original DOM position. Unknown nesting/rotation is
        // likewise never merged across.
        if (
          active.has(e.id) ||
          e.node.selected ||
          e.node.dragging ||
          e.node.parentId ||
          item?.parentGroupId ||
          item?.rotation ||
          e.node.data?.schema
        ) {
          crossing.set(e.z, (crossing.get(e.z) ?? 0) + 1);
        }
        continue;
      }
      const key = e.z + '-' + (crossing.get(e.z) ?? 0);
      let run = byZ.get(key);
      if (!run) {
        run = { key: 'mixed-z' + key, order: e.order, z: e.z, entries: [], overlap: false };
        byZ.set(key, run);
      }
      run.entries.push(e);
    }
    const runs = [...byZ.values()];
    for (const run of runs) {
      const old = this.previousRuns.get(run.key);
      if (
        old &&
        old.entries.length === run.entries.length &&
        old.entries.every((e, i) => e === run.entries[i])
      ) {
        run.overlap = old.overlap;
        continue;
      }
      const tree = new RBush<HybridEntry>();
      for (const e of run.entries) {
        const box = renderBox(e);
        if (tree.collides(box)) {
          run.overlap = true;
          break;
        }
        tree.insert(box);
      }
    }
    this.previousRuns = new Map(runs.map((r) => [r.key, r]));
    return {
      nativeIds,
      nativePositions,
      runs,
      staticEntries: runs.flatMap((r) => r.entries),
      hit: this.hit,
    };
  }
}
export function buildHybridPlan(
  nodes: ReadonlyMap<string, InternalNode<CanvasFlowNode>>,
  visibleIds: readonly string[],
  active: ReadonlySet<string>,
  mixed = false,
) {
  const geometry = new HybridGeometry();
  geometry.update(nodes, visibleIds);
  return geometry.plan(active, mixed);
}
