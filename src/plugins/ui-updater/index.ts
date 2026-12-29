import { DownloadIcon } from '@shared/icons';
import type { FrontendPluginDefinition } from '@core/kernel/types';
import { UpdatePanel } from './components/UpdatePanel';
import { updaterManifest } from './manifest';

export default {
  inject: ['ui', 'bridge'],
  manifest: updaterManifest,
  settings: { title: '软件更新', icon: DownloadIcon, order: 1000, component: UpdatePanel },
  apply() {},
} satisfies FrontendPluginDefinition;
