import { CopyIcon, ClipboardIcon, CheckIcon, TrashIcon } from '@shared/icons';
import type { FrontendPluginDefinition } from '@core/kernel/types';
import {
  DEFAULT_CLIPBOARD_OFFSET,
  disposeClipboardState,
  duplicateItems,
  getClipboard,
  pasteClipboard,
} from './logic/clipboard';
import { registerAlignmentGuides } from './logic/guides';
import { registerKeyboardShortcuts } from './logic/keyboard';
import { registerGraphContextMenus } from './logic/menus';
import { registerConnectionValidation } from './logic/validation';
import { featureFlowAssistManifest } from './manifest';

export const featureFlowAssistPlugin: FrontendPluginDefinition = {
  inject: ['assist', 'bridge', 'canvasState', 'ui'],
  manifest: featureFlowAssistManifest,
  apply(ctx) {
    ctx.effect(() => {
      const disposers: Array<() => void> = [
        registerKeyboardShortcuts(ctx),
        registerConnectionValidation(ctx),
        registerAlignmentGuides(ctx),
        registerGraphContextMenus(ctx),
        ctx.ui.registerContextMenuItem({
          id: 'flow-assist-duplicate',
          label: '创建副本', icon: CopyIcon,
          hint: 'Ctrl+D',
          order: 10,
          group: 'edit',
          when: ({ targetIds }) => targetIds.length > 0,
          resolveLabel: ({ targetIds, hasFileMenu }) =>
            hasFileMenu ? '创建节点副本' : targetIds.length > 1 ? `创建副本 (${targetIds.length})` : '创建副本',
          onSelect: (targetIds) => {
            if (targetIds.length === 0) {
              return;
            }
            duplicateItems(ctx, targetIds, DEFAULT_CLIPBOARD_OFFSET);
            ctx.ui.closeContextMenu();
          },
        }),
        ctx.ui.registerContextMenuItem({
          id: 'flow-assist-paste',
          label: '粘贴', icon: ClipboardIcon,
          hint: 'Ctrl+V',
          order: 11,
          group: 'edit',
          when: ({ targetIds }) => targetIds.length === 0 && getClipboard(ctx) !== null,
          onSelect: () => {
            pasteClipboard(ctx);
            ctx.ui.closeContextMenu();
          },
        }),
        ctx.ui.registerContextMenuItem({
          id: 'flow-assist-select-all',
          label: '全选节点', icon: CheckIcon,
          hint: 'Ctrl+A',
          order: 12,
          group: 'edit',
          when: ({ targetIds, allItemCount }) => targetIds.length === 0 && allItemCount > 0,
          onSelect: () => {
            const ids = Array.from(ctx.canvasState.getState().items.keys());
            if (ids.length > 0) {
              ctx.canvasState.setSelection(ids, false);
            }
            ctx.ui.closeContextMenu();
          },
        }),
        ctx.ui.registerContextMenuItem({
          id: 'flow-assist-delete',
          label: '删除', icon: TrashIcon,
          hint: 'Del',
          resolveHint: ({hasFileMenu})=>hasFileMenu?undefined:'Del',
          order: 90,
          group: 'danger',
          danger: true,
          when: ({ targetIds }) => targetIds.length > 0,
          resolveLabel: ({ targetIds, hasFileMenu }) =>
            hasFileMenu ? '从画布移除' : targetIds.length > 1 ? `删除所选 (${targetIds.length})` : '删除',
          isDisabled: ({ items }) =>
            items.length > 0 && items.every((item) => item.metadata.locked === true),
          onSelect: (targetIds) => {
            if (targetIds.length === 0) {
              return;
            }
            ctx.emit('intent:remove-items', { ids: [...targetIds] });
            ctx.ui.closeContextMenu();
          },
        }),
      ];

      return () => {
        for (const dispose of disposers) {
          dispose();
        }
        disposeClipboardState(ctx);
      };
    });
  },
};

export { featureFlowAssistManifest } from './manifest';

export { PortBadge } from './components/PortBadge';
export type { PortBadgeProps } from './components/PortBadge';

export {
  DEFAULT_CLIPBOARD_OFFSET,
  buildFlowStore,
  clearClipboard,
  cloneCanvasItem,
  copyItems,
  copySelection,
  disposeClipboardState,
  duplicateItems,
  duplicateSelection,
  getClipboard,
  pasteClipboard,
  toFlowEdge,
  toFlowNode,
} from './logic/clipboard';

export {
  DEFAULT_GUIDE_THRESHOLD,
  realflowGuideComputer,
  registerAlignmentGuides,
} from './logic/guides';

export { handleAssistKeyDown, isEditableTarget, registerKeyboardShortcuts } from './logic/keyboard';

export {
  CONNECTION_REJECTION_REASONS,
  ITEM_PORT_TYPES,
  PORT_KIND_META,
  RELATION_PORT_TYPES,
  RELATION_RULES,
  canSourceRelation,
  canTargetRelation,
  checkConnection,
  createConnectionValidator,
  getPortDescriptor,
  registerConnectionValidation,
  validateConnectionCandidate,
  wouldCreateKindCycle,
} from './logic/validation';

export type {
  ClipboardOptions,
  ClipboardPayload,
  ConnectionVerdict,
  PasteResult,
  PortDescriptor,
  PortKindMeta,
  ValidationResult,
} from './types';

export { unwrapService } from './logic/services';

export default featureFlowAssistPlugin;
