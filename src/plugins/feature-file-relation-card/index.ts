import { LayersIcon } from '@shared/icons';
import type { FrontendPluginDefinition } from '@core/kernel/types';
import { RelationCardPanel } from './components/RelationCardPanel';
import {
  createFileRelationCardController,
  disposeFileRelationCardController,
  notifyFileRelationCardChange,
} from './logic/controller';
import { validateFieldConnection } from './logic/schema';
import { featureFileRelationCardManifest } from './manifest';

export const featureFileRelationCardPlugin: FrontendPluginDefinition = {
  inject: ['canvasState', 'ui'],
  manifest: featureFileRelationCardManifest,
  apply(ctx) {
    ctx.effect(() => {
      const api = createFileRelationCardController(ctx);
      ctx.set('fileRelationCard', api);

      const disposeValidator = ctx.canvasState.registerConnectionValidator(
        (candidate, snapshot) => {
          const source = snapshot.items.get(candidate.sourceId);
          const target = snapshot.items.get(candidate.targetId);
          if (!source || !target) {
            return '缺少节点';
          }
          // Only field-level (schema) connections are validated here; generic
          // card-to-card links keep the default behavior.
          if (!candidate.sourceHandle && !candidate.targetHandle) {
            return true;
          }
          return validateFieldConnection(
            source,
            target,
            candidate.sourceHandle,
            candidate.targetHandle,
          );
        },
      );

      const disposers: Array<() => void> = [
        disposeValidator,
        ctx.ui.registerSidebarPanel({
          id: `${featureFileRelationCardManifest.id}-panel`,
          title: 'Schema',
          icon: LayersIcon,
          order: 20,
          component: RelationCardPanel,
        }),
        ctx.ui.registerContextMenuItem({
          id: 'file-relation-card-toggle-schema',
          label: '切换 Schema 卡片',
          icon: LayersIcon,
          order: 30,
          hint: '端口',
          group: 'container',
          when: ({ targetIds }) => targetIds.length === 0,
          isChecked: () => api.isSchemaMode(),
          onSelect: () => {
            api.setSchemaMode(!api.isSchemaMode());
          },
        }),
        ctx.on('canvas:items-added', () => {
          notifyFileRelationCardChange(ctx);
        }),
        ctx.on('canvas:items-updated', () => {
          notifyFileRelationCardChange(ctx);
        }),
        ctx.on('canvas:items-removed', () => {
          notifyFileRelationCardChange(ctx);
        }),
        ctx.on('canvas:relations-changed', () => {
          notifyFileRelationCardChange(ctx);
        }),
      ];

      return () => {
        for (const dispose of disposers) {
          dispose();
        }
        disposeFileRelationCardController(ctx);
      };
    });
  },
};

export { featureFileRelationCardManifest } from './manifest';
export {
  buildCardRows,
  buildRelationCardModel,
  DEFAULT_INPUT_HANDLE_ID,
  DEFAULT_OUTPUT_HANDLE_ID,
  getCardPorts,
  PORT_TYPE_COLORS,
  PORT_TYPE_LABELS,
  resolvePortType,
  summarizeRelations,
  validateFieldConnection,
} from './logic/schema';
export {
  createFileRelationCardController,
  disposeFileRelationCardController,
  getFileRelationCardApi,
  getFileRelationCardRecord,
  getFileRelationCardRevision,
  notifyFileRelationCardChange,
} from './logic/controller';
export { RelationCardPanel } from './components/RelationCardPanel';
export type {
  CardFieldRow,
  CardPortDataType,
  CardPortDefinition,
  RelationCardHandlers,
  RelationCardModel,
  RelationCardState,
  RelationCardSummary,
} from './types';

export default featureFileRelationCardPlugin;
