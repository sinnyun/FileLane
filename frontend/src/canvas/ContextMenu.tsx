import { useEffect, useRef } from 'react';
import {
  CopyIcon,
  EditIcon,
  ExternalIcon,
  EyeIcon,
  FolderOpenIcon,
  FolderPlusIcon,
  MoveIcon,
  RefreshIcon,
  TrashIcon,
} from '../components/icons';
import type { ContextMenuState } from './types';

interface ContextMenuProps {
  menu: ContextMenuState;
  onClose: () => void;
  onExpandOrPreview: () => void;
  onSetAsRoot: () => void;
  onNewFolder: () => void;
  onRefresh: () => void;
  onRename: () => void;
  onMove: () => void;
  onDelete: () => void;
  onCopyPath: () => void;
  onOpenExternal: () => void;
}

export function ContextMenu({
  menu,
  onClose,
  onExpandOrPreview,
  onSetAsRoot,
  onNewFolder,
  onRefresh,
  onRename,
  onMove,
  onDelete,
  onCopyPath,
  onOpenExternal,
}: ContextMenuProps) {
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    function handleOutside(event: MouseEvent) {
      if (ref.current && !ref.current.contains(event.target as Node)) {
        onClose();
      }
    }
    function handleEscape(event: KeyboardEvent) {
      if (event.key === 'Escape') {
        onClose();
      }
    }
    document.addEventListener('mousedown', handleOutside);
    document.addEventListener('keydown', handleEscape);
    return () => {
      document.removeEventListener('mousedown', handleOutside);
      document.removeEventListener('keydown', handleEscape);
    };
  }, [onClose]);

  const left = Math.min(menu.x, window.innerWidth - 220);
  const top = Math.min(menu.y, window.innerHeight - 280);
  const isDir = menu.kind === 'folder' || menu.entry?.kind === 'dir';

  return (
    <div
      ref={ref}
      className="fl-context-menu"
      style={{ left, top }}
      role="menu"
      aria-label="节点操作菜单"
    >
      {menu.kind === 'entry' && menu.entry && (
        <button
          type="button"
          className="fl-context-item"
          role="menuitem"
          onClick={() => {
            onExpandOrPreview();
            onClose();
          }}
        >
          {isDir ? <FolderOpenIcon size={14} /> : <EyeIcon size={14} />}
          <span>{isDir ? '在右侧展开节点' : '在右侧预览文件'}</span>
        </button>
      )}

      {isDir && (
        <button
          type="button"
          className="fl-context-item"
          role="menuitem"
          onClick={() => {
            onSetAsRoot();
            onClose();
          }}
        >
          <FolderOpenIcon size={14} />
          <span>设为画布根目录</span>
        </button>
      )}

      {isDir && (
        <button
          type="button"
          className="fl-context-item"
          role="menuitem"
          onClick={() => {
            onNewFolder();
            onClose();
          }}
        >
          <FolderPlusIcon size={14} />
          <span>新建子文件夹</span>
        </button>
      )}

      {menu.kind === 'folder' && (
        <button
          type="button"
          className="fl-context-item"
          role="menuitem"
          onClick={() => {
            onRefresh();
            onClose();
          }}
        >
          <RefreshIcon size={14} />
          <span>刷新此节点</span>
        </button>
      )}

      <div className="fl-context-sep" />

      <button
        type="button"
        className="fl-context-item"
        role="menuitem"
        onClick={() => {
          onCopyPath();
          onClose();
        }}
      >
        <CopyIcon size={14} />
        <span>复制路径</span>
      </button>

      <button
        type="button"
        className="fl-context-item"
        role="menuitem"
        onClick={() => {
          onOpenExternal();
          onClose();
        }}
      >
        <ExternalIcon size={14} />
        <span>在系统应用中打开</span>
      </button>

      {menu.kind === 'entry' && menu.entry && (
        <>
          <div className="fl-context-sep" />
          <button
            type="button"
            className="fl-context-item"
            role="menuitem"
            onClick={() => {
              onRename();
              onClose();
            }}
          >
            <EditIcon size={14} />
            <span>重命名</span>
          </button>
          <button
            type="button"
            className="fl-context-item"
            role="menuitem"
            onClick={() => {
              onMove();
              onClose();
            }}
          >
            <MoveIcon size={14} />
            <span>移动到…</span>
          </button>
          <button
            type="button"
            className="fl-context-item is-danger"
            role="menuitem"
            onClick={() => {
              onDelete();
              onClose();
            }}
          >
            <TrashIcon size={14} />
            <span>删除</span>
          </button>
        </>
      )}
    </div>
  );
}
