import type { CanvasItem, PublicArchiveEntry, PublicArchiveKind } from '@shared/domain';

export type PublicArchiveTab = PublicArchiveKind | 'all';

export interface PublicArchiveService {
  getEntries(): PublicArchiveEntry[];
  getTemplates(): PublicArchiveEntry[];
  getAssets(): PublicArchiveEntry[];
  getPalettes(): PublicArchiveEntry[];
  subscribe(listener: () => void): () => void;
  reload(): Promise<PublicArchiveEntry[]>;
  upsertEntry(
    entry: Omit<PublicArchiveEntry, 'id' | 'createdAt' | 'updatedAt'> & { id?: string },
  ): Promise<PublicArchiveEntry>;
  removeEntry(id: string): Promise<void>;
  scanTemplateSlots(id: string): Promise<PublicArchiveEntry | null>;
  addFromCanvasItem(item: CanvasItem, kind?: PublicArchiveKind): Promise<PublicArchiveEntry>;
  addToCurrentProject(
    entry: PublicArchiveEntry,
    mode: 'reference' | 'copy',
  ): Promise<{ ok: boolean; message: string; itemId?: string }>;
  isOpen(): boolean;
  openPanel(tab?: PublicArchiveTab): void;
  closePanel(): void;
  togglePanel(): void;
  getActiveTab(): PublicArchiveTab;
  setActiveTab(tab: PublicArchiveTab): void;
}
