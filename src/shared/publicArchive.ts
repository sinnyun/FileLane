import type {
  CanvasItem,
  PublicArchiveEntry,
  PublicArchiveKind,
  PublicArchiveStoreFile,
} from '@shared/domain';

import type { TemplateScanSelection } from '@shared/extensionHost';

export type PublicArchiveTab = PublicArchiveKind | 'all';

export interface PublicArchiveService {
  getStore(): PublicArchiveStoreFile;
  getLoadError(): string;
  selectDirectory(): Promise<boolean>;
  importFiles(paths: string[] | undefined, group: string, tags: string[]): Promise<number>;
  updateSelection(
    ids: string[],
    change:
      { group?: string; addTags?: string[]; removeTags?: string[]; collection?: string } | 'remove',
  ): Promise<void>;
  changeLabel(type: 'groups' | 'tags', previous: string, next: string): Promise<void>;
  getEntries(): PublicArchiveEntry[];
  getTemplates(): PublicArchiveEntry[];
  getAssets(): PublicArchiveEntry[];
  getPalettes(): PublicArchiveEntry[];
  subscribe(listener: () => void): () => void;
  reload(): Promise<PublicArchiveEntry[]>;
  upsertEntry(
    entry: Omit<PublicArchiveEntry, 'id' | 'createdAt' | 'updatedAt'> & { id?: string },
    editor?: { storageDir: string | null; original?: PublicArchiveEntry },
  ): Promise<PublicArchiveEntry>;
  removeEntry(id: string): Promise<void>;
  scanTemplateSlots(id: string, templateScanner?: TemplateScanSelection): Promise<PublicArchiveEntry | null>;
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
