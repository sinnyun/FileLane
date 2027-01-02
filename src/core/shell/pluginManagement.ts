import type { PluginRuntimeInfo } from '../kernel/types';
import { PLUGIN_FUNCTIONS, PLUGIN_STATES, type PluginManagementSource, type SearchItem } from '@shared/PluginFilters';

export interface BackendPluginRow {
  id: string;
  enabled: boolean;
  active: boolean;
  registered: boolean | undefined;
  error: string | null;
}

// Display-only grouping of built-in implementation IDs, never a merge rule or
// access policy. Unlisted plugin IDs remain independent and searchable.
const frontendGroups: Record<string, string[]> = {
  'feature-app-manager': ['system'], 'feature-auto-layout': ['canvas'],
  'feature-branch': ['canvas','tool'], 'feature-canvas-profile': ['canvas'],
  'feature-extension-host': ['system'], 'feature-file-relation-card': ['canvas'],
  'feature-flow-assist': ['canvas'], 'feature-folder-container': ['canvas','files'],
  'feature-folder-focus': ['canvas','files'], 'feature-folder-workbench': ['canvas','files'],
  'feature-layer-gizmo': ['canvas'], 'feature-lineage-tracker': ['canvas'],
  'feature-lod-scheduler': ['canvas','background'], 'feature-order-pack': ['studio'],
  'feature-photowall': ['files','thumbnail'], 'feature-project-intelligence': ['canvas','library'],
  'feature-project-scaffold': ['studio'], 'feature-public-archive': ['workspace','library'],
  'feature-review-deck': ['studio'], 'feature-tracedraw': ['studio'],
  'feature-web-host-bridge': ['system'], 'ui-dialogs': ['canvas','system'],
  'ui-inspector': ['inspector'], 'ui-quicklook': ['preview'], 'ui-settings': ['system'],
  'ui-theme': ['system'], 'ui-updater': ['system'], 'workspace-library': ['workspace','library'],
  'workspace-reactflow': ['workspace','canvas'],
};
const backendMetadata: Record<string, [string, string[]]> = {
  fs_indexer: ['文件索引', ['files','background']],
  fs_watcher: ['文件变更监听', ['files','background']],
  archive_vfs: ['压缩包浏览', ['files','preview']],
  thumb_generator: ['缩略图生成', ['thumbnail','background']],
  project_intelligence: ['项目智能分析', ['canvas','library']],
  project_library: ['项目库与归档', ['library']],
  tracedraw_bridge: ['TraceDraw 原生桥接', ['studio']],
  review_pdf: ['审阅与 PDF 合成', ['studio']],
  order_pack: ['下单打包', ['studio']],
  asset_vault: ['资产库索引与 AI', ['library','background']],
  extension_host: ['原生扩展宿主', ['system']],
};

export function frontendGroup(plugin: PluginRuntimeInfo): string[] {
  return frontendGroups[plugin.manifest.id] ??
    [plugin.manifest.category === 'workspace' ? 'workspace' : plugin.manifest.category === 'ui' ? 'system' : 'other'];
}
export function backendGroup(plugin: BackendPluginRow): string[] { return backendMetadata[plugin.id]?.[1] ?? ['other']; }
export function backendName(plugin: BackendPluginRow): string { return backendMetadata[plugin.id]?.[0] ?? plugin.id; }

export function frontendSearch(plugin: PluginRuntimeInfo): SearchItem {
  return {
    terms: ['内置', '前端', plugin.manifest.name, plugin.manifest.id, plugin.manifest.description, ...plugin.missing, plugin.error],
    groups: frontendGroup(plugin),
    states: [...(plugin.enabled ? plugin.active ? ['active'] : ['inactive'] : ['disabled']),
      ...(plugin.status === 'waiting' ? ['waiting'] : []), ...(plugin.error || plugin.status === 'failed' ? ['error'] : [])],
  };
}
export function backendSearch(plugin: BackendPluginRow): SearchItem {
  return {
    terms: ['内置', '原生', '后端', plugin.id, backendName(plugin), plugin.error],
    groups: backendGroup(plugin),
    states: [plugin.enabled ? plugin.active ? 'active' : 'inactive' : 'disabled',
      ...(plugin.error ? ['error'] : []), ...(plugin.registered === false ? ['unavailable'] : [])],
  };
}

export function managementStates(source: PluginManagementSource) {
  const keys = source === 'repository' ? ['available','update','current','ahead','incompatible'] :
    source === 'installed' ? ['active','disabled','inactive','error','update'] :
    source === 'builtin' ? ['active','disabled','inactive','waiting','error','unavailable'] :
    ['active','disabled','inactive','waiting','error','update','unavailable'];
  return Object.fromEntries(keys.map(key => [key,PLUGIN_STATES[key]!]));
}
export const functionLabel = (group: string) => PLUGIN_FUNCTIONS[group] ?? group;
