import { ImageIcon, LayersIcon, PuzzleIcon } from '@shared/icons';
import type { FrontendPluginDefinition } from '@core/kernel/types';
import { extractFileExtension } from '@shared/publicArchiveNode';
import {
  PublicArchivePanel,
  PublicArchiveToolbarButton,
} from './components/PublicArchivePanel';
import { createPublicArchiveService } from './logic/store';
import { publicArchiveManifest } from './manifest';

export const featurePublicArchivePlugin: FrontendPluginDefinition = {
  manifest: publicArchiveManifest,
  inject: ['bridge', 'ui', 'canvasState'],
  apply(ctx) {
    const service = createPublicArchiveService(ctx);
    ctx.set('publicArchive', service);
    void service.reload().catch(() => {
      // Initial desktop load may run before backend registers in isolated web tests.
    });

    ctx.effect(() => () => {
      if (ctx.get('publicArchive') === service) {
        ctx.set('publicArchive', undefined);
      }
    });

    ctx.effect(() =>
      ctx.ui.registerWorkspaceContribution({
        id: 'public-archive.toolbar',
        icon: LayersIcon, groupIcon: PuzzleIcon,
        region: 'toolbar',
        workspaces: ['browse', 'project'],
        group: '工作室工具',
        order: 35,
        component: ({ ctx: innerCtx }) => PublicArchiveToolbarButton({ ctx: innerCtx }),
      }),
    );

    ctx.effect(() =>
      ctx.ui.registerWorkspaceContribution({
        id: 'public-archive.panel',
        region: 'dialog',
        workspaces: ['browse', 'project'],
        order: 35,
        component: ({ ctx: innerCtx }) => PublicArchivePanel({ ctx: innerCtx }),
      }),
    );

    ctx.effect(() =>
      ctx.ui.registerContextMenuItem({
        id: 'public-archive.add-asset',
        label: '加入公共档案（素材）', icon: ImageIcon,
        group: 'public-archive',
        scope: 'node',
        order: 90,
        when: (menuCtx) => menuCtx.items.length === 1 && Boolean(menuCtx.items[0]?.sourcePath),
        onSelect: (_targetIds, menuCtx) => {
          const item = menuCtx?.items[0];
          if (item) void service.addFromCanvasItem(item, 'asset');
        },
      }),
    );

    ctx.effect(() =>
      ctx.ui.registerContextMenuItem({
        id: 'public-archive.add-template',
        label: '加入公共档案（CDR 模板）', icon: LayersIcon,
        group: 'public-archive',
        scope: 'node',
        order: 91,
        when: (menuCtx) =>
          menuCtx.items.length === 1 &&
          extractFileExtension(menuCtx.items[0]?.sourcePath) === 'cdr',
        onSelect: (_targetIds, menuCtx) => {
          const item = menuCtx?.items[0];
          if (item) void service.addFromCanvasItem(item, 'template');
        },
      }),
    );
  },
};

export default featurePublicArchivePlugin;
