import type { FrontendPluginDefinition } from '@core/kernel/types';
import { DEFAULT_CLIPBOARD_OFFSET, disposeClipboardState, duplicateItems } from './logic/clipboard';
import { registerAlignmentGuides } from './logic/guides';
import { registerKeyboardShortcuts } from './logic/keyboard';
import { registerConnectionValidation } from './logic/validation';
import { featureFlowAssistManifest } from './manifest';

export const featureFlowAssistPlugin: FrontendPluginDefinition = {
  manifest: featureFlowAssistManifest,
  apply(ctx) {
    ctx.effect(() => {
      const disposers: Array<() => void> = [
        registerKeyboardShortcuts(ctx),
        registerConnectionValidation(ctx),
        registerAlignmentGuides(ctx),
        ctx.ui.registerContextMenuItem({
          id: 'flow-assist-duplicate',
          label: 'Duplicate',
          hint: 'Ctrl+D',
          order: 10,
          onSelect: (targetIds) => {
            if (targetIds.length === 0) {
              return;
            }
            duplicateItems(ctx, targetIds, DEFAULT_CLIPBOARD_OFFSET);
            ctx.ui.closeContextMenu();
          },
        }),
        ctx.ui.registerContextMenuItem({
          id: 'flow-assist-delete',
          label: 'Delete',
          hint: 'Del',
          order: 90,
          danger: true,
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
