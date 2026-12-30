import { CopyIcon } from '@shared/icons';
import type { Context } from 'cordis';
import type { BranchCommand } from '../types';

export function registerBranchMenu(ctx: Context, branch: BranchCommand) {
  return ctx.ui.registerContextMenuItem({
    id: 'lattice-branch-item',
    label: '复制创建分支',
    resolveLabel: ({ hasFileMenu }) => hasFileMenu ? '复制节点并连线' : '复制创建分支',
    icon: CopyIcon,
    hint: '分支',
    order: 16,
    group: 'edit',
    when: ({ items }) => items.length === 1 && items[0]!.kind !== 'group',
    onSelect: (targetIds) => {
      const itemId = targetIds[0];
      if (itemId) {
        branch(itemId);
      }
    },
  });
}
