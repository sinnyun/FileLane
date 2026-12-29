import { CheckIcon } from '@shared/icons';
import { fileRequest } from './canvasFileRequest';
import { CanvasFileMenu } from './CanvasFileMenu';
import { FileOperationsScope } from '../file-tools/FileOperations';
import { useEffect, useMemo, useRef, useSyncExternalStore } from 'react';
import type { CanvasItem, CanvasItemKind, CanvasRelation } from '@shared/domain';
import type { FrontendKernel } from '../kernel/kernel';
import type {
  ContextMenuContext,
  ContextMenuItemSlot,
  ContextMenuScope,
} from '../services/ui.service';

export interface ContextMenuProps {
  kernel: FrontendKernel;
  onOpenBrowsePath?: (path: string, newTab?: boolean) => void;
  onPromoteToProject?: (path: string) => void;
}

const MENU_WIDTH = 248;
const MENU_ITEM_HEIGHT = 30;
const MENU_SEPARATOR_HEIGHT = 9;
const MENU_HEADER_HEIGHT = 30;
const MENU_VERTICAL_PADDING = 16;

const KIND_LABELS: Record<CanvasItemKind, string> = {
  image: '图片',
  file: '文件',
  folder: '文件夹',
  archive: '压缩包',
  group: '分组',
  note: '笔记',
};

const RELATION_KIND_LABELS: Record<CanvasRelation['kind'], string> = {
  link: '关联',
  reference: '引用',
  contains: '包含',
  derived: '衍生',
};

const DEFAULT_SCOPES: readonly ContextMenuScope[] = ['canvas', 'node'];

interface ResolvedMenuItem {
  slot: ContextMenuItemSlot;
  label: string;
  hint: string | undefined;
  disabled: boolean;
  checked: boolean;
  group: string;
  showSeparator: boolean;
}

function matchesScope(slot: ContextMenuItemSlot, targetKind: ContextMenuScope): boolean {
  const scope = slot.scope ?? DEFAULT_SCOPES;
  return Array.isArray(scope) ? scope.includes(targetKind) : scope === targetKind;
}

function resolveMenuHeader(
  menuCtx: ContextMenuContext,
  allItems: ReadonlyMap<string, CanvasItem>,
): {
  badge: string;
  title: string;
  locked: boolean;
} | null {
  if (menuCtx.targetKind === 'edge' && menuCtx.relation) {
    const sourceTitle = allItems.get(menuCtx.relation.sourceId)?.title ?? menuCtx.relation.sourceId;
    const targetTitle = allItems.get(menuCtx.relation.targetId)?.title ?? menuCtx.relation.targetId;
    return {
      badge: `连线·${RELATION_KIND_LABELS[menuCtx.relation.kind]}`,
      title: `${sourceTitle} → ${targetTitle}`,
      locked: false,
    };
  }
  if (menuCtx.targetIds.length === 0) {
    return null;
  }
  if (menuCtx.items.length === 1) {
    const item = menuCtx.items[0]!;
    return {
      badge: KIND_LABELS[item.kind],
      title: item.title,
      locked: item.metadata.locked === true,
    };
  }
  if (menuCtx.targetIds.length > 1) {
    const allLocked =
      menuCtx.items.length > 0 && menuCtx.items.every((item) => item.metadata.locked === true);
    return {
      badge: '多选',
      title: `已选中 ${menuCtx.targetIds.length} 个节点`,
      locked: allLocked,
    };
  }
  return null;
}

function clampPosition(
  x: number,
  y: number,
  resolvedItems: readonly ResolvedMenuItem[],
  hasHeader: boolean,
): { left: number; top: number } {
  if (typeof window === 'undefined' || window.innerWidth <= 0 || window.innerHeight <= 0) {
    return { left: x, top: y };
  }
  const separatorCount = resolvedItems.filter((item) => item.showSeparator).length;
  const estimatedHeight =
    MENU_VERTICAL_PADDING +
    (hasHeader ? MENU_HEADER_HEIGHT : 0) +
    resolvedItems.length * MENU_ITEM_HEIGHT +
    separatorCount * MENU_SEPARATOR_HEIGHT;
  const maxLeft = Math.max(0, window.innerWidth - MENU_WIDTH);
  const maxTop = Math.max(0, window.innerHeight - estimatedHeight);
  return {
    left: Math.max(0, Math.min(x, maxLeft)),
    top: Math.max(0, Math.min(y, maxTop)),
  };
}

