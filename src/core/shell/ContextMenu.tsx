import { useEffect, useRef, useSyncExternalStore } from 'react';
import type { FrontendKernel } from '../kernel/kernel';

export interface ContextMenuProps {
  kernel: FrontendKernel;
}

const MENU_WIDTH = 220;
const MENU_ITEM_HEIGHT = 30;
const MENU_VERTICAL_PADDING = 16;

function clampPosition(
  x: number,
  y: number,
  itemCount: number,
): { left: number; top: number } {
  if (typeof window === 'undefined' || window.innerWidth <= 0 || window.innerHeight <= 0) {
    return { left: x, top: y };
  }
  const maxLeft = Math.max(0, window.innerWidth - MENU_WIDTH);
  const maxTop = Math.max(
    0,
    window.innerHeight - itemCount * MENU_ITEM_HEIGHT - MENU_VERTICAL_PADDING,
  );
  return {
    left: Math.max(0, Math.min(x, maxLeft)),
    top: Math.max(0, Math.min(y, maxTop)),
  };
}

export function ContextMenu({ kernel }: ContextMenuProps) {
  const uiSnapshot = useSyncExternalStore(
    (listener) => kernel.ui.subscribe(listener),
    () => kernel.ui.getSnapshot(),
  );
  const contextMenu = uiSnapshot.contextMenu;
  const items = uiSnapshot.contextMenuItems;
  const isOpen = contextMenu !== null && items.length > 0;
  const visibleItems = contextMenu
    ? contextMenu.targetIds.length === 0
      ? items.filter(
          (item) =>
            item.id !== 'flow-assist-duplicate' &&
            item.id !== 'flow-assist-delete' &&
            item.id !== 'folder-container-toggle-collapse' &&
            item.id !== 'lattice-toggle-lock',
        )
      : items
    : [];
  const menuRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!isOpen) {
      return;
    }
    const close = () => {
      kernel.ui.closeContextMenu();
    };
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        close();
      }
    };
    const handleOutsidePointer = (event: Event) => {
      if (event.target instanceof Node && menuRef.current?.contains(event.target)) {
        return;
      }
      close();
    };
    window.addEventListener('keydown', handleKeyDown);
    window.addEventListener('pointerdown', handleOutsidePointer);
    window.addEventListener('mousedown', handleOutsidePointer);
    window.addEventListener('blur', close);
    return () => {
      window.removeEventListener('keydown', handleKeyDown);
      window.removeEventListener('pointerdown', handleOutsidePointer);
      window.removeEventListener('mousedown', handleOutsidePointer);
      window.removeEventListener('blur', close);
    };
  }, [isOpen, kernel]);

  if (!contextMenu || visibleItems.length === 0) {
    return null;
  }

  const { left, top } = clampPosition(contextMenu.x, contextMenu.y, visibleItems.length);

  return (
    <div
      ref={menuRef}
      className="fl-context-menu"
      role="menu"
      aria-label="画布右键菜单"
      style={{ left: `${left}px`, top: `${top}px` }}
      onContextMenu={(event) => {
        event.preventDefault();
      }}
    >
      {visibleItems.map((item) => (
        <button
          key={item.id}
          type="button"
          role="menuitem"
          className={
            item.danger
              ? 'fl-context-menu-item fl-context-menu-item--danger'
              : 'fl-context-menu-item'
          }
          onMouseDown={(event) => {
            event.preventDefault();
          }}
          onClick={() => {
            item.onSelect(contextMenu.targetIds);
            kernel.ui.closeContextMenu();
          }}
        >
          <span>{item.label}</span>
          {item.hint && <span className="fl-context-menu-hint">{item.hint}</span>}
        </button>
      ))}
    </div>
  );
}
