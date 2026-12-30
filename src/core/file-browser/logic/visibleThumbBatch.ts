import type { Context } from 'cordis';
import type { ThumbTaskDescriptor, ThumbReadyItem } from '@shared/domain';
import { IPC_COMMANDS } from '@shared/protocol';
import type { BridgeService } from '../../services/bridge.service';

type Ready = (item: ThumbReadyItem) => void;
type Job = { key: string; task: ThumbTaskDescriptor; callbacks: Set<Ready> };
type Batch = { jobs: Map<string, Job>; ids: Map<string, Job>; pending: Set<Job>; scheduled: boolean; stop: () => void };
const batches = new WeakMap<Context, Batch>();
const MAX_REQUEST = 128;

function remove(batch: Batch, job: Job) {
  if (batch.jobs.get(job.key) === job) batch.jobs.delete(job.key);
  batch.ids.delete(job.task.id);
  batch.pending.delete(job);
  job.callbacks.clear();
  if (!batch.jobs.size) batch.stop();
}

/** A viewport of cards shares its native request, result subscription and O(1) result lookup.
 * The key includes the watch revision: a late result can never satisfy a replacement card. */
export function requestVisibleThumb(ctx: Context, bridge: BridgeService, key: string,
  sourcePath: string, mtimeMs: number, callback: Ready): () => void {
  let found = batches.get(ctx);
  if (!found) {
    const group: Batch = { jobs: new Map(), ids: new Map(), pending: new Set(), scheduled: false, stop: () => {} };
    const dispose = ctx.on('thumb:batch-ready', ({ items }) => {
      for (const item of items) {
        if (item.lodLevel !== 'lod1') continue;
        const job = group.ids.get(item.id);
        if (!job) continue;
        const callbacks = [...job.callbacks];
        remove(group, job);
        for (const ready of callbacks) ready(item);
      }
    });
    group.stop = () => {
      if (batches.get(ctx) !== group) return;
      batches.delete(ctx);
      dispose();
    };
    batches.set(ctx, found = group);
  }
  const batch = found;
  let job = batch.jobs.get(key);
  if (!job) {
    const task: ThumbTaskDescriptor = { id: 'fb-' + crypto.randomUUID(), sourcePath, archiveSource: null, mtimeMs, targetLod: 'lod1' };
    job = { key, task, callbacks: new Set() };
    batch.jobs.set(key, job);
    batch.ids.set(task.id, job);
    batch.pending.add(job);
  }
  const registered = job;
  registered.callbacks.add(callback);
  if (!batch.scheduled && batch.pending.size) {
    batch.scheduled = true;
    queueMicrotask(() => {
      batch.scheduled = false;
      const pending = [...batch.pending]; batch.pending.clear();
      for (let i = 0; i < pending.length; i += MAX_REQUEST) {
        const chunk = pending.slice(i, i + MAX_REQUEST);
        void bridge.invoke(IPC_COMMANDS.THUMB_REQUEST_BATCH, { items: chunk.map(j => j.task) })
          .catch(() => { for (const j of chunk) remove(batch, j); });
      }
    });
  }
  return () => {
    registered.callbacks.delete(callback);
    if (!registered.callbacks.size) remove(batch, registered);
  };
}

// One IO delivery for all cards in a viewport, including overscan. Separate IO
// callbacks can get separate microtask checkpoints and accidentally produce one IPC per card.
const observers = new WeakMap<Document, { callbacks: Map<Element, () => void>; observer: IntersectionObserver }>();
export function observeVisibleThumb(node: Element, load: () => void): () => void {
  if (typeof IntersectionObserver === 'undefined') { load(); return () => {}; }
  const doc = node.ownerDocument;
  let current = observers.get(doc);
  if (!current) {
    const callbacks = new Map<Element, () => void>();
    const observer = new IntersectionObserver(entries => {
      for (const entry of entries) {
        if (!entry.isIntersecting) continue;
        const fn = callbacks.get(entry.target);
        if (!fn) continue;
        observer.unobserve(entry.target);
        callbacks.delete(entry.target);
        fn();
      }
    }, { rootMargin: '200px' });
    observers.set(doc, current = { callbacks, observer });
  }
  const slot = current;
  slot.callbacks.set(node, load); slot.observer.observe(node);
  return () => {
    if (slot.callbacks.delete(node)) slot.observer.unobserve(node);
    if (!slot.callbacks.size && observers.get(doc) === slot) {
      slot.observer.disconnect(); observers.delete(doc);
    }
  };
}
