import type { DiskChange } from '@shared/protocol';

export type DiskUndoEntry =
  | { kind: 'rename'; label: string; from: string; to: string }
  | { kind: 'move'; label: string; changes: DiskChange[] }
  | { kind: 'createDir'; label: string; path: string };

export const MAX_DISK_UNDO_ENTRIES = 30;

export class DiskUndoStack {
  private readonly entries: DiskUndoEntry[] = [];
  private readonly limit: number;

  constructor(limit = MAX_DISK_UNDO_ENTRIES) {
    this.limit = limit;
  }

  push(entry: DiskUndoEntry): void {
    this.entries.push(entry);
    if (this.entries.length > this.limit) {
      this.entries.splice(0, this.entries.length - this.limit);
    }
  }

  pop(): DiskUndoEntry | undefined {
    return this.entries.pop();
  }

  peek(): DiskUndoEntry | undefined {
    return this.entries[this.entries.length - 1];
  }

  /** Keep an in-flight undo by identity, even if a new operation was pushed. */
  replace(entry: DiskUndoEntry, remaining?: DiskUndoEntry): void {
    const index = this.entries.indexOf(entry);
    if (index < 0) {
      if (remaining) this.push(remaining);
      return;
    }
    if (remaining) this.entries[index] = remaining;
    else this.entries.splice(index, 1);
  }

  get size(): number {
    return this.entries.length;
  }

  clear(): void {
    this.entries.length = 0;
  }
}
