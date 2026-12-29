import { WorkspaceOutlet } from '@core/shell/WorkspaceScope';
import { MiddleEllipsis } from '@shared/MiddleEllipsis';
import { mediaPreview, showMetadata } from '../../services/filePreferences';
import { memo, useRef } from 'react';
import { canDragToWindows, dragPaths } from '../../file-tools/nativeDrag';
import { useBrowserDrag } from '../../file-browser/components/useBrowserDrag';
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

export interface BrowserPreviewPanelProps {
  ctx: Context;
  bridge: BridgeService;
  currentPath: string;
  selectedItems: readonly FileBrowserItem[];
  folderSummary: { folders: number; files: number; totalBytes: number };
  isDualMode: boolean;
  onQuickLook: (item: FileBrowserItem) => void;
  onOpenItem: (item: FileBrowserItem) => void;
  onRevealPath: (path: string) => void;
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
  isDualMode,
  onQuickLook,
  onOpenItem,
  onRevealPath,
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
  );
  const single = selectedItems.length === 1 ? selectedItems[0]! : null;

  return (
    <aside ref={pane} className="fl-bw-preview" aria-label="预览与属性">
      <div className="fl-bw-preview-header">
        <strong>预览</strong>
        {native && selectedItems.length > 0 && (
          <button type="button" className="fl-bw-btn" title="拖到其他程序，保留原文件"
            onPointerDown={event => startDrag(event, () => [...selectedItems])}>
            拖出原文件
          </button>
        )}
      </div>

      {single ? (
        <div className="fl-bw-preview-body">
          {media && <div className="fl-bw-preview-media"
            onDragStart={event => { if (native) event.preventDefault(); }}
            onPointerDown={event => startDrag(event, () => [single])}>
            <FileBrowserThumb ctx={ctx} bridge={bridge} item={single} className="fl-bw-preview-thumb" />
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
            <dd className="fl-bw-preview-path" title={single.path}>
              {single.path}
            </dd>
          </dl>}

          <div className="fl-bw-preview-actions">
            {!single.isDir ? (
              <>
                <button type="button" onClick={() => onQuickLook(single)}>
                  快速预览
                </button>
                <button type="button" onClick={() => onOpenItem(single)}>
                  默认打开
                </button>
              </>
            ) : null}
            <button type="button" onClick={() => onRevealPath(single.path)}>
              系统定位
            </button>
            <button type="button" onClick={() => onRenameItem(single)}>
              重命名
            </button>
            <button type="button" onClick={() => onCopyItems([single])}>
              复制
            </button>
            <button type="button" onClick={() => onCutItems([single])}>
              剪切
            </button>
            {isDualMode && onTransferToOpposite ? (
              <>
                <button type="button" onClick={() => onTransferToOpposite([single], 'copy')}>
                  复制到对侧
                </button>
                <button type="button" onClick={() => onTransferToOpposite([single], 'move')}>
                  移动到对侧
                </button>
              </>
            ) : null}
            {single.isDir && onPromoteToProject ? (
              <button type="button" onClick={() => onPromoteToProject(single.path)}>
                设为项目
              </button>
            ) : null}
            <button type="button" className="is-danger" onClick={() => onDeleteItems([single])}>
              删除
            </button>
          </div>
        </div>
      ) : selectedItems.length > 1 ? (
        <div className="fl-bw-preview-body">
          <h4>已选 {selectedItems.length} 项</h4>
          <p className="fl-bw-tree-hint">
            总大小：
            {formatFileSize(
              selectedItems.reduce((acc, it) => acc + (it.isDir ? 0 : it.size), 0),
            )}
          </p>
          <div className="fl-bw-preview-actions">
            <button type="button" onClick={() => onCopyItems(selectedItems)}>
              复制
            </button>
            <button type="button" onClick={() => onCutItems(selectedItems)}>
              剪切
            </button>
            {isDualMode && onTransferToOpposite ? (
              <>
                <button type="button" onClick={() => onTransferToOpposite(selectedItems, 'copy')}>
                  复制到对侧
                </button>
                <button type="button" onClick={() => onTransferToOpposite(selectedItems, 'move')}>
                  移动到对侧
                </button>
              </>
            ) : null}
            <button type="button" className="is-danger" onClick={() => onDeleteItems(selectedItems)}>
              批量删除
            </button>
          </div>
        </div>
      ) : (
        <div className="fl-bw-preview-body">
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
                <dd className="fl-bw-preview-path" title={currentPath}>
                  {currentPath}
                </dd>
              </dl>
              <div className="fl-bw-preview-actions">
                <button type="button" onClick={() => onRevealPath(currentPath)}>
                  在资源管理器中打开
                </button>
                {onPromoteToProject ? (
                  <button type="button" onClick={() => onPromoteToProject(currentPath)}>
                    设为项目
                  </button>
                ) : null}
              </div>
            </>
          ) : (
            <p className="fl-bw-tree-hint">在左侧选择驱动器或文件夹开始浏览。</p>
          )}
        </div>
      )}
    <WorkspaceOutlet region="right" /></aside>
  );
});
