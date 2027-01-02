import type { WorkspaceId } from './workspaceIds';
import type { ComponentType, ReactNode } from 'react';
import { Service, type Context } from 'cordis';
import type { CanvasItem, CanvasRelation, Point2D, Size2D } from '@shared/domain';
import type { RouteCanvasEdge } from '@shared/edgeAppearance';
import type { ExtensionFileTarget } from '@shared/extensionHost';
import type { FileBrowserItem } from '../file-browser/types';

/** Shared icon component for registered UI actions; names remain text for accessibility. */
export type UiIcon = ComponentType<{ size?: number }>;

export interface SettingsSection {
  icon?: UiIcon;
  id: string;
  title: string;
  order?: number;
  description?: string;
  keywords?: readonly string[];
  backup?: { read: () => unknown; prepare: (value: unknown) => () => void };
  reset?: () => void;
  fields?: readonly SettingField[];
  component?: ComponentType<{ ctx: Context }>;
}
export type SettingField = { label: string; subscribe?: (cb: () => void) => () => void } & (
  | { type: 'toggle'; value: boolean; change: (value: boolean) => void }
  | {
      type: 'select';
      value: string;
      options: readonly { id: string; label: string }[];
      change: (value: string) => void;
    }
  | { type: 'range'; value: number; min: number; max: number; change: (value: number) => void }
);

export interface WorkspaceContribution {
  icon?: UiIcon;
  groupIcon?: UiIcon;
  id: string;
  region: 'toolbar' | 'left' | 'right' | 'status' | 'dialog' | 'studio-tab' | 'task-panel';
  /** Display name for a studio tab. */
  label?: string;
  workspaces?: readonly WorkspaceId[];
  /** Toolbar contributions sharing a group collapse into one CommandMenu when >= 2 are active. */
  group?: string;
  order?: number;
  component: ComponentType<{ ctx: Context; workspace: WorkspaceId; getSelectedPaths?: () => string[]; getSelectedItems?: () => readonly FileBrowserItem[] | null }>;
}

export interface ToolbarActionSlot {
  icon?: UiIcon;
  groupIcon?: UiIcon;
  placement?: 'popover';
  /** Actions sharing a group appear in one menu at the first action's position. */
  group?: string;
  id: string;
  label: string;
  order?: number;
  render: () => ReactNode;
}

export interface SidebarPanelSlot {
  icon?: UiIcon;
  id: string;
  title: string;
  order?: number;
  component: ComponentType<{ ctx: Context }>;
}

export interface LeftTreeTabSlot {
  icon?: UiIcon;
  id: string;
  label: string;
  order?: number;
  component: ComponentType<{ ctx: Context }>;
}

/** Which right-click target kind a menu belongs to. */
export type ContextMenuScope = 'canvas' | 'node' | 'edge';

/** Resolved snapshot passed to context menu predicates and label resolvers. */
export interface ContextMenuContext {
  /** Whether the menu was opened on the blank canvas, node(s), or an edge. */
  targetKind: ContextMenuScope;
  /** Target node IDs (empty array when right-clicking the blank canvas pane or an edge). */
  targetIds: string[];
  /** Resolved domain items corresponding to `targetIds`, preserving order. */
  items: CanvasItem[];
  /** Target edge/relation ID when `targetKind === 'edge'`. */
  edgeId: string | null;
  /** Resolved domain relation when `targetKind === 'edge'`. */
  relation: CanvasRelation | null;
  /** Core already supplies disk operations for the complete selection. */
  hasFileMenu?: boolean;
  /** Total number of items currently on the canvas. */
  allItemCount: number;
}

/** Shared read-only file action, available from the native-file menu in each workspace. */
export interface FileToolSlot {
  id: string;
  label: string;
  extensionName: string;
  extensions: readonly string[];
  /** The host-owned native file tool can operate on its real paths without
   * imposing the independent worker's copy limits. Package contributions
   * never supply this policy and keep the bounded read-only-copy default. */
  selectionPolicy?: 'native-local-files';
  icon?: UiIcon;
  run: (targets: readonly ExtensionFileTarget[], items?: readonly FileBrowserItem[]) => void;
}

