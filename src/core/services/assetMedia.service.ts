import type { ReactNode } from 'react';
import type { PublicArchiveEntry } from '@shared/domain';
import type { AssetLayoutItem } from '@shared/protocol';

export type AssetViewerSlot = 'inspector' | 'lightbox';

export interface AssetViewerProps {
  entry: PublicArchiveEntry;
  vaultId: string | null;
  slot: AssetViewerSlot;
  onClose?: () => void;
  fallback?: ReactNode;
}

export interface AssetViewerContribution {
  id: string;
  priority: number;
  slots: readonly AssetViewerSlot[];
  match: (entry: PublicArchiveEntry) => boolean;
  component: (props: AssetViewerProps) => ReactNode;
}

export interface AssetCardOverlayContribution {
  id: string;
  priority: number;
  match: (summary: AssetLayoutItem) => boolean;
  render: (summary: AssetLayoutItem) => ReactNode;
}

export interface AssetInspectorSectionProps {
  entry: PublicArchiveEntry;
  vaultId: string | null;
}

export interface AssetInspectorSectionContribution {
  id: string;
  order: number;
  match: (entry: PublicArchiveEntry) => boolean;
  component: (props: AssetInspectorSectionProps) => ReactNode;
}

export interface InteractiveFileTarget { path:string; title:string; revision:string|number }

export interface FileMediaPreviewProps {
  path: string;
  title: string;
  revision: string | number;
  maxSize: number;
  className?: string;
  /** Hosted modal; a provider must not create an additional floating shell. */
  presentation?: 'dialog';
  fallback: ReactNode;
}

/** Common browser and vault capabilities. Thumbnail bytes still come from the existing
 * native batch worker / thumb protocol; registration only determines eligibility and
 * the revision boundary. Preview renders use host-created UI, never extension JS. */
export interface FileInspectorContribution {
  id: string;
  extensionId: string;
  capabilityId: string;
  version: string;
  label: string;
  extensions: readonly string[];
}

export interface FileMediaContribution {
  id: string;
  version: string;
  thumbnailExtensions: readonly string[];
  previewExtensions: readonly string[];
  /** Host-owned interactive presentation types for explicit preview surfaces. */
  interactivePreviewExtensions?: readonly string[];
  openInteractivePreview?: (target:InteractiveFileTarget)=>void;
  /** An explicit hosted preview of a static file, independent from QuickLook. */
  openFilePreview?: (target:InteractiveFileTarget)=>void;
  preview: (props: FileMediaPreviewProps) => ReactNode;
}

export function normalizedFileExtension(ext: string): string {
  return ext.trim().replace(/^\./, '').toLowerCase();
}

export function fileExtensionOf(path: string): string {
  const name = path.split(/[\\/]/).pop() ?? '';
  const dot = name.lastIndexOf('.');
  return dot > 0 ? normalizedFileExtension(name.slice(dot + 1)) : '';
}

/**
 * Frontend Cordis service for pluggable asset viewers, card overlays, and
 * inspector property sections. Plugins register in `apply(ctx)` via `ctx.effect(...)`.
 *
 * Hard constraint: card overlays ONLY receive window layout summary fields
 * (`AssetLayoutItem`) and MUST NOT initiate per-card IPC calls on mount.
 */
export class AssetMediaService {
  private readonly fileInspectors = new Map<string, FileInspectorContribution>();
  private readonly fileMedia = new Map<string, FileMediaContribution>();
  private readonly viewers = new Map<string, AssetViewerContribution>();
  private readonly overlays = new Map<string, AssetCardOverlayContribution>();
  private readonly sections = new Map<string, AssetInspectorSectionContribution>();
  private readonly listeners = new Set<() => void>();
  private version = 0;
  private fileMediaVersion = 0;
  private inspectorVersion = 0;

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  getVersion = (): number => this.version;
  getFileMediaVersion = (): number => this.fileMediaVersion;
  getInspectorVersion = (): number => this.inspectorVersion;

  private notify(): void {
    this.version += 1;
    for (const listener of this.listeners) {
      listener();
    }
  }

