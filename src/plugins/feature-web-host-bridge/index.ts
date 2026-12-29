import { createElement } from 'react';
import FolderOpenIcon from 'kubai-icons-react/line/icons/folder-open';
import type { FrontendPluginDefinition } from '@core/kernel/types';
import { WebQuickLookModal } from './components/WebQuickLookModal';
import { createWebHostBridgeController } from './logic/controller';
import { featureWebHostBridgeManifest } from './manifest';

export const featureWebHostBridgePlugin: FrontendPluginDefinition = {
  inject: ['bridge', 'canvasState', 'ui'],
  manifest: featureWebHostBridgeManifest,
  apply(ctx) {
    const controller = createWebHostBridgeController(ctx);

    ctx.effect(() => {
      const disposers: Array<() => void> = [];

      if (!ctx.bridge.isTauri()) {
        disposers.push(
          ctx.ui.registerToolbarAction({
            id: 'web-host-bridge-pick-folder',
            label: '选本地目录',
            order: 5,
            render: () =>
              createElement(
                'button',
                {
                  type: 'button',
                  className: 'fl-btn',
                  title: '网页模式：通过浏览器文件选择器挂载真实本地目录',
                  onClick: () => {
                    void controller.pickAndMountDirectory();
                  },
                },
                createElement(FolderOpenIcon, { size: 14 }),
                '选本地目录',
              ),
          }),
          ctx.ui.registerOmniModal({
            id: 'web-host-bridge-quicklook',
            order: 5,
            component: WebQuickLookModal,
          }),
        );
      }

      return () => {
        for (const dispose of disposers) {
          dispose();
        }
        controller.dispose();
      };
    });
  },
};

export { featureWebHostBridgeManifest } from './manifest';
export { WebQuickLookModal } from './components/WebQuickLookModal';
export {
  createWebHostBridgeController,
  getWebHostBridgeController,
} from './logic/controller';
export type { WebHostBridgeController } from './logic/controller';
export {
  buildSimulatedArchiveEntries,
  buildSimulatedDirectoryEntries,
  inferItemKind,
  inferMimeType,
  pickLocalDirectory,
} from './logic/web-fs';
export type { WebDirectoryPickerResult, WebHostBridgeState, WebIndexEntry } from './types';

export default featureWebHostBridgePlugin;
