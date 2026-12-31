import type { ReactNode } from 'react';
import type { PublicArchiveEntry } from '@shared/domain';
import type { AssetLayoutItem } from '@shared/protocol';

export type AssetViewerSlot = 'inspector' | 'lightbox';

export interface AssetViewerProps {
  entry: PublicArchiveEntry;
  vaultId: string | null;
  slot: AssetViewerSlot;
  onClose?: () => void;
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

/**
 * Frontend Cordis service for pluggable asset viewers, card overlays, and
 * inspector property sections. Plugins register in `apply(ctx)` via `ctx.effect(...)`.
 *
 * Hard constraint: card overlays ONLY receive window layout summary fields
 * (`AssetLayoutItem`) and MUST NOT initiate per-card IPC calls on mount.
 */
export class AssetMediaService {
  private readonly viewers = new Map<string, AssetViewerContribution>();
  private readonly overlays = new Map<string, AssetCardOverlayContribution>();
  private readonly sections = new Map<string, AssetInspectorSectionContribution>();
  private readonly listeners = new Set<() => void>();
  private version = 0;

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  getVersion = (): number => this.version;

  private notify(): void {
    this.version += 1;
    for (const listener of this.listeners) {
      listener();
    }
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