export interface ContextMenuItemSlot {
  icon?: UiIcon;
  id: string;
  label: string;
  order?: number;
  danger?: boolean;
  hint?: string;
  /** Target scope(s) where this item applies; defaults to `['canvas', 'node']`. */
  scope?: ContextMenuScope | readonly ContextMenuScope[];
  /** Logical section key; separators render automatically between distinct groups. */
  group?: string;
  /** Visibility predicate evaluated against the current right-click target. */
  when?: (menuCtx: ContextMenuContext) => boolean;
  /** Optional dynamic label resolver (falls back to `label`). */
  resolveLabel?: (menuCtx: ContextMenuContext) => string;
  /** Optional dynamic hint resolver (falls back to `hint`). */
  resolveHint?: (menuCtx: ContextMenuContext) => string | undefined;
  /** Optional predicate to disable an item without hiding it. */
  isDisabled?: (menuCtx: ContextMenuContext) => boolean;
  /** Optional toggle state indicator (renders a leading checkmark when true). */
  isChecked?: (menuCtx: ContextMenuContext) => boolean;
  onSelect: (targetIds: string[], menuCtx?: ContextMenuContext) => void;
}

export interface CanvasCoordinates {
  bounds(): DOMRect | null;
  toWorld(point: Point2D): Point2D;
  /** Optional native geometry for feature overlays; does not create a relation. */
  routeEdge?: RouteCanvasEdge;
  /** A temporary fit can return a disposer that restores the previous viewport. */
  fitRegion?(region: Point2D & Size2D): void | (() => void);
}

export interface CanvasOverlaySlot {
  id: string;
  order?: number;
  /** World overlays pan and zoom with the workspace. Other overlays stay in the shell. */
  space?: 'world' | 'screen';
  component: ComponentType<{ ctx: Context; canvas?: CanvasCoordinates }>;
}

export interface OmniModalSlot {
  id: string;
  order?: number;
  component: ComponentType<{ ctx: Context }>;
}

export interface OpenContextMenuState {
  screenX?: number;
  screenY?: number;
  shiftKey?: boolean;
  /** Folder tiles are ephemeral and must never resolve to the parent node. */
  folderTarget?: {
    ownerId: string;
    items: readonly CanvasItem[];
    path: string;
    epoch: number;
    actions?: readonly ContextMenuItemSlot[];
  };
  x: number;
  y: number;
  targetIds: string[];
  targetKind?: ContextMenuScope;
  edgeId?: string | null;
}

export type ToastKind = 'info' | 'success' | 'warning' | 'error';

export interface ToastItem {
  id: string;
  message: string;
  kind: ToastKind;
  durationMs: number;
}

export interface CanvasViewSlot {
  id: string;
  label: string;
  order?: number;
  component: ComponentType<{ ctx: Context }>;
  showOverlays?: boolean;
}

export interface InspectorFieldSlot {
  id: string;
  order?: number;
  component: ComponentType<{
    ctx: Context;
    item: CanvasItem;
    commit: (key: string, value: string) => void;
  }>;
}

export interface CommandSlot {
  id: string;
  label: string;
  matches?: (event: KeyboardEvent) => boolean;
  execute: () => void;
}

export interface UISnapshot {
  canvasViews: CanvasViewSlot[];
  activeCanvasView: CanvasViewSlot | null;
  inspectorFields: InspectorFieldSlot[];
  commands: CommandSlot[];
  workspaceContributions: WorkspaceContribution[];
  toolbarActions: ToolbarActionSlot[];
  titleActions: ToolbarActionSlot[];
  settings: SettingsSection[];
  sidebarPanels: SidebarPanelSlot[];
  leftTreeTabs: LeftTreeTabSlot[];
  contextMenuItems: ContextMenuItemSlot[];
  fileTools: FileToolSlot[];
  contextMenu: OpenContextMenuState | null;
  canvasOverlays: CanvasOverlaySlot[];
  omniModals: OmniModalSlot[];
  toasts: ToastItem[];
}

