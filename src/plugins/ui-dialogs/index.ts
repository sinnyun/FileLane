import type { FrontendPluginDefinition } from '@core/kernel/types';
import { DialogsHost } from './components/DialogsHost';
import {
  createDialogStoreApi,
  disposeDialogStoreApi,
} from './logic/dialogStore';
import { uiDialogsManifest } from './manifest';

export const uiDialogsPlugin: FrontendPluginDefinition = {
  inject: ['bridge', 'canvasState', 'ui'],
  manifest: uiDialogsManifest,
  apply(ctx) {
    ctx.effect(() => {
      const store = createDialogStoreApi(ctx);

      const disposers: Array<() => void> = [
        ctx.ui.registerOmniModal({
          id: `${uiDialogsManifest.id}-host`,
          order: 10,
          component: DialogsHost,
        }),
        ctx.on('ui:open-rename-dialog', ({ itemId }) => {
          store.openRename(itemId);
        }),
        ctx.on('ui:close-rename-dialog', () => {
          store.closeRename();
        }),
        ctx.on('ui:open-edge-label-dialog', ({ relationId }) => {
          store.openEdgeLabel(relationId);
        }),
        ctx.on('ui:close-edge-label-dialog', () => {
          store.closeEdgeLabel();
        }),
      ];

      return () => {
        for (const dispose of disposers) {
          dispose();
        }
        disposeDialogStoreApi(ctx);
      };
    });
  },
};

export { uiDialogsManifest } from './manifest';
export { DialogsHost } from './components/DialogsHost';
export { EdgeLabelModal, RenameModal } from './components/RenameModal';
export type { EdgeLabelModalProps, RenameModalProps } from './components/RenameModal';
export type { DialogState } from './types';

export default uiDialogsPlugin;
