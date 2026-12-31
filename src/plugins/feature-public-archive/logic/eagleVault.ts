import type { Context } from 'cordis';
import type { AssetSourceRoot, VirtualFolder } from '@shared/domain';
import { IPC_COMMANDS, type EagleVaultImportResult } from '@shared/protocol';

export type EagleMode = 'pack' | 'index' | 'relink';

export interface EagleTarget {
  mode: EagleMode;
  vaultId: string;
  path: string;
  folderId: string | null;
  destination: string;
  source?: AssetSourceRoot;
}

export function eaglePathMode(path: string): 'pack' | 'index' | null {
  const clean = path.replace(/[\\/]+$/, '');
  return /\.eaglepack$/i.test(clean) ? 'pack' : /\.library$/i.test(clean) ? 'index' : null;
}

/** Preserve sibling order and show the complete parent chain, including identical child names. */
export function orderedFolders<T extends VirtualFolder>(folders: readonly T[]) {
  const result: Array<{ folder: T; depth: number; breadcrumb: string }> = [];
  const byId = new Set(folders.map(f => f.id));
  const children = new Map<string | null, T[]>();
  for (const f of folders) {
    const parent = f.parentId && byId.has(f.parentId) ? f.parentId : null;
    const siblings = children.get(parent);
    if (siblings) siblings.push(f);
    else children.set(parent, [f]);
  }
  const visited = new Set<string>();
  function visit(root: T) {
    const stack = [{ folder: root, depth: 0, breadcrumb: root.name }];
    while (stack.length) {
      const row = stack.pop()!;
      if (visited.has(row.folder.id)) continue;
      visited.add(row.folder.id);
      result.push(row);
      const nest = children.get(row.folder.id) ?? [];
      for (let i = nest.length - 1; i >= 0; i--) {
        const f = nest[i]!;
        stack.push({ folder: f, depth: row.depth + 1, breadcrumb: row.breadcrumb + ' / ' + f.name });
      }
    }
  }
  for (const root of children.get(null) ?? []) visit(root);
  // An older malformed or cyclic tree should not hide otherwise accessible folders.
  for (const orphan of folders) if (!visited.has(orphan.id)) visit(orphan);
  return result;
}

export async function applyEagleTarget(ctx: Context, target: EagleTarget): Promise<EagleVaultImportResult> {
  const { vaultId, path, folderId, mode } = target;
  if (mode === 'relink') {
    if (!target.source || target.source.kind !== 'eagle_library') throw new Error('请选择原先索引的 Eagle 资源库');
    return ctx.bridge.invoke(IPC_COMMANDS.ASSET_VAULT_RELINK_EAGLE_LIBRARY, { vaultId, path, sourceId: target.source.id });
  }
  return ctx.bridge.invoke(
    mode === 'pack' ? IPC_COMMANDS.ASSET_VAULT_IMPORT_EAGLE_PACK : IPC_COMMANDS.ASSET_VAULT_INDEX_EAGLE_LIBRARY,
    { vaultId, path, folderId },
  );
}