export function ContextMenu(props: ContextMenuProps) {
  return (
    <FileOperationsScope kernel={props.kernel}>
      <MenuContent {...props} />
    </FileOperationsScope>
  );
}

function MenuContent(props: ContextMenuProps) {
  const { kernel } = props;
  const uiSnapshot = useSyncExternalStore(
    (listener) => kernel.ui.subscribe(listener),
    () => kernel.ui.getSnapshot(),
  );
  const canvasState = useSyncExternalStore(
    (listener) => kernel.state.subscribeNonViewport(listener),
    () => kernel.state.getNonViewportState(),
  );
  const contextMenu = uiSnapshot.contextMenu;
  const items = uiSnapshot.contextMenuItems;
  const menuRef = useRef<HTMLDivElement | null>(null);

  const baseContext = useMemo<ContextMenuContext>(() => {
    if (!contextMenu) {
      return {
        targetKind: 'canvas',
        targetIds: [],
        items: [],
        edgeId: null,
        relation: null,
        allItemCount: canvasState.items.size,
      };
    }
    const targetKind: ContextMenuScope =
      contextMenu.targetKind ??
      (contextMenu.edgeId ? 'edge' : contextMenu.targetIds.length > 0 ? 'node' : 'canvas');
    const resolved: CanvasItem[] = [];
    for (const id of contextMenu.targetIds) {
      const found = canvasState.items.get(id);
      if (found) {
        resolved.push(found);
      }
    }
    const edgeId = targetKind === 'edge' ? (contextMenu.edgeId ?? null) : null;
    const relation = edgeId ? (canvasState.relations.get(edgeId) ?? null) : null;
    return {
      targetKind,
      targetIds: contextMenu.targetIds,
      items: resolved,
      edgeId,
      relation,
      allItemCount: canvasState.items.size,
    };
  }, [canvasState.items, canvasState.relations, contextMenu]);

  const fileTarget = useMemo(() => {
    if (!contextMenu || baseContext.targetKind !== 'node') return null;
    const folder = contextMenu.folderTarget;
    if (folder && folder.epoch !== kernel.state.getDocumentEpoch()) return null;
    return fileRequest(
      contextMenu,
      baseContext.items,
      canvasState.rootPath,
      folder ? canvasState.items.get(folder.ownerId) : undefined,
    );
  }, [kernel, contextMenu, baseContext, canvasState.items, canvasState.rootPath]);
  const menuCtx = useMemo(
    () => ({ ...baseContext, hasFileMenu: !!fileTarget }),
    [baseContext, fileTarget],
  );

  const resolvedItems = useMemo<ResolvedMenuItem[]>(() => {
    if (!contextMenu || (contextMenu.folderTarget && !fileTarget)) {
      return [];
    }
    const slots = contextMenu.folderTarget ? (contextMenu.folderTarget.actions ?? []) : items;
    const visible = slots.filter(
      (slot) => matchesScope(slot, menuCtx.targetKind) && (slot.when ? slot.when(menuCtx) : true),
    );
    let prevGroup: string | null = null;
    return visible.map((slot) => {
      const group = slot.group ?? 'default';
      const showSeparator = prevGroup !== null && group !== prevGroup;
      prevGroup = group;
      return {
        slot,
        label: slot.resolveLabel ? slot.resolveLabel(menuCtx) : slot.label,
        hint: slot.resolveHint ? slot.resolveHint(menuCtx) : slot.hint,
        disabled: slot.isDisabled ? slot.isDisabled(menuCtx) : false,
        checked: slot.isChecked ? slot.isChecked(menuCtx) : false,
        group,
        showSeparator,
      };
    });
  }, [contextMenu, items, menuCtx, fileTarget]);

  const header = useMemo(
    () => resolveMenuHeader(menuCtx, canvasState.items),
    [canvasState.items, menuCtx],
  );
  const isOpen = contextMenu !== null && !fileTarget && resolvedItems.length > 0;
  useEffect(() => {
    if (contextMenu && !isOpen && !fileTarget) kernel.ui.closeContextMenu();
  }, [kernel, contextMenu, isOpen, fileTarget]);

  useEffect(() => {
    if (!isOpen) {
      return;
    }
    const close = () => {
      kernel.ui.closeContextMenu();
    };
    const moveFocus = (delta: 1 | -1 | 'first' | 'last') => {
      const container = menuRef.current;
      if (!container) {
        return;
      }
      const buttons = Array.from(
        container.querySelectorAll<HTMLButtonElement>('button[role="menuitem"]:not(:disabled)'),
      );
      if (buttons.length === 0) {
        return;
      }
      if (delta === 'first') {
        buttons[0]?.focus();
        return;
      }
      if (delta === 'last') {
        buttons[buttons.length - 1]?.focus();
        return;
      }
      const currentIdx = buttons.indexOf(document.activeElement as HTMLButtonElement);
      const nextIdx =
        currentIdx === -1
          ? delta === 1
            ? 0
            : buttons.length - 1
          : (currentIdx + delta + buttons.length) % buttons.length;
      buttons[nextIdx]?.focus();
    };
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        close();
      } else if (event.key === 'ArrowDown') {
        event.preventDefault();
        moveFocus(1);
      } else if (event.key === 'ArrowUp') {
        event.preventDefault();
        moveFocus(-1);
      } else if (event.key === 'Home') {
        event.preventDefault();
        moveFocus('first');
      } else if (event.key === 'End') {
        event.preventDefault();
        moveFocus('last');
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

  if (!contextMenu || (!fileTarget && resolvedItems.length === 0)) {
    return null;
  }

  const { left, top } = clampPosition(contextMenu.x, contextMenu.y, resolvedItems, header !== null);
  const hasAnyChecked = resolvedItems.some((item) => item.slot.isChecked !== undefined);

  const heading = header ? (
    <div className="fl-context-menu-header" role="presentation">
      <span className="fl-context-menu-badge">{header.badge}</span>
      <span className="fl-context-menu-title" title={header.title}>
        {header.title}
      </span>
      {header.locked ? (
        <span className="fl-context-menu-lock-tag" title="已锁定">
          已锁定
        </span>
      ) : null}
    </div>
  ) : null;
  const entries = resolvedItems.map(({ slot, label, hint, disabled, checked, showSeparator }) => (
    <div key={slot.id} className="fl-context-menu-entry">
      {showSeparator ? (
        <div
          className={fileTarget ? 'fl-cm-separator' : 'fl-context-menu-separator'}
          role="separator"
        />
      ) : null}
      <button
        type="button"
        role="menuitem"
        disabled={disabled}
        aria-disabled={disabled || undefined}
        aria-checked={slot.isChecked ? checked : undefined}
        className={[
          fileTarget ? 'fl-cm-item' : 'fl-context-menu-item',
          slot.danger ? (fileTarget ? 'is-danger' : 'fl-context-menu-item--danger') : '',
          disabled ? 'fl-context-menu-item--disabled' : '',
        ]
          .filter(Boolean)
          .join(' ')}
        onMouseDown={(event) => {
          event.preventDefault();
        }}
        onClick={() => {
          if (disabled) {
            return;
          }
          slot.onSelect(contextMenu.targetIds, menuCtx);
          kernel.ui.closeContextMenu();
        }}
      >
        <span className={fileTarget ? 'fl-cm-item-main' : 'fl-context-menu-item-main'}>
          {hasAnyChecked ? (
            <span className="fl-context-menu-check" aria-hidden="true">
              {checked ? <CheckIcon size={14} /> : ''}
            </span>
          ) : null}
          {slot.icon && <slot.icon size={14} />}
          <span>{label}</span>
        </span>
        {hint ? (
          <span className={fileTarget ? 'fl-cm-hint' : 'fl-context-menu-hint'}>{hint}</span>
        ) : null}
      </button>
    </div>
  ));
  if (fileTarget) {
    return (
      <CanvasFileMenu
        {...props}
        menu={contextMenu}
        target={fileTarget}
        header={heading}
        viewActions={
          entries.length ? (
            <>
              <div className="fl-cm-selection-banner">画布操作</div>
              {entries}
              <div className="fl-cm-separator" role="separator" />
              <div className="fl-cm-selection-banner">文件操作</div>
            </>
          ) : null
        }
      />
    );
  }
  return (
    <div
      ref={menuRef}
      className="fl-context-menu"
      role="menu"
      aria-label={header ? `${header.badge}右键菜单` : '画布右键菜单'}
      style={{ left: `${left}px`, top: `${top}px` }}
      onContextMenu={(event) => {
        event.preventDefault();
      }}
    >
      {heading}
      {entries}
    </div>
  );
}
