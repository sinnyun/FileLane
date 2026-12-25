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
  danger?: boolean;
  hint?: string;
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

export interface OpenContextMenuState {
  x: number;
  y: number;
  targetIds: string[];
}

export type ToastKind = 'info' | 'success' | 'warning' | 'error';

export interface ToastItem {
  id: string;
  message: string;
  kind: ToastKind;
  durationMs: number;
}

export interface UISnapshot {
  toolbarActions: ToolbarActionSlot[];
  sidebarPanels: SidebarPanelSlot[];
  contextMenuItems: ContextMenuItemSlot[];
  contextMenu: OpenContextMenuState | null;
  canvasOverlays: CanvasOverlaySlot[];
  omniModals: OmniModalSlot[];
  toasts: ToastItem[];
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
  private contextMenu: OpenContextMenuState | null = null;
  private toasts: ToastItem[] = [];
  private toastSeq = 0;
  private cachedSnapshot: UISnapshot = {
    toolbarActions: [],
    sidebarPanels: [],
    contextMenuItems: [],
    contextMenu: null,
    canvasOverlays: [],
    omniModals: [],
    toasts: [],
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

  openContextMenu(state: OpenContextMenuState): void {
    this.contextMenu = {
      x: state.x,
      y: state.y,
      targetIds: [...state.targetIds],
    };
    this.invalidate();
  }

  closeContextMenu(): void {
    if (!this.contextMenu) {
      return;
    }
    this.contextMenu = null;
    this.invalidate();
  }

  pushToast(message: string, kind: ToastKind = 'info', durationMs = 2600): string {
    this.toastSeq += 1;
    const id = `toast-${this.toastSeq}`;
    const item: ToastItem = { id, message, kind, durationMs };
    this.toasts = [item, ...this.toasts].slice(0, 4);
    this.invalidate();
    if (durationMs > 0 && typeof window !== 'undefined') {
      window.setTimeout(() => {
        this.dismissToast(id);
      }, durationMs);
    }
    return id;
  }

  dismissToast(id: string): void {
    const next = this.toasts.filter((toast) => toast.id !== id);
    if (next.length === this.toasts.length) {
      return;
    }
    this.toasts = next;
    this.invalidate();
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
      contextMenu: this.contextMenu,
      canvasOverlays: sortByOrder(this.canvasOverlays.values()),
      omniModals: sortByOrder(this.omniModals.values()),
      toasts: this.toasts,
    };
    for (const listener of this.listeners) {
      listener();
    }
  }
}
