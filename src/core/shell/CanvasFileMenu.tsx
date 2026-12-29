import type { ReactNode } from 'react';
import type { fileRequest } from './canvasFileRequest';
import { getFileExtension, mediaCategoryOf } from '../file-browser';
import { FileContextMenu } from '../file-tools/FileContextMenu';
import { useFileOperations } from '../file-tools/useFileOperations';
import type { OpenContextMenuState } from '../services/ui.service';
import type { ContextMenuProps } from './ContextMenu';
import { getParentPath, getPathBaseName } from './projectStore';

export function CanvasFileMenu({
  kernel,
  onOpenBrowsePath,
  onPromoteToProject,
  target,
  menu,
  header,
  viewActions,
}: ContextMenuProps & {
  target: NonNullable<ReturnType<typeof fileRequest>>;
  menu: OpenContextMenuState;
  header?: ReactNode;
  viewActions?: ReactNode;
}) {
  const ops = useFileOperations();
  const { request, readOnly, protectTarget } = target;
  const single = request.items.length === 1 ? request.items[0] : undefined;
  const close = () => {
    if (kernel.ui.getSnapshot().contextMenu === menu) kernel.ui.closeContextMenu();
  };
  const openLocation = (path: string) => {
    const parent = getParentPath(path);
    if (onOpenBrowsePath && parent) onOpenBrowsePath(parent);
    else ops.handleRevealPath(path);
  };
  const newFile = (path: string) => {
    ops.bumpRefresh();
    ops.rename({
      id: path,
      name: getPathBaseName(path),
      path,
      isDir: false,
      ext: getFileExtension(path),
      category: mediaCategoryOf(getFileExtension(path)),
      mtimeMs: 0,
      size: 0,
    });
  };
  return (
    <FileContextMenu
      surface="canvas"
      kernel={kernel}
      request={request}
      isDualMode={false}
      header={
        header ?? (
          <div className="fl-cm-selection-banner">
            {single?.name ?? (request.items.length ? '文件选择' : request.currentPath)}
          </div>
        )
      }
      viewActions={viewActions}
      readOnly={readOnly}
      protectTarget={protectTarget}
      clipboard={ops.clipboard}
      onClose={close}
      onRefresh={ops.bumpRefresh}
      onNavigate={(path) =>
        onOpenBrowsePath ? onOpenBrowsePath(path) : ops.handleRevealPath(path)
      }
      onAddTab={onOpenBrowsePath ? (path) => onOpenBrowsePath(path, true) : undefined}
      onPromoteToProject={onPromoteToProject}
      onOpenItem={ops.handleOpenItem}
      onQuickLook={ops.handleQuickLook}
      onRenameStart={ops.rename}
      onCopyItems={ops.handleCopyItems}
      onCutItems={ops.handleCutItems}
      onPaste={ops.handlePaste}
      onCreateFolder={ops.createFolder}
      onDeleteItems={ops.handleDeleteItems}
      onRevealPath={ops.handleRevealPath}
      onOpenLocation={openLocation}
      onNewFileCreated={newFile}
    />
  );
}
