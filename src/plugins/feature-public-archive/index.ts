import { ImageIcon, LayersIcon, FolderInputIcon } from '@shared/icons';
import { CollectButton, collectPaths } from './components/CollectButton';
import type { FrontendPluginDefinition } from '@core/kernel/types';
import { extractFileExtension } from '@shared/publicArchiveNode';
import { PublicArchivePanel, PublicArchiveToolbarButton } from './components/PublicArchivePanel';
import { createPublicArchiveService } from './logic/store';
import { publicArchiveManifest } from './manifest';
import { ArchiveDrop } from './components/ArchiveDrop';
import { ArchiveWorkspace } from './components/ArchiveWorkspace';
import { eagleCommentsSection } from './components/EagleComments';
import { createAiInspectorSection } from './components/AssetAiInspectorSection';

export const featurePublicArchivePlugin: FrontendPluginDefinition = {
  manifest: publicArchiveManifest,
  inject: ['bridge', 'ui', 'canvasState', 'workspace', 'assetMedia'],
  apply(ctx) {
    const service = createPublicArchiveService(ctx);
    ctx.set('publicArchive', service);
    ctx.effect(() => ctx.assetMedia.registerInspectorSection(eagleCommentsSection));
    ctx.effect(() => ctx.assetMedia.registerInspectorSection(createAiInspectorSection(ctx)));
    ctx.on('archive:collect', ({ paths, group, tag }) => {
      void collectPaths(ctx, paths, group, tag);
    });
    ctx.effect(() =>
      ctx.ui.registerWorkspaceContribution({
        id: 'public-archive.collect',
        icon: FolderInputIcon,
        region: 'toolbar',
        workspaces: ['browse', 'project', 'library'],
        order: 34,
        component: CollectButton,
      }),
    );
    ctx.effect(() =>
      ctx.workspace.registerWorkspace(publicArchiveManifest.id, {
        id: publicArchiveManifest.id,
        label: '资产库',
        standalone: true,
        component: ArchiveWorkspace,
      }),
    );
    ctx.effect(() =>
      ctx.ui.registerWorkspaceContribution({
        id: 'public-archive.drop',
        region: 'dialog',
        workspaces: ['browse', 'project', 'library', 'studio'],
        order: 36,
        component: ArchiveDrop,
      }),
    );
    // The panel exposes load errors with retry and folder selection.
    void service.reload().catch(() => {});
    const add = (item: import('@shared/domain').CanvasItem, kind: 'asset' | 'template') => {
      void service
        .addFromCanvasItem(item, kind)
        .catch((error) => ctx.ui.pushToast(String(error), 'error'));
    };

    ctx.effect(() => () => {
      if (ctx.get('publicArchive') === service) {
        ctx.set('publicArchive', undefined);
      }
    });

    ctx.effect(() =>
      ctx.ui.registerWorkspaceContribution({
        id: 'public-archive.toolbar',
        icon: LayersIcon,
        region: 'toolbar',
        workspaces: ['browse', 'project'],
        order: 35,
        component: ({ ctx: innerCtx }) => PublicArchiveToolbarButton({ ctx: innerCtx }),
      }),
    );

    ctx.effect(() =>
      ctx.ui.registerWorkspaceContribution({
        id: 'public-archive.panel',
        region: 'dialog',
        workspaces: ['browse', 'project', 'studio'],
        order: 35,
        component: ({ ctx: innerCtx }) => PublicArchivePanel({ ctx: innerCtx }),
      }),
    );

    ctx.effect(() =>
      ctx.ui.registerContextMenuItem({
        id: 'public-archive.add-asset',
        label: '加入资产库（素材）',
        icon: ImageIcon,
        group: 'public-archive',
        scope: 'node',
        order: 90,
        when: ({ items }) =>
          items.length === 1 && items[0]?.kind !== 'folder' && Boolean(items[0]?.sourcePath),
        onSelect: (_targetIds, menuCtx) => {
          const item = menuCtx?.items[0];
          if (item) add(item, 'asset');
        },
      }),
    );

    ctx.effect(() =>
      ctx.ui.registerContextMenuItem({
        id: 'public-archive.add-template',
        label: '加入资产库（CDR / TraceDraw 模板）',
        icon: LayersIcon,
        group: 'public-archive',
        scope: 'node',
        order: 91,
        when: (menuCtx) =>
          menuCtx.items.length === 1 &&
          menuCtx.items[0]?.kind !== 'folder' &&
          ['cdr', 'tdraw'].includes(extractFileExtension(menuCtx.items[0]?.sourcePath) ?? ''),
        onSelect: (_targetIds, menuCtx) => {
          const item = menuCtx?.items[0];
          if (item) add(item, 'template');
        },
      }),
    );

    ctx.effect(() =>
      ctx.ui.registerContextMenuItem({
        id: 'public-archive.add-batch',
        label: '批量收录到资产库',
        icon: FolderInputIcon,
        group: 'public-archive',
        scope: 'node',
        order: 92,
        when: ({ items }) =>
          items.length >= 2 && items.some((it) => Boolean(it.sourcePath)),
        onSelect: (_targetIds, menuCtx) => {
          const paths = (menuCtx?.items ?? [])
            .map((it) => it.sourcePath)
            .filter((p): p is string => Boolean(p));
          if (paths.length) {
            void collectPaths(ctx, paths);
          }
        },
      }),
    );
  },
};

export default featurePublicArchivePlugin;
