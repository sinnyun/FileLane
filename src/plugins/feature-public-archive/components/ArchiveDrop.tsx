import type { Context } from 'cordis';
import { useState } from 'react';
import { DropChoice } from '@core/file-tools/DropChoice';
import { useExternalFileDrop } from '@core/file-tools/externalDrop';
import { IPC_COMMANDS } from '@shared/protocol';
import type { VaultController } from '../logic/vaultClient';
import { eaglePathMode } from '../logic/eagleVault';

interface Incoming {
  paths: string[];
  vaultId?: string;
  destination: string;
  source?: { id: string; path: string };
  folderId?: string;
  group: string;
  tags: string[];
}

interface Props {
  ctx: Context;
  vault?: VaultController;
  busy?: boolean;
  onEagleDrop?: (mode: 'pack' | 'index', path: string, folderId: string | null) => void;
  copyToFolder?: (paths: string[], target: string) => Promise<boolean>;
}

/** Mounted once per active workspace, including the quick panel and title-bar target. */
export function ArchiveDrop({ ctx, vault, busy, onEagleDrop, copyToFolder }: Props) {
  const [pending, setPending] = useState<Incoming | null>(null);
  const [saving, setSaving] = useState(false);
  const service = ctx.publicArchive!;
  useExternalFileDrop(
    ctx.bridge.isTauri(),
    (t) => t.kind === 'archive',
    (paths, target) => {
      if (busy || saving || pending) {
        ctx.ui.pushToast('请先完成当前资产库操作', 'warning');
        return;
      }
      const { dropSource, dropFolder, group, tag } = target.element.dataset;
      const facets = vault?.facets;
      const query = vault?.query;
      const sourceId = dropSource ?? (dropFolder ? null : query?.sourceId);
      const source = facets?.sources.find((s) => s.id === sourceId);
      const folderId = dropFolder ?? (dropSource ? undefined : (query?.folderId ?? undefined));
      const eagle = paths.find(path => eaglePathMode(path));
      if (eagle) {
        if (paths.length !== 1 || !onEagleDrop || !vault?.activeVaultId)
          ctx.ui.pushToast('请在已打开的资产库中单独导入一个 Eagle 包或资源库', 'warning');
        else onEagleDrop(eaglePathMode(eagle)!, eagle, folderId ?? null);
        return;
      }
      const folder = facets?.virtualFolders.find((f) => f.id === folderId);
      const directory =
        source?.kind === 'watch_folder' && source.rootPath
          ? { id: source.id, path: source.rootPath }
          : undefined;
      const store = service.getStore();
      const name = facets?.vaultName || store.vaultName || store.storageDir || '选择资产库文件夹';
      setPending({
        paths,
        folderId,
        source: directory,
        vaultId: vault?.activeVaultId ?? store.vaultId,
        destination: directory
          ? `普通文件夹（复制） · ${directory.path}。链接到「${name}」`
          : `资产库 · ${name}${folder ? ' / ' + folder.name : ''}`,
        group: group ?? query?.category ?? '',
        tags: tag ? [tag] : (query?.tags ?? []),
      });
    },
  );

  const finish = async (link: boolean) => {
    if (!pending || saving) return;
    setPending(null);
    setSaving(true);
    try {
      const { paths, source, folderId, group, tags } = pending;
      let { vaultId } = pending;
      if (!vaultId) {
        if (!(await service.selectDirectory())) return;
        vaultId = service.getStore().vaultId;
        await vault?.refreshAll();
      }
      if (!vaultId || (vault?.activeVaultId && vault.activeVaultId !== vaultId)) {
        throw new Error('资产库已切换，请重新拖入');
      }
      if (source && !link) {
        if (await copyToFolder?.(paths, source.path)) {
          await vault?.rescanSource(source.id);
          vault?.setQuery({ sourceId: source.id });
        }
        return;
      }
      const { count } = await ctx.bridge.invoke(IPC_COMMANDS.ASSET_VAULT_IMPORT_MANAGED, {
        paths,
        vaultId,
        group,
        tags,
        folderIds: folderId ? [folderId] : [],
        link,
      });
      if (!count) {
        ctx.ui.pushToast('没有可收录的文件', 'warning');
        return;
      }
      vault?.setQuery(folderId ? { folderId } : {});
      await Promise.all([vault?.refreshAll(), service.reload()]);
      ctx.ui.pushToast(`已${link ? '链接' : '复制'}入库，共 ${count} 项`, 'success');
    } catch (error) {
      ctx.ui.pushToast(String(error), 'error');
    } finally {
      setSaving(false);
    }
  };
  return (
    pending && (
      <DropChoice
        archive
        paths={pending.paths}
        destination={pending.destination}
        copyLabel={pending.source ? '复制到文件夹' : undefined}
        onCopy={() => void finish(false)}
        onAlternative={() => void finish(true)}
        onCancel={() => setPending(null)}
      />
    )
  );
}
