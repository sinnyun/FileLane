import { useMemo } from 'react';
import { FileContextMenu, type FileContextMenuRequest } from '@core/file-tools/FileContextMenu';
import { useFileOperations } from '@core/file-tools/useFileOperations';
import { useActiveWorkspaceKernel } from '@core/shell/WorkspaceScope';
import { getPathBaseName } from '@core/shell/projectStore';
import { Columns2Icon, EyeIcon, ImageIcon, InfoIcon, PaletteIcon, PencilIcon, ScanSearchIcon, SparklesIcon, TrashIcon } from '@shared/icons';
import { resolveMediaFormat } from '@core/file-browser';
import type { PublicArchiveEntry } from '@shared/domain';
import type { AssetLayoutItem } from '@shared/protocol';
import { archiveItem } from '../logic/archiveBrowser';

export interface AssetMenuAnchor {
  x: number;
  y: number;
  screenX: number;
  screenY: number;
  ids: Set<string>;
  vaultId: string | null;
}

type Props = {
  anchor: AssetMenuAnchor;
  desktop: boolean;
  layout: readonly AssetLayoutItem[];
  entries: readonly PublicArchiveEntry[];
  onClose(): void;
  onInspect(): void;
  onPreview(id: string): void;
  onRemove(): void;
  onFindSimilar?(entry: PublicArchiveEntry): void;
  onAiIndex?(mode: 'light' | 'full', entryIds: string[]): void;
  onFindSemanticSimilar?(entryId: string): void;
  onFindImageSimilar?(entryId: string, mode: 'image' | 'style'): void;
  onFindColor?(hex: string): void;
  onBatchRename?(): void;
  onCompare?(): void;
};

/** One authoritative physical selection for the asset menu and extension tasks. */
export function assetFileSelection(ids: ReadonlySet<string>, desktop: boolean,
  layout: readonly AssetLayoutItem[], entries: readonly PublicArchiveEntry[]) {
  const selected = layout.filter(item => ids.has(item.id));
  // Removed/filtered rows must never leave an action targeted at a stale selection.
  if (!ids.size || selected.length !== ids.size) return null;
  const items = entries.map(entry => {
    const item = archiveItem(entry);
    // Asset titles are editable labels; filesystem actions use the physical filename.
    return { ...item, name: getPathBaseName(item.path) || item.name };
  });
  const reason = !desktop ? '网页模式不提供本机文件操作。'
    : entries.length !== ids.size ? '尚未取得完整选区的文件信息。'
    : selected.some(item => item.status !== 'online') || entries.some(entry =>
        entry.diskIdentity?.status && entry.diskIdentity.status !== 'online')
      ? '选区含离线或缺失文件，仅可操作资产记录。'
    : items.some(item => !/^(?:[a-z]:[\\/]|\\\\[^\\/]+[\\/][^\\/]+|\/(?!\/))/i.test(item.path))
      ? '选区含无本地文件的资产，仅可操作资产记录。'
    : undefined;
  return { items: reason ? [] : items, reason };
}
export function assetFileRequest(anchor: AssetMenuAnchor, desktop: boolean,
  layout: readonly AssetLayoutItem[], entries: readonly PublicArchiveEntry[]): FileContextMenuRequest | null {
  const { ids, x, y, screenX, screenY } = anchor;
  const selection = assetFileSelection(ids, desktop, layout, entries);
  if (!selection) return null;
  const { items, reason } = selection;
  return { x, y, screenX, screenY, currentPath: '', targetKind: 'items',
    items, fileActionsUnavailable: reason };
}