  registerFileInspector(contribution: FileInspectorContribution): () => void {
    this.fileInspectors.set(contribution.id, contribution);
    this.inspectorVersion += 1;
    this.notify();
    return () => {
      if (this.fileInspectors.get(contribution.id) !== contribution) return;
      this.fileInspectors.delete(contribution.id);
      this.inspectorVersion += 1;
      this.notify();
    };
  }

  getFileInspectors(ext: string): FileInspectorContribution[] {
    const normalized = normalizedFileExtension(ext);
    return [...this.fileInspectors.values()]
      .filter(item => !item.extensions.length || item.extensions.includes(normalized))
      .sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
  }

  registerFileMedia(contribution: FileMediaContribution): () => void {
    this.fileMedia.set(contribution.id, contribution);
    this.fileMediaVersion += 1;
    this.notify();
    return () => {
      if (this.fileMedia.get(contribution.id) !== contribution) return;
      this.fileMedia.delete(contribution.id);
      this.fileMediaVersion += 1;
      this.notify();
    };
  }

  thumbnailProviderKey(ext: string): string {
    const normalized = normalizedFileExtension(ext);
    if (!normalized) return '';
    return [...this.fileMedia.values()]
      .filter(provider => provider.thumbnailExtensions.includes(normalized))
      .map(provider => provider.id + '@' + provider.version)
      .sort()
      .join('|');
  }

  resolveFilePreview(ext: string): FileMediaContribution | null {
    const normalized = normalizedFileExtension(ext);
    if (!normalized) return null;
    return [...this.fileMedia.values()]
      .filter(provider => provider.previewExtensions.includes(normalized))
      .sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0)[0] ?? null;
  }

  resolveInteractiveFilePreview(ext:string):FileMediaContribution|null {
    const normalized=normalizedFileExtension(ext);
    const provider=this.resolveFilePreview(normalized);
    return provider?.openInteractivePreview && provider.interactivePreviewExtensions?.includes(normalized)?provider:null;
  }

  registerAssetViewer(contribution: AssetViewerContribution): () => void {
    this.viewers.set(contribution.id, contribution);
    this.notify();
    return () => {
      if (this.viewers.get(contribution.id) === contribution) {
        this.viewers.delete(contribution.id);
        this.notify();
      }
    };
  }

  registerCardOverlay(contribution: AssetCardOverlayContribution): () => void {
    this.overlays.set(contribution.id, contribution);
    this.notify();
    return () => {
      if (this.overlays.get(contribution.id) === contribution) {
        this.overlays.delete(contribution.id);
        this.notify();
      }
    };
  }

  registerInspectorSection(contribution: AssetInspectorSectionContribution): () => void {
    this.sections.set(contribution.id, contribution);
    this.notify();
    return () => {
      if (this.sections.get(contribution.id) === contribution) {
        this.sections.delete(contribution.id);
        this.notify();
      }
    };
  }

  resolveViewer(slot: AssetViewerSlot, entry: PublicArchiveEntry): AssetViewerContribution | null {
    let best: AssetViewerContribution | null = null;
    for (const viewer of this.viewers.values()) {
      if (!viewer.slots.includes(slot)) continue;
      if (!viewer.match(entry)) continue;
      if (!best || viewer.priority > best.priority) {
        best = viewer;
      }
    }
    return best;
  }

  getCardOverlays(summary: AssetLayoutItem): AssetCardOverlayContribution[] {
    const matched: AssetCardOverlayContribution[] = [];
    for (const overlay of this.overlays.values()) {
      if (overlay.match(summary)) {
        matched.push(overlay);
      }
    }
    matched.sort((a, b) => b.priority - a.priority);
    return matched;
  }

  getInspectorSections(entry: PublicArchiveEntry): AssetInspectorSectionContribution[] {
    const matched: AssetInspectorSectionContribution[] = [];
    for (const section of this.sections.values()) {
      if (section.match(entry)) {
        matched.push(section);
      }
    }
    matched.sort((a, b) => a.order - b.order);
    return matched;
  }
}
