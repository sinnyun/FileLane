import { useEffect, useMemo, useRef, useState } from 'react';
import type { Context } from 'cordis';
import { CommandMenu } from '@core/shell/WorkspaceControls';
import { ArchiveIcon, CheckIcon, FolderInputIcon, LinkIcon, XIcon } from '@shared/icons';
import { IPC_COMMANDS } from '@shared/protocol';
import type { AssetSourceRoot } from '@shared/domain';
import type { VaultController } from '../logic/vaultClient';
import { applyEagleTarget, eaglePathMode, orderedFolders, type EagleMode, type EagleTarget } from '../logic/eagleVault';

const labels = { pack: '导入 Eagle 包', index: '索引 Eagle 资源库', relink: '重新定位 Eagle 资源库' } as const;

export function useEagleImport(ctx: Context, vault: VaultController, active: boolean) {
  const [target, setTarget] = useState<EagleTarget | null>(null);
  const [pending, setPending] = useState<'picking' | 'writing' | null>(null);
  const [error, setError] = useState('');
  const lock = useRef(false);
  const scope = useRef<string | null>(null);
  scope.current = active ? vault.activeVaultId : null;
  const folders = useMemo(() => orderedFolders(vault.facets?.virtualFolders ?? []), [vault.facets?.virtualFolders]);
  useEffect(() => { setTarget(null); setError(''); }, [active, vault.activeVaultId]);

  async function begin(mode: EagleMode, opts: { path?: string; folderId?: string | null; source?: AssetSourceRoot } = {}) {
    const vaultId = scope.current;
    if (!vaultId || !vault.isDesktop || lock.current || target) return;
    const folderId = opts.folderId !== undefined ? opts.folderId : vault.query.folderId ?? null;
    const folder = folders.find(row => row.folder.id === folderId);
    if (folderId && !folder) { ctx.ui.pushToast('目标文件夹已变更，请重新选择', 'warning'); return; }
    const destination = [vault.facets?.vaultName || '资产库', folder?.breadcrumb].filter(Boolean).join(' / ');
    lock.current = true;
    setPending('picking');
    setError('');
    try {
      const path = opts.path ?? (mode === 'pack'
        ? (await ctx.bridge.invoke(IPC_COMMANDS.PUBLIC_ARCHIVE_PICK_FILE, { kind: 'eaglepack' })).path
        : (await ctx.bridge.invoke(IPC_COMMANDS.HOST_PICK_DIRECTORY, {
            title: mode === 'index' ? '选择要原地索引的 Eagle 资源库目录' : '选择同一个 Eagle 资源库的新位置',
          })).path);
      if (!path || scope.current !== vaultId) return;
      if (mode === 'pack' && eaglePathMode(path) !== 'pack') throw new Error('请选择 .eaglepack 素材包');
      setTarget({ mode, path, vaultId, folderId, destination, source: opts.source });
    } catch (e) {
      ctx.ui.pushToast(e instanceof Error ? e.message : String(e), 'error');
    } finally { lock.current = false; setPending(null); }
  }
  async function confirm() {
    if (!target || lock.current || scope.current !== target.vaultId) return;
    lock.current = true;
    setPending('writing');
    setError('');
    try {
      const res = await applyEagleTarget(ctx, target);
      setTarget(null);
      if (scope.current !== target.vaultId) return;
      vault.invalidateEntries();
      // A pack belongs to its requested folder, not an unrelated active source or smart filter.
      vault.setQuery(target.mode === 'pack' ? (target.folderId ? { folderId: target.folderId } : {}) : (res.sourceId ? { sourceId: res.sourceId } : {}));
      await vault.refreshAll();
      void ctx.publicArchive?.reload().catch(() => {});
      ctx.ui.pushToast(`${labels[target.mode]}完成：新增 ${res.imported} 项，已有 ${res.existing} 项，${res.folders} 个文件夹${res.missing ? '；' + res.missing + ' 项缺失' : ''}`, res.missing ? 'warning' : 'success');
    } catch (e) {
      if (scope.current === target.vaultId) setError(e instanceof Error ? e.message : String(e));
    } finally { lock.current = false; setPending(null); }
  }
  return { target, pending, error, begin, confirm, folders, cancel() { if (!lock.current) setTarget(null); } };
}

export function EagleImportMenu({ disabled, begin }: { disabled: boolean; begin: (mode: EagleMode) => void }) {
  return <CommandMenu label="Eagle" icon={<ArchiveIcon size={14} />} name="Eagle 导入">
    <button type="button" disabled={disabled} onClick={() => begin('pack')} title="复制素材到当前虚拟文件夹"><FolderInputIcon size={14} />{labels.pack}…</button>
    <button type="button" disabled={disabled} onClick={() => begin('index')} title="保留原文件位置，不拷贝"><LinkIcon size={14} />{labels.index}…</button>
  </CommandMenu>;
}

export function EagleImportConfirm({ target, saving, error, cancel, confirm }: {
  target: EagleTarget; saving: boolean; error: string; cancel: () => void; confirm: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const cancelButton = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    const el = dialog.current!;
    const prior = document.activeElement;
    if (typeof el.showModal === 'function') el.showModal(); else el.setAttribute('open', '');
    cancelButton.current?.focus();
    return () => {
      if (typeof el.close === 'function' && el.open) el.close();
      if (prior instanceof HTMLElement && prior.isConnected) prior.focus({ preventScroll: true });
    };
  }, []);
  return <dialog ref={dialog} className="fl-bw-modal fl-eagle-confirm" aria-label={labels[target.mode]} aria-modal="true" aria-busy={saving}
    onCancel={e => { e.preventDefault(); if (!saving) cancel(); }}
    onKeyDown={e => { e.stopPropagation(); if (e.key === 'Escape') { e.preventDefault(); if (!saving) cancel(); } }}>
    <h3>{labels[target.mode]}</h3>
    <p>{target.mode === 'pack' ? '解包并托管素材，原包不变。' : target.mode === 'index' ? '只索引原库中的素材，不复制或改写 Eagle 文件。' : '核对原库身份后更新索引路径，保留已有资产记录。'}</p>
    <dl><dt>{target.mode === 'relink' ? '原位置' : '导入到'}</dt><dd>{target.mode === 'relink' ? target.source?.rootPath : target.destination}</dd>
      <dt>{target.mode === 'pack' ? '素材包' : target.mode === 'index' ? '资源库' : '新位置'}</dt><dd>{target.path}</dd></dl>
    {error && <p role="alert">{error}</p>}
    {saving && <p role="status">正在处理，请稍候…</p>}
    <div className="fl-bw-modal-actions">
      <button type="button" ref={cancelButton} disabled={saving} onClick={cancel}><XIcon size={14} />取消</button>
      <button type="button" className="is-primary" disabled={saving} onClick={confirm}><CheckIcon size={14} />{target.mode === 'pack' ? '确认导入' : target.mode === 'index' ? '建立索引' : '确认新位置'}</button>
    </div>
  </dialog>;
}
