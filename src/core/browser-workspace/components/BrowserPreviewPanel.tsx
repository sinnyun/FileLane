import { ArchiveIcon, ArrowRightIcon, ExternalLinkIcon, EyeIcon, FolderKanbanIcon, FolderOpenIcon, PencilIcon, ScissorsIcon, TrashIcon, CopyIcon } from '@shared/icons';
import { WorkspaceOutlet } from '@core/shell/WorkspaceScope';
import { MiddleEllipsis } from '@shared/MiddleEllipsis';
import { mediaPreview, showMetadata } from '../../services/filePreferences';
import { memo, useRef, useSyncExternalStore } from 'react';
import { canDragToWindows, dragPaths } from '../../file-tools/nativeDrag';
import { addToShelf } from '../../file-tools/shelf';
import { useBrowserDrag } from '../../file-browser/components/useBrowserDrag';
import { collectReferenceItems } from '../../file-tools/collectionDrop';
import type { Context } from 'cordis';
import {
  CATEGORY_LABELS,
  FileBrowserThumb,
  formatFileDate,
  formatFileSize,
  getPathLeaf,
  type FileBrowserItem,
} from '../../file-browser';
import type { BridgeService } from '../../services/bridge.service';
import { fileExtensionOf } from '../../services/assetMedia.service';
import { FileInspectorOutlet } from '../../file-tools/FileInspectorOutlet';

const noMediaSubscription = () => () => {};
const noMediaVersion = () => 0;

export interface BrowserPreviewPanelProps {
  ctx: Context;
  bridge: BridgeService;
  currentPath: string;
  selectedItems: readonly FileBrowserItem[];
  folderSummary: { folders: number; files: number; totalBytes: number };
  matchedProject?: { name: string; rootPath: string } | null;
  isDualMode: boolean;
  onQuickLook: (item: FileBrowserItem) => void;
  onOpenItem: (item: FileBrowserItem) => void;
  onRevealPath: (path: string) => void;
  onCopyPath?: (path: string) => void;
  onRenameItem: (item: FileBrowserItem) => void;
  onDeleteItems: (items: readonly FileBrowserItem[]) => void;
  onCopyItems: (items: readonly FileBrowserItem[]) => void;
  onCutItems: (items: readonly FileBrowserItem[]) => void;
  onTransferToOpposite?: (items: readonly FileBrowserItem[], mode: 'copy' | 'move') => void;
  onPromoteToProject?: (path: string) => void;
}

