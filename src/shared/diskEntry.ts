import type { CanvasItem } from './domain';

/** A real filesystem target, excluding virtual nodes and entries inside archives. */
export function isDiskEntry(item: CanvasItem): item is CanvasItem & { sourcePath: string } {
  return Boolean(
    item.sourcePath &&
    /^(?:[a-z]:[\\/]|\\\\|\/)/i.test(item.sourcePath) &&
    !item.archiveSource &&
    !item.metadata.diskMissing &&
    item.kind !== 'note' &&
    item.kind !== 'group',
  );
}