export type UIChangeListener = () => void;

function sortByOrder<T extends { order?: number }>(items: Iterable<T>): T[] {
  return Array.from(items).sort((a, b) => (a.order ?? 100) - (b.order ?? 100));
}

export interface CanvasFileDrag {
  item: CanvasItem;
  sourceId?: string;
  onPlaced?: () => void;
}

type FileDragHandler = (event: React.PointerEvent<HTMLElement>, drag: CanvasFileDrag) => void;

export class UIService extends Service {
  private fileDragHandler?: FileDragHandler;

  registerCanvasFileDrag(handler: FileDragHandler) {
    this.fileDragHandler = handler;
    return () => {
      if (this.fileDragHandler === handler) this.fileDragHandler = undefined;
    };
  }

  startCanvasFileDrag(event: React.PointerEvent<HTMLElement>, drag: CanvasFileDrag) {
    if (!this.fileDragHandler) return false;
    this.fileDragHandler(event, drag);
    return true;
  }

  private readonly workspaceContributions: Map<string, WorkspaceContribution> = new Map();
  private readonly toolbarActions: Map<string, ToolbarActionSlot> = new Map();
  private readonly titleActions: Map<string, ToolbarActionSlot> = new Map();
  private readonly settings: Map<string, SettingsSection> = new Map();
  private readonly sidebarPanels: Map<string, SidebarPanelSlot> = new Map();
  private readonly leftTreeTabs: Map<string, LeftTreeTabSlot> = new Map();
  private readonly contextMenuItems: Map<string, ContextMenuItemSlot> = new Map();
  private readonly fileTools = new Map<string, FileToolSlot>();
  private readonly canvasOverlays: Map<string, CanvasOverlaySlot> = new Map();
  private readonly omniModals: Map<string, OmniModalSlot> = new Map();
  private readonly listeners: Set<UIChangeListener> = new Set();
  private contextMenu: OpenContextMenuState | null = null;
  private toasts: ToastItem[] = [];
  private toastSeq = 0;
  private readonly canvasViews = new Map<string, CanvasViewSlot>();
  private readonly inspectorFields = new Map<string, InspectorFieldSlot>();
  private readonly commands = new Map<string, CommandSlot>();
  private activeViewId = '';
  private cachedSnapshot: UISnapshot = {
    canvasViews: [],
    activeCanvasView: null,
    inspectorFields: [],
    commands: [],
    workspaceContributions: [],
    toolbarActions: [],
    titleActions: [],
    settings: [],
    sidebarPanels: [],
    leftTreeTabs: [],
    contextMenuItems: [],
    fileTools: [],
    contextMenu: null,
    canvasOverlays: [],
    omniModals: [],
    toasts: [],
  };

  constructor(ctx: Context) {
    super(ctx, 'ui', true);
    // Capture a stable listener outside Cordis' per-plugin service proxies.
    ctx.on('ready', () => {
      if (typeof window === 'undefined') return;
      const listener = this.handleCommand;
      ctx.effect(() => {
        window.addEventListener('keydown', listener);
        return () => window.removeEventListener('keydown', listener);
      });
    });
  }

  private contribute<T extends { id: string }>(
    entries: Map<string, T>,
    slot: T,
    onRemove?: () => void,
  ) {
    if (!slot.id || entries.has(slot.id))
      throw new Error('Invalid or duplicate extension ID: ' + slot.id);
    entries.set(slot.id, slot);
    this.invalidate();
    return () => {
      if (entries.get(slot.id) !== slot) return;
      entries.delete(slot.id);
      onRemove?.();
      this.invalidate();
    };
  }

  registerCanvasView(slot: CanvasViewSlot) {
    return this.contribute(this.canvasViews, slot, () => {
      if (this.activeViewId === slot.id) this.activeViewId = '';
    });
  }