export const BrowserPreviewPanel = memo(function BrowserPreviewPanel({
  ctx,
  bridge,
  currentPath,
  selectedItems,
  folderSummary,
  matchedProject,
  isDualMode,
  onQuickLook,
  onOpenItem,
  onRevealPath,
  onCopyPath,
  onRenameItem,
  onDeleteItems,
  onCopyItems,
  onCutItems,
  onTransferToOpposite,
  onPromoteToProject,
}: BrowserPreviewPanelProps) {
  const [media] = mediaPreview.useValue();
  const [metadata] = showMetadata.useValue();
  const pane = useRef<HTMLElement | null>(null);
  const native = canDragToWindows(bridge);
  const startDrag = useBrowserDrag(pane, currentPath, undefined,
    native ? items => dragPaths(ctx, items.map(it => it.path)) : undefined,
    (target,chosen) => collectReferenceItems(ctx,target,chosen,'browse'),
  );
  const single = selectedItems.length === 1 ? selectedItems[0]! : null;
  const assetMedia = ctx.assetMedia;
  useSyncExternalStore(assetMedia?.subscribe ?? noMediaSubscription, assetMedia?.getFileMediaVersion ?? noMediaVersion);
  // A waveform/format provider may still be opened explicitly. Never replace the
  // existing audio/video player's playback controls with a static PNG preview.
  const extensionPreview = single && single.category !== 'audio' && single.category !== 'video' &&
    !single.isDir && !single.offline && !single.blob && single.path
    ? assetMedia?.resolveFilePreview(single.ext || fileExtensionOf(single.path)) : null;
  const defaultPreview = single && (single.category === 'video' ? (
    <video controls preload="metadata" src={bridge.toAssetUrl(single.path)} className="fl-bw-preview-thumb" />
  ) : single.category === 'audio' ? (
    <audio controls preload="metadata" src={bridge.toAssetUrl(single.path)} style={{ width: '100%' }} />
  ) : (
    <FileBrowserThumb ctx={ctx} bridge={bridge} item={single} className="fl-bw-preview-thumb" />
  ));

  return (
    <aside ref={pane} className="fl-bw-preview" aria-label="预览与属性">
      <div className="fl-bw-preview-header">
        <strong>预览</strong>
        {native && selectedItems.length > 0 && (
          <button type="button" className="fl-bw-btn" title="拖到其他程序，保留原文件"
            onPointerDown={event => startDrag(event, () => [...selectedItems])}>
            <ExternalLinkIcon size={14} aria-hidden="true" /> 拖出原文件
          </button>
        )}
      </div>

      <div className="fl-bw-preview-body">
        {single ? (
          <>
            {media && <div className="fl-bw-preview-media"
              onDragStart={event => { if (native) event.preventDefault(); }}
              onPointerDown={event => {
                if (single.category !== 'video' && single.category !== 'audio') {
                  startDrag(event, () => [single]);
                }
              }}>
              {extensionPreview ? extensionPreview.preview({
                path: single.path, title: single.name, revision: single.mtimeMs ?? 0,
                maxSize: 512, className: 'fl-bw-preview-thumb', fallback: defaultPreview,
              }) : defaultPreview}
            </div>}
            <h4 className="fl-bw-preview-name" title={single.name}>
              <MiddleEllipsis text={single.name}/>
            </h4>
            {metadata && <dl className="fl-bw-preview-meta">
              <dt>类型</dt>
              <dd>
                {single.isDir
                  ? '文件夹'
                  : single.ext
                    ? `${single.ext.toUpperCase()} (${CATEGORY_LABELS[single.category]})`
                    : CATEGORY_LABELS[single.category]}
              </dd>
              {!single.isDir ? (
                <>
                  <dt>大小</dt>
                  <dd>{formatFileSize(single.size)}</dd>
                </>
              ) : null}
              {single.mtimeMs > 0 ? (
                <>
                  <dt>修改时间</dt>
                  <dd>{formatFileDate(single.mtimeMs)}</dd>
                </>
              ) : null}
              <dt>路径</dt>
              <dd className="fl-bw-preview-path fl-bw-preview-path-row" title={single.path}>
                <MiddleEllipsis text={single.path} title={single.path} />
                {onCopyPath ? (
                  <button
                    type="button"
                    className="fl-bw-icon-btn"
                    aria-label="复制路径"
                    title="复制完整路径"
                    onClick={() => onCopyPath(single.path)}
                  >
                    <CopyIcon size={12} />
                  </button>
                ) : null}
              </dd>
            </dl>}
            {!single.isDir && !single.offline && !single.blob && <FileInspectorOutlet ctx={ctx}
              path={single.path} revision={single.mtimeMs} />}
          </>
        ) : selectedItems.length > 1 ? (
          <>
            <h4>已选 {selectedItems.length} 项</h4>
            <p className="fl-bw-tree-hint">
              总大小：
              {formatFileSize(
                selectedItems.reduce((acc, it) => acc + (it.isDir ? 0 : it.size), 0),
              )}
            </p>
          </>
        ) : (
          <>
            <h4 className="fl-bw-preview-name">{currentPath ? <MiddleEllipsis text={getPathLeaf(currentPath)} title={currentPath}/> : "浏览工作空间"}</h4>
            {currentPath ? (
              <>
                <dl className="fl-bw-preview-meta">
                  <dt>文件夹</dt>
                  <dd>{folderSummary.folders} 个</dd>
                  <dt>文件</dt>
                  <dd>{folderSummary.files} 个</dd>
                  <dt>文件总大小</dt>
                  <dd>{formatFileSize(folderSummary.totalBytes)}</dd>
                  <dt>路径</dt>
                  <dd className="fl-bw-preview-path fl-bw-preview-path-row" title={currentPath}>
                    <MiddleEllipsis text={currentPath} title={currentPath} />
                    {onCopyPath ? (
                      <button
                        type="button"
                        className="fl-bw-icon-btn"
                        aria-label="复制目录路径"
                        title="复制当前目录路径"
                        onClick={() => onCopyPath(currentPath)}
                      >
                        <CopyIcon size={12} />
                      </button>
                    ) : null}
                  </dd>
                </dl>
              </>
            ) : (
              <p className="fl-bw-tree-hint">在左侧选择驱动器或文件夹开始浏览。</p>
            )}
          </>
        )}
        <WorkspaceOutlet region="right" />
      </div>
      {(selectedItems.length > 0 || currentPath) ? (
        <div className="fl-bw-preview-actions" role="group" aria-label="文件操作">
          {selectedItems.length > 0 ? (
            <>
              {single ? (
                <>
                  {!single.isDir ? (
                    <>
                      <button type="button" className="is-primary" onClick={() => onQuickLook(single)}>
                        <EyeIcon size={14} aria-hidden="true" /> 快速预览
                      </button>
                      <button type="button" onClick={() => onOpenItem(single)}>
                        <ArrowRightIcon size={14} aria-hidden="true" /> 默认打开
                      </button>
                    </>
                  ) : null}
                  <button type="button" onClick={() => onRevealPath(single.path)}>
                    <FolderOpenIcon size={14} aria-hidden="true" /> 系统定位
                  </button>
                  <button type="button" onClick={() => onRenameItem(single)}>
                    <PencilIcon size={14} aria-hidden="true" /> 重命名
                  </button>
                </>
              ) : null}
              <button type="button" onClick={() => onCopyItems(selectedItems)}>
                <CopyIcon size={14} aria-hidden="true" /> 复制
              </button>
              <button type="button" onClick={() => onCutItems(selectedItems)}>
                <ScissorsIcon size={14} aria-hidden="true" /> 剪切
              </button>
              <button
                type="button"
                onClick={() =>
                  addToShelf(
                    selectedItems.map((it) => ({
                      path: it.path,
                      name: it.name,
                      isDir: it.isDir,
                      source: 'browse' as const,
                    })),
                  )
                }
              >
                <ArchiveIcon size={14} aria-hidden="true" /> 加入收集篮
              </button>
              {isDualMode && onTransferToOpposite ? (
                <>
                  <button type="button" onClick={() => onTransferToOpposite(selectedItems, 'copy')}>
                    <CopyIcon size={14} aria-hidden="true" /> 复制到对侧
                  </button>
                  <button type="button" onClick={() => onTransferToOpposite(selectedItems, 'move')}>
                    <ArrowRightIcon size={14} aria-hidden="true" /> 移动到对侧
                  </button>
                </>
              ) : null}
              {single?.isDir && onPromoteToProject ? (
                <button type="button" onClick={() => onPromoteToProject(single.path)}>
                  <FolderKanbanIcon size={14} aria-hidden="true" /> 设为项目
                </button>
              ) : null}
              <button type="button" className="is-danger" onClick={() => onDeleteItems(selectedItems)}>
                <TrashIcon size={14} aria-hidden="true" /> {single ? '删除' : '批量删除'}
              </button>
            </>
          ) : (
            <>
              {matchedProject && onPromoteToProject ? (
                <button
                  type="button"
                  className="is-primary"
                  onClick={() => onPromoteToProject(matchedProject.rootPath)}
                >
                  <FolderKanbanIcon size={14} aria-hidden="true" /> 在项目画布中打开
                </button>
              ) : onPromoteToProject ? (
                <button type="button" onClick={() => onPromoteToProject(currentPath)}>
                  <FolderKanbanIcon size={14} aria-hidden="true" /> 设为项目
                </button>
              ) : null}
              <button type="button" onClick={() => onRevealPath(currentPath)}>
                <FolderOpenIcon size={14} aria-hidden="true" /> 在资源管理器中打开
              </button>
            </>
          )}
        </div>
      ) : null}
    </aside>
  );
});
