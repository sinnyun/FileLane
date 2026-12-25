import type { ComponentType, ReactNode } from 'react';
import { Service, type Context } from 'cordis';

export interface ToolbarActionSlot {
  id: string;
  label: string;
  order?: number;
  render: () => ReactNode;
}

export interface SidebarPanelSlot {
  id: string;
  title: string;
  order?: number;
  component: ComponentType<{ ctx: Context }>;
}

export interface ContextMenuItemSlot {
  id: string;
  label: string;
  order?: number;
  onSelect: (targetIds: string[]) => void;
}

export interface CanvasOverlaySlot {
  id: string;
  order?: number;
  component: ComponentType<{ ctx: Context }>;
}

export interface OmniModalSlot {
  id: string;
  order?: number;
  component: ComponentType<{ ctx: Context }>;
}

export interface UISnapshot {
  toolbarActions: ToolbarActionSlot[];
  sidebarPanels: SidebarPanelSlot[];
  contextMenuItems: ContextMenuItemSlot[];
  canvasOverlays: CanvasOverlaySlot[];
  omniModals: OmniModalSlot[];
}

export type UIChangeListener = () => void;

function sortByOrder<T extends { order?: number }>(items: Iterable<T>): T[] {
  return Array.from(items).sort((a, b) => (a.order ?? 100) - (b.order ?? 100));
}

export class UIService extends Service {
  private readonly toolbarActions: Map<string, ToolbarActionSlot> = new Map();
  private readonly sidebarPanels: Map<string, SidebarPanelSlot> = new Map();
  private readonly contextMenuItems: Map<string, ContextMenuItemSlot> = new Map();
  private readonly canvasOverlays: Map<string, CanvasOverlaySlot> = new Map();
  private readonly omniModals: Map<string, OmniModalSlot> = new Map();
  private readonly listeners: Set<UIChangeListener> = new Set();
  private cachedSnapshot: UISnapshot = {
    toolbarActions: [],
    sidebarPanels: [],
    contextMenuItems: [],
    canvasOverlays: [],
    omniModals: [],
  };

  constructor(ctx: Context) {
    super(ctx, 'ui', true);
  }

  registerToolbarAction(slot: ToolbarActionSlot): () => void {
    this.toolbarActions.set(slot.id, slot);
    this.invalidate();
    return () => {
      if (this.toolbarActions.get(slot.id) === slot) {
        this.toolbarActions.delete(slot.id);
        this.invalidate();
      }
    };
  }

  registerSidebarPanel(slot: SidebarPanelSlot): () => void {
    this.sidebarPanels.set(slot.id, slot);
    this.invalidate();
    return () => {
      if (this.sidebarPanels.get(slot.id) === slot) {
        this.sidebarPanels.delete(slot.id);
        this.invalidate();
      }
    };
  }

  registerContextMenuItem(slot: ContextMenuItemSlot): () => void {
    this.contextMenuItems.set(slot.id, slot);
    this.invalidate();
    return () => {
      if (this.contextMenuItems.get(slot.id) === slot) {
        this.contextMenuItems.delete(slot.id);
        this.invalidate();
      }
    };
  }

  registerCanvasOverlay(slot: CanvasOverlaySlot): () => void {
    this.canvasOverlays.set(slot.id, slot);
    this.invalidate();
    return () => {
      if (this.canvasOverlays.get(slot.id) === slot) {
        this.canvasOverlays.delete(slot.id);
        this.invalidate();
      }
    };
  }

  registerOmniModal(slot: OmniModalSlot): () => void {
    this.omniModals.set(slot.id, slot);
    this.invalidate();
    return () => {
      if (this.omniModals.get(slot.id) === slot) {
        this.omniModals.delete(slot.id);
        this.invalidate();
      }
    };
  }

  getSnapshot(): UISnapshot {
    return this.cachedSnapshot;
  }

  subscribe(listener: UIChangeListener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  private invalidate(): void {
    this.cachedSnapshot = {
      toolbarActions: sortByOrder(this.toolbarActions.values()),
      sidebarPanels: sortByOrder(this.sidebarPanels.values()),
      contextMenuItems: sortByOrder(this.contextMenuItems.values()),
      canvasOverlays: sortByOrder(this.canvasOverlays.values()),
      omniModals: sortByOrder(this.omniModals.values()),
    };
    for (const listener of this.listeners) {
      listener();
    }
  }
}