  selectCanvasView(id: string) {
    if (id && !this.canvasViews.has(id)) return false;
    this.activeViewId = id;
    this.invalidate();
    return true;
  }

  registerInspectorField(slot: InspectorFieldSlot) {
    return this.contribute(this.inspectorFields, slot);
  }

  private readonly handleCommand = (event: KeyboardEvent) => {
    if (event.defaultPrevented || event.isComposing) return;
    for (const command of this.commands.values()) {
      if (!command.matches?.(event)) continue;
      event.preventDefault();
      command.execute();
      return;
    }
  };

  registerCommand(slot: CommandSlot) {
    return this.contribute(this.commands, slot);
  }

  executeCommand(id: string) {
    const command = this.commands.get(id);
    if (!command) return false;
    command.execute();
    return true;
  }

  registerSettings(slot: SettingsSection): () => void {
    this.settings.set(slot.id, slot);
    this.invalidate();
    return () => {
      if (this.settings.get(slot.id) === slot) {
        this.settings.delete(slot.id);
        this.invalidate();
      }
    };
  }

  registerTitleAction(slot: ToolbarActionSlot): () => void {
    this.titleActions.set(slot.id, slot);
    this.invalidate();
    return () => {
      if (this.titleActions.get(slot.id) === slot) {
        this.titleActions.delete(slot.id);
        this.invalidate();
      }
    };
  }

  registerWorkspaceContribution(slot: WorkspaceContribution): () => void {
    this.workspaceContributions.set(slot.id, slot);
    this.invalidate();
    return () => {
      if (this.workspaceContributions.get(slot.id) === slot) {
        this.workspaceContributions.delete(slot.id);
        this.invalidate();
      }
    };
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

  registerLeftTreeTab(slot: LeftTreeTabSlot): () => void {
    this.leftTreeTabs.set(slot.id, slot);
    this.invalidate();
    return () => {
      if (this.leftTreeTabs.get(slot.id) === slot) {
        this.leftTreeTabs.delete(slot.id);
        this.invalidate();
      }
    };
  }

  registerFileTool(slot: FileToolSlot): () => void {
    this.fileTools.set(slot.id, slot);
    this.invalidate();
    return () => {
      if (this.fileTools.get(slot.id) !== slot) return;
      this.fileTools.delete(slot.id);
      this.invalidate();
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
    const inferredKind: ContextMenuScope =
      state.targetKind ?? (state.edgeId ? 'edge' : state.targetIds.length > 0 ? 'node' : 'canvas');
    this.contextMenu = {
      ...state,
      targetIds: [...state.targetIds],
      targetKind: inferredKind,
      edgeId: state.edgeId ?? null,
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

  openRenameDialog(itemId: string): void {
    this.ctx.emit('ui:open-rename-dialog', { itemId });
  }

  closeRenameDialog(): void {
    this.ctx.emit('ui:close-rename-dialog');
  }

  openEdgeLabelDialog(relationId: string): void {
    this.ctx.emit('ui:open-edge-label-dialog', { relationId });
  }

  closeEdgeLabelDialog(): void {
    this.ctx.emit('ui:close-edge-label-dialog');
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
      canvasViews: sortByOrder(this.canvasViews.values()),
      activeCanvasView: this.canvasViews.get(this.activeViewId) ?? null,
      inspectorFields: sortByOrder(this.inspectorFields.values()),
      commands: Array.from(this.commands.values()),
      workspaceContributions: sortByOrder(this.workspaceContributions.values()),
      toolbarActions: sortByOrder(this.toolbarActions.values()),
      titleActions: sortByOrder(this.titleActions.values()),
      settings: sortByOrder(this.settings.values()),
      sidebarPanels: sortByOrder(this.sidebarPanels.values()),
      leftTreeTabs: sortByOrder(this.leftTreeTabs.values()),
      contextMenuItems: sortByOrder(this.contextMenuItems.values()),
      fileTools: [...this.fileTools.values()].sort((a, b) => a.id.localeCompare(b.id)),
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