export function AssetContextMenu({ anchor, desktop, layout, entries, onClose, onInspect, onPreview, onRemove, onFindSimilar, onAiIndex, onFindSemanticSimilar, onFindImageSimilar, onFindColor, onBatchRename, onCompare }: Props) {
  const kernel = useActiveWorkspaceKernel();
  const ops = useFileOperations();
  const request = useMemo(() => assetFileRequest(anchor, desktop, layout, entries),
    [anchor, desktop, layout, entries]);
  if (!kernel || !request) return null;
  const single = entries.length === 1 && anchor.ids.size === 1 ? entries[0] : undefined;
  const isImage = single && resolveMediaFormat(single.sourcePath ?? `file.${single.fileMeta?.ext ?? ''}`)?.category === 'image';
  const color = single?.dominantColors?.[0]?.hex ?? single?.paletteColors?.[0];
  const invoke = (action: () => void) => { onClose(); action(); };
  return (
    <FileContextMenu kernel={kernel} request={request} surface="archive"
      readOnly protectTarget isDualMode={false} clipboard={ops.clipboard}
      onClose={onClose} onRefresh={ops.bumpRefresh} onNavigate={(path) => {
        const dir = request.items.find(item => item.isDir && item.path === path);
        if (dir) ops.handleOpenItem(dir);
      }}
      onOpenItem={ops.handleOpenItem} onQuickLook={ops.handleQuickLook}
      onRevealPath={ops.handleRevealPath} onCopyItems={ops.handleCopyItems}
      onRenameStart={ops.rename} onCutItems={ops.handleCutItems} onPaste={ops.handlePaste}
      onCreateFolder={ops.createFolder} onDeleteItems={ops.handleDeleteItems}
      viewActions={<>
        <div className="fl-cm-separator" role="separator" />
        {single && <button type="button" role="menuitem" className="fl-cm-item"
          onClick={() => invoke(() => onPreview(single.id))}>
          <EyeIcon size={14} /> 资产预览
        </button>}
        {single && onFindSimilar && <button type="button" role="menuitem" className="fl-cm-item"
          onClick={() => invoke(() => onFindSimilar(single))}>
          <ScanSearchIcon size={14} /> 查找近似重复图
        </button>}
        {single && isImage && onFindImageSimilar && <>
          <button type="button" role="menuitem" className="fl-cm-item"
            onClick={() => invoke(() => onFindImageSimilar(single.id, 'image'))}>
            <ImageIcon size={14} /> 查找视觉相似图
          </button>
          <button type="button" role="menuitem" className="fl-cm-item"
            onClick={() => invoke(() => onFindImageSimilar(single.id, 'style'))}>
            <PaletteIcon size={14} /> 查找风格相似图
          </button>
        </>}
        {color && onFindColor && <button type="button" role="menuitem" className="fl-cm-item"
          onClick={() => invoke(() => onFindColor(color))}>
          <PaletteIcon size={14} /> 查找相似颜色
        </button>}
        {single && onFindSemanticSimilar && <button type="button" role="menuitem" className="fl-cm-item"
          onClick={() => invoke(() => onFindSemanticSimilar(single.id))}>
          <SparklesIcon size={14} /> 查找内容相似资产
        </button>}
        {onAiIndex && anchor.ids.size > 0 && <>
          <button type="button" role="menuitem" className="fl-cm-item"
            onClick={() => invoke(() => onAiIndex('light', [...anchor.ids]))}>
            <SparklesIcon size={14} /> AI 轻量识别打标
          </button>
          <button type="button" role="menuitem" className="fl-cm-item"
            onClick={() => invoke(() => onAiIndex('full', [...anchor.ids]))}>
            <SparklesIcon size={14} /> AI 深度精标
          </button>
        </>}
        {onCompare && anchor.ids.size >= 2 && anchor.ids.size <= 4 && <button type="button" role="menuitem" className="fl-cm-item"
          onClick={() => invoke(onCompare)}>
          <Columns2Icon size={14} /> 对比查看
        </button>}
        {onBatchRename && <button type="button" role="menuitem" className="fl-cm-item"
          onClick={() => invoke(onBatchRename)}>
          <PencilIcon size={14} /> 批量重命名
        </button>}
        <button type="button" role="menuitem" className="fl-cm-item" onClick={() => invoke(onInspect)}>
          <InfoIcon size={14} /> {anchor.ids.size > 1 ? '批量整理资产' : '资产详情'}
        </button>
        <button type="button" role="menuitem" className="fl-cm-item is-danger" onClick={() => invoke(onRemove)}>
          <TrashIcon size={14} /> 从资产库移除…
        </button>
      </>}
    />
  );
}
