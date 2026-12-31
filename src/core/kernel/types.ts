import type { Context, Inject } from 'cordis';
import type { CanvasItem } from '@shared/domain';
import type { FrontendEventMap, IpcEventMap } from '@shared/protocol';
import type { AssistService } from '../services/assist.service';
import type { BridgeService } from '../services/bridge.service';
import type { StateService } from '../services/state.service';
import type { TaskService } from '../services/task.service';
import type { UIService } from '../services/ui.service';
import type { FloatingPanelService } from '../floating-panel/service';
import type { FolderPlacementService } from '../services/folderPlacement.service';
import type { WorkspaceService } from '../services/workspace.service';
import type { AssetMediaService } from '../services/assetMedia.service';

export type PluginCategory = 'workspace' | 'feature' | 'ui';

export interface PluginManifest {
  id: string;
  name: string;
  version: string;
  category: PluginCategory;
  description: string;
  defaultEnabled?: boolean;
}

type PluginSettings = Omit<import('../services/ui.service').SettingsSection, 'id'>;
export interface FrontendPluginDefinition {
  manifest: PluginManifest;
  inject?: Inject;
  settings?: PluginSettings | ((ctx: Context) => PluginSettings);
  apply: (ctx: Context) => void | Promise<void> | (() => void);
}

export interface PluginRuntimeInfo {
  manifest: PluginManifest;
  enabled: boolean;
  active: boolean;
  status: 'idle' | 'disabled' | 'waiting' | 'starting' | 'active' | 'failed';
  missing: string[];
  error: string | null;
}

export interface KernelBootOptions {
  loadConfig?: boolean;
}

declare module 'cordis' {
  interface Context {
    bridge: BridgeService;
    assist: AssistService;
    canvasState: StateService;
    folderPlacement: FolderPlacementService;
    tasks: TaskService;
    workspace: WorkspaceService;
    ui: UIService;
    floatingPanels: FloatingPanelService;
    assetMedia: AssetMediaService;
    inspectorFields: { register: UIService['registerInspectorField'] };
  }

  interface Events {
    'fs:chunk-ready': (payload: IpcEventMap['fs:chunk-ready']) => void;
    'fs:scan-complete': (payload: IpcEventMap['fs:scan-complete']) => void;
    'fs:items-changed': (payload: IpcEventMap['fs:items-changed']) => void;
    'thumb:batch-ready': (payload: IpcEventMap['thumb:batch-ready']) => void;
    'quicklook:target-changed': (payload: IpcEventMap['quicklook:target-changed']) => void;
    'intel:snapshot-ready': (payload: IpcEventMap['intel:snapshot-ready']) => void;
    'library:progress': (payload: IpcEventMap['library:progress']) => void;
    'tracedraw:progress': (payload: IpcEventMap['tracedraw:progress']) => void;
    'review:progress': (payload: IpcEventMap['review:progress']) => void;
    'order:progress': (payload: IpcEventMap['order:progress']) => void;
    'apps:progress': (payload: IpcEventMap['apps:progress']) => void;
    'asset-vault:scan-progress': (payload: IpcEventMap['asset-vault:scan-progress']) => void;
    'asset-vault:entries-changed': (payload: IpcEventMap['asset-vault:entries-changed']) => void;
    'asset-vault:vault-switched': (payload: IpcEventMap['asset-vault:vault-switched']) => void;
    'asset-vault:ai-progress': (payload: IpcEventMap['asset-vault:ai-progress']) => void;
    'canvas:items-added': (payload: FrontendEventMap['canvas:items-added']) => void;
    'canvas:items-updated': (payload: FrontendEventMap['canvas:items-updated']) => void;
    'canvas:items-removed': (payload: FrontendEventMap['canvas:items-removed']) => void;
    'canvas:relations-changed': (payload: FrontendEventMap['canvas:relations-changed']) => void;
    'canvas:selection-changed': (payload: FrontendEventMap['canvas:selection-changed']) => void;
    'canvas:drag-positions': (payload: FrontendEventMap['canvas:drag-positions']) => void;
    'viewport:changed': (payload: FrontendEventMap['viewport:changed']) => void;
    'workspace:switched': (payload: FrontendEventMap['workspace:switched']) => void;
    'nav:open-browse': (payload: FrontendEventMap['nav:open-browse']) => void;
    'archive:collect': (payload: FrontendEventMap['archive:collect']) => void;
    'nav:open-project': (payload: FrontendEventMap['nav:open-project']) => void;
    'intent:move-items': (payload: FrontendEventMap['intent:move-items']) => void;
    'intent:resize-items': (payload: FrontendEventMap['intent:resize-items']) => void;
    'intent:connect-items': (payload: FrontendEventMap['intent:connect-items']) => void;
    'intent:select-items': (payload: FrontendEventMap['intent:select-items']) => void;
    'intent:remove-items': (payload: FrontendEventMap['intent:remove-items']) => void;
    'intent:expand-archive': (payload: FrontendEventMap['intent:expand-archive']) => void;
    'intent:add-items': (payload: FrontendEventMap['intent:add-items']) => void;
    'intent:update-items': (payload: FrontendEventMap['intent:update-items']) => void;
    'intent:set-relations': (payload: FrontendEventMap['intent:set-relations']) => void;
    'intent:remove-relations': (payload: FrontendEventMap['intent:remove-relations']) => void;
    'intent:reparent-items': (payload: FrontendEventMap['intent:reparent-items']) => void;
    'intent:insert-on-relation': (payload: FrontendEventMap['intent:insert-on-relation']) => void;
    'intent:duplicate-items': (payload: FrontendEventMap['intent:duplicate-items']) => void;
    'intent:fit-view': (payload: FrontendEventMap['intent:fit-view']) => void;
    'intent:open-subfolder': (payload: FrontendEventMap['intent:open-subfolder']) => void;
    'intent:collapse-subfolder': (payload: FrontendEventMap['intent:collapse-subfolder']) => void;
    'intent:toggle-folder-collapse': (
      payload: FrontendEventMap['intent:toggle-folder-collapse'],
    ) => void;
    'intent:set-folder-collapse': (payload: FrontendEventMap['intent:set-folder-collapse']) => void;
    'lineage:changed': (payload: FrontendEventMap['lineage:changed']) => void;
    'folder-container:changed': (payload: FrontendEventMap['folder-container:changed']) => void;
    'canvas:history-changed': (payload: FrontendEventMap['canvas:history-changed']) => void;
    'canvas:connection-rejected': (payload: FrontendEventMap['canvas:connection-rejected']) => void;
    'ui:open-rename-dialog': (payload: { itemId: string }) => void;
    'ui:close-rename-dialog': () => void;
    'ui:open-edge-label-dialog': (payload: { relationId: string }) => void;
    'ui:close-edge-label-dialog': () => void;
    'ui:open-lightbox': (payload: { itemId: string; item?: CanvasItem }) => void;
    'ui:close-lightbox': () => void;
  }
}
