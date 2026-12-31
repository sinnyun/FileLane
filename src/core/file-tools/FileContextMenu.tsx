import { branchFile, Operations } from './useFileOperations';
import { ArchiveIcon, FileTextIcon, FolderInputIcon, SettingsIcon, ArrowRightIcon, CheckIcon, ChevronRightIcon, ClipboardIcon, Columns2Icon, CopyIcon, ExternalLinkIcon, EyeIcon, FolderKanbanIcon, FolderOpenIcon, FolderPlusIcon, InfoIcon, LayoutGridIcon, MoreHorizontalIcon, PencilIcon, PlusIcon, QuoteIcon, RotateCwIcon, ScissorsIcon, StarIcon, TrashIcon } from '@shared/icons';
import { menu, shortcuts } from '../services/filePreferences';
import { syncDisk } from './sync';
import { copyFilePaths } from './copyFilePaths';
import { addToShelf } from './shelf';
import { InteractiveFilePreviewAction } from './InteractiveFilePreviewAction';
import { ExtensionToolActions } from './ExtensionToolActions';
import './file-menu.css';
import { openClassicNativeMenu } from './nativeMenu';
import {
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { createPortal } from 'react-dom';
import {
  IPC_COMMANDS,
  type ShellMenuItem,
  type ShellMenuInvokeResponse,
  type ShellMenuTargetKind,
  type ShellOpenWithApp,
} from '@shared/protocol';
import { getFileStem, type FileBrowserClipboardState, type FileBrowserItem } from '../file-browser';
import type { FrontendKernel } from '../kernel/kernel';

export interface FileContextMenuRequest {
  classic?: boolean;
  /** View-only selection (offline, virtual or unresolved): never run disk or native actions. */
  fileActionsUnavailable?: string;
  refreshPaths?: readonly string[];
  x: number;
  y: number;
  screenX: number;
  screenY: number;
  targetKind: ShellMenuTargetKind;
  items: FileBrowserItem[];
  /** Original user-selection count before physical path deduplication. */
  selectionCount?:number;
  currentPath: string;
}

export interface FileContextMenuProps {
  kernel: FrontendKernel;
  request: FileContextMenuRequest | null;
  surface?: 'canvas' | 'browser' | 'archive';
  header?: ReactNode;
  viewActions?: ReactNode;
  readOnly?: boolean;
  protectTarget?: boolean;
  isDualMode: boolean;
  clipboard: FileBrowserClipboardState | null;
  onClose: () => void;
  onRefresh: () => void;
  onNavigate: (path: string) => void;
  onAddTab?: (path: string) => void;
  onOpenItem: (item: FileBrowserItem) => void;
  onQuickLook: (item: FileBrowserItem) => void;
  onRenameStart: (item: FileBrowserItem) => void;
  onCopyItems: (items: FileBrowserItem[]) => void;
  onCutItems: (items: FileBrowserItem[]) => void;
  onPaste: (targetDir: string) => void;
  onCreateFolder: (parentPath: string) => void;
  onDeleteItems: (items: FileBrowserItem[], permanent: boolean) => void;
  onRevealPath: (path: string) => void;
  onOpenLocation?: (targetPath: string) => void;
  onNewFileCreated?: (filePath: string) => void;
  onOpenInOpposite?: (path: string) => void;
  onTransferToOpposite?: (items: FileBrowserItem[], mode: 'copy' | 'move') => void;
  onPromoteToProject?: (path: string) => void;
  onToggleFavorite?: (path: string) => void;
  isFavoritePath?: boolean;
  onShellOutcome?: (res: ShellMenuInvokeResponse) => void;
}

type ShellLoadState =
  | { status: 'loading' }
  | {
      status: 'ready';
      sessionId: number | null;
      items: ShellMenuItem[];
      supported: boolean;
      reason?: string | null;
    }
  | { status: 'error'; message: string };

type OpenWithLoadState =
  | { status: 'idle' }
  | { status: 'loading' }
  | { status: 'ready'; ext: string | null; apps: ShellOpenWithApp[]; supported: boolean };

const APP_MENU_WIDTH = 272;
const SUBMENU_WIDTH = 256;
const SUBMENU_CLOSE_DELAY_MS = 110;
const EDGE_GAP = 8;

function MoreDotsIcon() {
  return (
    <MoreHorizontalIcon size={15} />
  );
}

function ShellIconView({ src, monochrome }: { src: string | null; monochrome: boolean }) {
  if (!src) {
    return <span className="fl-cm-icon-slot" aria-hidden="true"><MoreHorizontalIcon size={14} aria-hidden="true" /></span>;
  }
  if (monochrome) {
    return (
      <span
        className="fl-cm-icon-slot fl-cm-icon-mask"
        aria-hidden="true"
        style={{
          WebkitMaskImage: `url("${src}")`,
          maskImage: `url("${src}")`,
        }}
      />
    );
  }
  return (
    <span className="fl-cm-icon-slot" aria-hidden="true">
      <img src={src} alt="" className="fl-cm-shell-img" draggable={false} />
    </span>
  );
}

function patchDeferredItems(
  items: readonly ShellMenuItem[],
  deferredMap: ReadonlyMap<number, ShellMenuItem[]>,
): ShellMenuItem[] {
  return items.map((item) => {
    if (item.deferred !== null && deferredMap.has(item.deferred)) {
      return {
        ...item,
        deferred: null,
        children: deferredMap.get(item.deferred) ?? [],
      };
    }
    if (item.children.length > 0) {
      return {
        ...item,
        children: patchDeferredItems(item.children, deferredMap),
      };
    }
    return item;
  });
}

function hasAnyDeferred(items: readonly ShellMenuItem[]): boolean {
  return items.some(
    (item) => item.deferred !== null || (item.children.length > 0 && hasAnyDeferred(item.children)),
  );
}

function computeSubmenuPosition(
  anchorEl: HTMLElement | null,
  submenuEl: HTMLElement | null,
  fallbackWidth = SUBMENU_WIDTH,
): { left: number; top: number; maxHeight: number } {
  const vh = typeof window !== 'undefined' && window.innerHeight > 0 ? window.innerHeight : 768;
  const vw = typeof window !== 'undefined' && window.innerWidth > 0 ? window.innerWidth : 1280;
  const maxHeight = Math.max(120, vh - EDGE_GAP * 2);

  if (!anchorEl) {
    return { left: EDGE_GAP, top: EDGE_GAP, maxHeight };
  }

  const anchorRect = anchorEl.getBoundingClientRect();
  const measuredWidth = submenuEl?.offsetWidth || fallbackWidth;
  const measuredHeight = submenuEl?.offsetHeight || 220;

  // Prefer opening to the right, seamlessly overlapping by 2px so pointer never falls into a gap.
  let left = anchorRect.right - 2;
  if (left + measuredWidth > vw - EDGE_GAP) {
    const flipLeft = anchorRect.left - measuredWidth + 2;
    left = flipLeft >= EDGE_GAP ? flipLeft : Math.max(EDGE_GAP, vw - measuredWidth - EDGE_GAP);
  }

  let top = anchorRect.top - 5;
  if (top + measuredHeight > vh - EDGE_GAP) {
    top = Math.max(EDGE_GAP, vh - Math.min(measuredHeight, maxHeight) - EDGE_GAP);
  }
  top = Math.max(EDGE_GAP, top);

  return { left, top, maxHeight };
}

function clampRootPosition(
  x: number,
  y: number,
  menuEl: HTMLElement | null,
): { left: number; top: number; maxHeight: number } {
  const vw = typeof window !== 'undefined' && window.innerWidth > 0 ? window.innerWidth : 1280;
  const vh = typeof window !== 'undefined' && window.innerHeight > 0 ? window.innerHeight : 768;
  const maxHeight = Math.max(160, vh - EDGE_GAP * 2);
  const width = menuEl?.offsetWidth || APP_MENU_WIDTH;
  // Initial max-height may be smaller than the viewport. Measure the full
  // scroll content rather than the already-clipped box to avoid bottom overflow
  // when a long canvas menu (including plugin actions) expands.
  const naturalHeight = menuEl ? Math.max(menuEl.offsetHeight, menuEl.scrollHeight + menuEl.offsetHeight - menuEl.clientHeight) : 340;
  const height = Math.min(naturalHeight, maxHeight);
  return {
    left: Math.max(EDGE_GAP, Math.min(x, vw - width - EDGE_GAP)),
    top: Math.max(EDGE_GAP, Math.min(y, vh - height - EDGE_GAP)),
    maxHeight,
  };
}

interface NativeSubmenuPanelProps {
  items: ShellMenuItem[];
  anchorEl: HTMLElement | null;
  ariaLabel: string;
  depth?: number;
  loading?: boolean;
  emptyText?: string;
  footer?: ReactNode;
  onEnterPanel: () => void;
  onLeavePanel: () => void;
  onInvokeItem: (item: ShellMenuItem) => void;
  onRequestCloseSub?: () => void;
}

function NativeSubmenuPanel({
  items,
  anchorEl,
  ariaLabel,
  depth = 1,
  loading = false,
  emptyText = '没有额外的系统菜单项',
  footer,
  onEnterPanel,
  onLeavePanel,
  onInvokeItem,
}: NativeSubmenuPanelProps) {
  const panelRef = useRef<HTMLDivElement | null>(null);
  const [openIdx, setOpenIdx] = useState<number | null>(null);
  const [anchorNode, setAnchorNode] = useState<HTMLElement | null>(null);
  const closeTimerRef = useRef<number | null>(null);
  const [pos, setPos] = useState<{ left: number; top: number; maxHeight: number }>(() =>
    computeSubmenuPosition(anchorEl, null),
  );

  const clearCloseTimer = useCallback(() => {
    if (closeTimerRef.current !== null) {
      window.clearTimeout(closeTimerRef.current);
      closeTimerRef.current = null;
    }
  }, []);

  useEffect(() => () => clearCloseTimer(), [clearCloseTimer]);

  useLayoutEffect(() => {
    if (items.length || loading || panelRef.current)
      setPos(computeSubmenuPosition(anchorEl, panelRef.current));
  }, [anchorEl, items, loading]);

  const scheduleCloseChild = useCallback(() => {
    clearCloseTimer();
    closeTimerRef.current = window.setTimeout(() => {
      setOpenIdx(null);
      setAnchorNode(null);
    }, SUBMENU_CLOSE_DELAY_MS);
  }, [clearCloseTimer]);

  const panelNode = (
    <div
      ref={panelRef}
      className="fl-cm-panel fl-cm-submenu"
      role="menu"
      aria-label={ariaLabel}
      data-depth={depth}
      data-testid={depth === 1 ? 'shell-native-submenu' : `shell-native-submenu-${depth}`}
      style={{
        left: pos.left,
        top: pos.top,
        maxHeight: pos.maxHeight,
        zIndex: 1410 + depth * 2,
      }}
      onMouseDown={(e) => e.stopPropagation()}
      onMouseEnter={() => {
        clearCloseTimer();
        onEnterPanel();
      }}
      onMouseLeave={() => {
        scheduleCloseChild();
        onLeavePanel();
      }}
      onContextMenu={(e) => e.preventDefault()}
    >
      {loading ? (
        <div className="fl-cm-status-row" role="presentation">
          <span className="fl-cm-spinner" aria-hidden="true" />
          <span>正在加载系统原生菜单…</span>
        </div>
      ) : items.length === 0 ? (
        <div className="fl-cm-status-row fl-cm-status-muted" role="presentation">
          {emptyText}
        </div>
      ) : (
        items.map((item, idx) => {
          if (item.separator) {
            return <div key={`sep-${idx}`} className="fl-cm-separator" role="separator" />;
          }
          const isSub = item.children.length > 0 || item.deferred !== null;
          const isOpen = openIdx === idx;
          return (
            <div
              key={`${item.id}-${item.label}-${idx}`}
              className="fl-cm-row-wrap"
              onMouseEnter={(e) => {
                clearCloseTimer();
                if (isSub && depth < 4) {
                  setOpenIdx(idx);
                  setAnchorNode(e.currentTarget);
                } else {
                  setOpenIdx(null);
                  setAnchorNode(null);
                }
              }}
              onMouseLeave={() => {
                if (isSub) {
                  scheduleCloseChild();
                }
              }}
            >
              <button
                type="button"
                role="menuitem"
                aria-haspopup={isSub ? 'menu' : undefined}
                aria-expanded={isSub ? isOpen : undefined}
                aria-checked={item.checked ? true : undefined}
                disabled={!isSub && !item.enabled}
                className={['fl-cm-item', isOpen ? 'is-open' : '', item.checked ? 'is-checked' : '']
                  .filter(Boolean)
                  .join(' ')}
                onClick={() => {
                  if (isSub) {
                    setOpenIdx(idx);
                    return;
                  }
                  if (!item.enabled) return;
                  onInvokeItem(item);
                }}
              >
                <span className="fl-cm-item-main">
                  {item.checked ? (
                    <span className="fl-cm-icon-slot fl-cm-check-icon" aria-hidden="true">
                      <CheckIcon size={12} />
                    </span>
                  ) : (
                    <ShellIconView src={item.iconDataUrl} monochrome={item.iconMonochrome} />
                  )}
                  <span className="fl-cm-label">{item.label}</span>
                </span>
                {isSub ? (
                  <ChevronRightIcon size={12} className="fl-cm-chevron" />
                ) : item.hint ? (
                  <span className="fl-cm-hint">{item.hint}</span>
                ) : null}
              </button>

              {isSub && isOpen && depth < 4 ? (
                <NativeSubmenuPanel
                  items={item.children}
                  anchorEl={anchorNode}
                  ariaLabel={item.label}
                  depth={depth + 1}
                  loading={item.deferred !== null && item.children.length === 0}
                  onEnterPanel={() => {
                    clearCloseTimer();
                    onEnterPanel();
                  }}
                  onLeavePanel={() => {
                    scheduleCloseChild();
                    onLeavePanel();
                  }}
                  onInvokeItem={onInvokeItem}
                />
              ) : null}
            </div>
          );
        })
      )}

      {footer}
    </div>
  );

  return typeof document !== 'undefined' ? createPortal(panelNode, document.body) : panelNode;
}

export function FileContextMenu(props: FileContextMenuProps) {
  const request = props.request;
  if (!request) return null;
  const refreshFolders = () => {
    const paths = request.refreshPaths ?? [
      request.currentPath,
      ...request.items.filter((item) => item.isDir).map((item) => item.path),
    ];
    if (paths.some(Boolean)) syncDisk(props.kernel.state, [], paths.filter(Boolean));
  };
  const newFile = props.onNewFileCreated;
  const handlers = {
    ...props,
    onRefresh: () => {
      refreshFolders();
      props.onRefresh();
    },
    onNewFileCreated: newFile
      ? (path: string) => {
          refreshFolders();
          newFile(path);
        }
      : undefined,
  };
  const key = JSON.stringify([
    request.targetKind,
    request.x,
    request.y,
    request.currentPath,
    request.items.map((item) => item.path),
  ]);
  if (request.classic && !request.fileActionsUnavailable && !props.readOnly && !props.protectTarget) {
    return <ClassicFirst key={key} {...handlers} />;
  }
  return <MenuSession key={key} {...handlers} />;
}

function showClassic(props: FileContextMenuProps) {
  const {
    request,
    kernel,
    onRenameStart,
    onRefresh,
    onOpenLocation,
    onRevealPath,
    onCreateFolder,
    onNewFileCreated,
  } = props;
  if (!request) return Promise.resolve(false);
  const single =
    request.targetKind === 'items' && request.items.length === 1 ? request.items[0] : undefined;
  return openClassicNativeMenu(
    kernel,
    {
      targetKind: request.targetKind,
      paths: request.items.map((item) => item.path),
      dir: request.currentPath || null,
      screenX: request.screenX,
      screenY: request.screenY,
    },
    {
      onRename: single ? () => onRenameStart(single) : undefined,
      onOpenLocation: onOpenLocation ?? onRevealPath,
      onRefresh,
      onNewFileCreated,
      onCreateFolder: single?.isDir
        ? () => onCreateFolder(single.path)
        : request.currentPath
          ? () => onCreateFolder(request.currentPath)
          : undefined,
    },
  );
}

// Shift+right-click must not allocate a second shell session while the native one is active.
function ClassicFirst(props: FileContextMenuProps) {
  const [fallback, setFallback] = useState(false);
  const started = useRef(false);
  useEffect(() => {
    if (started.current) return;
    started.current = true;
    void showClassic(props).then((opened) => {
      if (opened) props.onClose();
      else setFallback(true);
    });
  }, [props]);
  return fallback ? <MenuSession {...props} /> : null;
}

function menuShortcut(event: KeyboardEvent) {
  if (shortcuts.rename.matches(event)) return 'rename';
  if (shortcuts.refresh.matches(event)) return 'refresh';
  if (shortcuts.create.matches(event)) return 'new-folder';
  if (shortcuts.preview.matches(event)) {
    if (event.target instanceof Element && event.target.closest('.fl-cm-panel')) return;
    return 'preview';
  }
  const key = event.key.toLowerCase();
  if (event.ctrlKey || event.metaKey) {
    if (key === 'c') return event.shiftKey ? 'copy-path' : event.altKey ? 'copy-quoted' : 'copy';

    if (event.altKey || event.shiftKey) return;
    if (key === 'x') return 'cut';
    if (key === 'v') return 'paste';
    return;
  }
  if (event.altKey) return key === 'enter' ? 'properties' : undefined;
  if (key === 'delete') return event.shiftKey ? 'permanent' : 'delete';
  if (key === 'enter') {
    if (event.target instanceof Element && event.target.closest('.fl-cm-panel')) return;
    return 'open';
  }
}

function MenuSession(props: FileContextMenuProps) {
  // Disk commands belong to the shared scope. Views contribute navigation and local actions.
  const operations = useContext(Operations);
  const onCreateFile = operations?.createFile;
  const onZipItems = operations?.handleZipItems;
  const onUnzipItem = operations?.handleUnzipItem;
  const onOpenTerminal = operations?.handleOpenTerminal;
  const onGroupIntoFolder = operations?.handleGroupIntoFolder;
  const onUnwrapFolder = operations?.handleUnwrapFolder;
  const onBrowseArchive = operations?.openArchivePreview;
  const {
    kernel,
    request,
    surface = 'browser',
    header,
    viewActions,
    readOnly = false,
    protectTarget = false,
    isDualMode,
    clipboard,
    onClose,
    onRefresh,
    onNavigate,
    onAddTab,
    onOpenItem,
    onQuickLook,
    onRenameStart,
    onCopyItems,
    onCutItems,
    onPaste,
    onCreateFolder,
    onDeleteItems,
    onRevealPath,
    onOpenLocation,
    onNewFileCreated,
    onOpenInOpposite,
    onTransferToOpposite,
    onPromoteToProject,
    onToggleFavorite,
    isFavoritePath,
    onShellOutcome,
  } = props;
  const rootRef = useRef<HTMLDivElement | null>(null);
  const [moreAnchor, setMoreAnchor] = useState<HTMLDivElement | null>(null);
  const [openWithAnchor, setOpenwithAnchor] = useState<HTMLDivElement | null>(null);

  const sessionIdRef = useRef<number | null>(null);
  const invokedRef = useRef(false);
  const subCloseTimerRef = useRef<number | null>(null);

  const [rootPos, setRootPos] = useState<{ left: number; top: number; maxHeight: number }>({
    left: request?.x ?? 0,
    top: request?.y ?? 0,
    maxHeight: 600,
  });
  const [activeSub, setActiveSub] = useState<'more' | 'openwith' | null>(null);
  const [shellState, setShellState] = useState<ShellLoadState>({ status: 'loading' });
  const [openWithState, setOpenWithState] = useState<OpenWithLoadState>({ status: 'loading' });
  const [systemHasClipboard, setSystemHasClipboard] = useState(false);

  const targetPaths = useMemo(() => (request ? request.items.map((it) => it.path) : []), [request]);

  const isSidebarOne = request?.targetKind === 'one';
  const isBackground =
    request?.targetKind === 'background' || (!isSidebarOne && targetPaths.length === 0);
  const effectiveTargetKind: ShellMenuTargetKind = isSidebarOne
    ? 'one'
    : isBackground
      ? 'background'
      : 'items';
  const singleItem = !isBackground && request?.items.length === 1 ? request.items[0]! : null;
  const singleDir = Boolean(singleItem?.isDir);
  const singleFile = Boolean(singleItem && !singleItem.isDir);
  const allFiles =
    !isBackground && !isSidebarOne && Boolean(request && request.items.every((it) => !it.isDir));
  const hasClipboard = Boolean(clipboard && clipboard.paths.length > 0) || systemHasClipboard;
  const pasteTargetDir = singleDir ? singleItem!.path : (request?.currentPath ?? '');

  const clearSubCloseTimer = useCallback(() => {
    if (subCloseTimerRef.current !== null) {
      window.clearTimeout(subCloseTimerRef.current);
      subCloseTimerRef.current = null;
    }
  }, []);

  const scheduleCloseSub = useCallback(() => {
    clearSubCloseTimer();
    subCloseTimerRef.current = window.setTimeout(() => {
      setActiveSub(null);
    }, SUBMENU_CLOSE_DELAY_MS);
  }, [clearSubCloseTimer]);

  const releaseActiveSession = useCallback(() => {
    const sid = sessionIdRef.current;
    sessionIdRef.current = null;
    if (sid !== null && !invokedRef.current) {
      void kernel.bridge
        .invoke(IPC_COMMANDS.SHELL_RELEASE_MENU, { sessionId: sid })
        .catch(() => {});
    }
  }, [kernel.bridge]);

  // Reposition when async menu contributions or viewport size change.
  useLayoutEffect(() => {
    if (!request) return;
    const reposition = () => {
      const next = clampRootPosition(request.x, request.y, rootRef.current);
      setRootPos(prev => prev.left === next.left && prev.top === next.top && prev.maxHeight === next.maxHeight ? prev : next);
    };
    reposition();
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(reposition);
    if (rootRef.current) observer?.observe(rootRef.current);
    window.addEventListener('resize', reposition);
    return () => { observer?.disconnect(); window.removeEventListener('resize', reposition); };
  }, [request]);

  // Kick off background native shell menu + Open With preloading the instant app panel opens.
  useEffect(() => {
    if (!request || request.fileActionsUnavailable) return;
    let cancelled = false;
    invokedRef.current = false;
    const paths = request.items.map((it) => it.path);
    const dir = request.currentPath || null;

    // Check Windows system clipboard so Paste enables even for files copied in Explorer.
    void kernel.bridge
      .invoke(IPC_COMMANDS.FS_CLIPBOARD_HAS_FILES, {})
      .then((res) => {
        if (!cancelled) {
          setSystemHasClipboard(Boolean(res.supported && res.hasFiles));
        }
      })
      .catch(() => {
        if (!cancelled) setSystemHasClipboard(false);
      });

    if (!readOnly && !protectTarget)
      void kernel.bridge
        .invoke(IPC_COMMANDS.SHELL_BUILD_MENU, {
          targetKind: effectiveTargetKind,
          paths,
          dir,
        })
        .then((res) => {
          if (cancelled) {
            if (res.sessionId !== null) {
              void kernel.bridge
                .invoke(IPC_COMMANDS.SHELL_RELEASE_MENU, { sessionId: res.sessionId })
                .catch(() => {});
            }
            return;
          }
          sessionIdRef.current = res.sessionId;
          setShellState({
            status: 'ready',
            sessionId: res.sessionId,
            items: res.items,
            supported: res.supported,
            reason: res.reason ?? null,
          });

          // Pre-fill any deferred native submenus (e.g. Send To / Cast to Device) in the background.
          if (res.sessionId !== null && hasAnyDeferred(res.items)) {
            const sid = res.sessionId;
            void kernel.bridge
              .invoke(IPC_COMMANDS.SHELL_FILL_DEFERRED, { sessionId: sid })
              .then((filled) => {
                if (cancelled || sessionIdRef.current !== sid || filled.submenus.length === 0)
                  return;
                const map = new Map<number, ShellMenuItem[]>();
                for (const sub of filled.submenus) {
                  map.set(sub.deferredId, sub.items);
                }
                setShellState((prev) => {
                  if (prev.status !== 'ready' || prev.sessionId !== sid) return prev;
                  return { ...prev, items: patchDeferredItems(prev.items, map) };
                });
              })
              .catch(() => {});
          }
        })
        .catch((err) => {
          if (cancelled) return;
          setShellState({
            status: 'error',
            message:
              err instanceof Error
                ? err.message
                : typeof err === 'string' && err.trim()
                  ? '加载系统菜单失败 · ' + err
                  : '加载系统菜单失败',
          });
        });

    if (allFiles && paths.length > 0) {
      void kernel.bridge
        .invoke(IPC_COMMANDS.SHELL_LIST_OPEN_WITH, { paths })
        .then((res) => {
          if (cancelled) return;
          setOpenWithState({
            status: 'ready',
            ext: res.ext,
            apps: res.apps,
            supported: res.supported,
          });
        })
        .catch(() => {
          if (cancelled) return;
          setOpenWithState({ status: 'ready', ext: null, apps: [], supported: false });
        });
    }

    return () => {
      cancelled = true;
      clearSubCloseTimer();
      releaseActiveSession();
    };
  }, [
    request,
    kernel.bridge,
    effectiveTargetKind,
    allFiles,
    readOnly,
    protectTarget,
    clearSubCloseTimer,
    releaseActiveSession,
  ]);

  // Dismiss on outside click, wheel outside menu, window resize/blur, or Escape; support Arrow navigation into submenus.
  useEffect(() => {
    if (!request) return;
    const handlePointerDown = (e: Event) => {
      const target = e.target;
      if (target instanceof Node) {
        if (rootRef.current?.contains(target)) return;
        if (target instanceof Element && target.closest('.fl-cm-submenu')) return;
      }
      onClose();
    };
    const handleWheel = (e: WheelEvent) => {
      const target = e.target;
      if (target instanceof Node) {
        if (rootRef.current?.contains(target)) return;
        if (target instanceof Element && target.closest('.fl-cm-submenu')) return;
      }
      onClose();
    };
    const restoreParentTriggerFocus = (sub: 'more' | 'openwith') => {
      const anchor = sub === 'more' ? moreAnchor : openWithAnchor;
      anchor?.querySelector<HTMLButtonElement>('button[role="menuitem"]')?.focus();
    };
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.isComposing) return;
      // Shortcuts in an open file menu must act on the menu target, even if the
      // browser selection or canvas selection underneath it is different.
      const command = menuShortcut(e);
      if (
        command &&
        (surface !== 'browser' || (e.target instanceof Node && rootRef.current?.contains(e.target)))
      ) {
        e.preventDefault();
        e.stopImmediatePropagation();
        if (!e.repeat)
          rootRef.current
            ?.querySelector<HTMLButtonElement>(`[data-file-action="${command}"]`)
            ?.click();
        return;
      }
      // Do not let the underlying canvas move or delete a different selection.
      if (
        ['ArrowDown', 'ArrowUp', 'ArrowLeft', 'ArrowRight', 'Home', 'End', 'Escape'].includes(e.key)
      ) {
        e.stopImmediatePropagation();
      }
      if (e.key === 'Escape') {
        e.preventDefault();
        if (activeSub !== null) {
          const closing = activeSub;
          setActiveSub(null);
          restoreParentTriggerFocus(closing);
        } else {
          onClose();
        }
        return;
      }
      if (e.key === 'ArrowLeft' && activeSub !== null) {
        e.preventDefault();
        const closing = activeSub;
        setActiveSub(null);
        restoreParentTriggerFocus(closing);
        return;
      }
      if (e.key === 'ArrowRight' && document.activeElement instanceof HTMLElement) {
        const sub = document.activeElement.getAttribute('data-submenu');
        if (sub === 'more' || sub === 'openwith') {
          e.preventDefault();
          setActiveSub(sub);
          window.setTimeout(() => {
            const subPanel = document.querySelector<HTMLElement>('.fl-cm-submenu[data-depth="1"]');
            subPanel
              ?.querySelector<HTMLButtonElement>('button[role="menuitem"]:not(:disabled)')
              ?.focus();
          }, 0);
        }
        return;
      }
      if (['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(e.key)) {
        const subPanels = Array.from(document.querySelectorAll<HTMLElement>('.fl-cm-submenu'));
        const activeSubPanel =
          activeSub !== null && subPanels.length > 0 ? subPanels[subPanels.length - 1] : null;
        const container = activeSubPanel ?? rootRef.current;
        if (!container) return;
        const buttons = Array.from(
          container.querySelectorAll<HTMLButtonElement>('button[role="menuitem"]:not(:disabled)'),
        );
        if (buttons.length === 0) return;
        e.preventDefault();
        if (e.key === 'Home' || e.key === 'End') {
          buttons[e.key === 'Home' ? 0 : buttons.length - 1]?.focus();
          return;
        }
        const cur = buttons.indexOf(document.activeElement as HTMLButtonElement);
        const delta = e.key === 'ArrowDown' ? 1 : -1;
        const next =
          cur < 0
            ? delta === 1
              ? 0
              : buttons.length - 1
            : (cur + delta + buttons.length) % buttons.length;
        buttons[next]?.focus();
      }
    };
    const handleDismiss = () => onClose();

    window.addEventListener('pointerdown', handlePointerDown);
    window.addEventListener('mousedown', handlePointerDown);
    window.addEventListener('wheel', handleWheel, { passive: true });
    window.addEventListener('keydown', handleKeyDown, true);
    window.addEventListener('blur', handleDismiss);
    window.addEventListener('resize', handleDismiss);
    return () => {
      window.removeEventListener('pointerdown', handlePointerDown);
      window.removeEventListener('mousedown', handlePointerDown);
      window.removeEventListener('wheel', handleWheel);
      window.removeEventListener('keydown', handleKeyDown, true);
      window.removeEventListener('blur', handleDismiss);
      window.removeEventListener('resize', handleDismiss);
    };
  }, [request, activeSub, onClose, moreAnchor, openWithAnchor, surface]);

  const handleShellOutcome = useCallback(
    (res: ShellMenuInvokeResponse) => {
      onShellOutcome?.(res);
      if (res.outcome === 'rename' && singleItem) {
        onRenameStart(singleItem);
      } else if (res.outcome === 'openLocation' && res.path) {
        if (onOpenLocation) {
          onOpenLocation(res.path);
        } else {
          onRevealPath(res.path);
        }
      } else if (res.outcome === 'newFolder' && request?.currentPath) {
        onCreateFolder(singleItem?.isDir ? singleItem.path : request.currentPath);
      } else if (res.outcome === 'newFile' && res.path) {
        if (onNewFileCreated) {
          onNewFileCreated(res.path);
        } else {
          onRefresh();
        }
      } else if (res.outcome === 'invoked' || res.outcome === 'newFile') {
        onRefresh();
      }
    },
    [
      onShellOutcome,
      singleItem,
      onRenameStart,
      onOpenLocation,
      onRevealPath,
      request,
      onCreateFolder,
      onNewFileCreated,
      onRefresh,
    ],
  );

  const invokeShellItem = useCallback(
    (item: ShellMenuItem) => {
      const sid = sessionIdRef.current;
      if (sid === null || !request) return;
      invokedRef.current = true;
      sessionIdRef.current = null;
      const sx = Math.round(request.screenX);
      const sy = Math.round(request.screenY);
      onClose();
      void kernel.bridge
        .invoke(IPC_COMMANDS.SHELL_INVOKE_MENU, {
          sessionId: sid,
          itemId: item.id,
          screenX: sx,
          screenY: sy,
        })
        .then(handleShellOutcome)
        .catch((err) => {
          kernel.ui.pushToast(err instanceof Error ? err.message : '执行系统命令失败', 'error');
        });
    },
    [kernel.bridge, kernel.ui, request, onClose, handleShellOutcome],
  );

  const invokeVerb = useCallback(
    (verb: string) => {
      if (!request) return;
      const targetKind = effectiveTargetKind;
      const paths = request.items.map((it) => it.path);
      const dir = request.currentPath || null;
      const sx = Math.round(request.screenX);
      const sy = Math.round(request.screenY);
      onClose();
      void kernel.bridge
        .invoke(IPC_COMMANDS.SHELL_INVOKE_VERB, {
          targetKind,
          paths,
          dir,
          verb,
          screenX: sx,
          screenY: sy,
        })
        .catch((err) => {
          kernel.ui.pushToast(err instanceof Error ? err.message : '打开系统功能失败', 'error');
        });
    },
    [kernel.bridge, kernel.ui, request, effectiveTargetKind, onClose],
  );

  const invokeClassicMenu = () => {
    onClose();
    void showClassic(props);
  };

  const copyPaths = useCallback(
    (quoted: boolean) => {
      if (!request) return;
      onClose();
      copyFilePaths(kernel, isBackground ? [] : request.items, quoted, request.currentPath);
    },
    [request, isBackground, onClose, kernel],
  );

  const copyNames = useCallback(
    (withoutExt: boolean) => {
      if (!request || isBackground) return;
      const text = request.items
        .map((it) => (withoutExt ? getFileStem(it.name, it.isDir) : it.name))
        .join('\n');
      onClose();
      if (!navigator.clipboard?.writeText) {
        kernel.ui.pushToast(`名称：${text}`, 'info', 2200);
        return;
      }
      void navigator.clipboard
        .writeText(text)
        .then(() => {
          kernel.ui.pushToast(withoutExt ? '已复制名称（无扩展名）' : '已复制名称', 'info', 1200);
        })
        .catch(() => {
          kernel.ui.pushToast('剪贴板不可用，无法复制名称', 'warning', 2000);
        });
    },
    [request, isBackground, onClose, kernel.ui],
  );

  if (!request) {
    return null;
  }

  const nativeSupported = shellState.status === 'ready' ? shellState.supported : true;
  const nativeReadyCount = shellState.status === 'ready' ? shellState.items.length : null;
  const nativeLoading = shellState.status === 'loading';
  const nativeError = shellState.status === 'error' ? shellState.message : null;
  const nativeItems = shellState.status === 'ready' ? shellState.items : [];
  const nativeEmptyText =
    shellState.status === 'ready' && !shellState.supported
      ? shellState.reason || '当前环境不支持系统原生右键菜单'
      : nativeError || '没有额外的系统菜单项';

  const openWithItems: ShellMenuItem[] =
    openWithState.status === 'ready'
      ? openWithState.apps.map((app, i) => ({
          id: i + 1,
          label: app.name,
          hint: null,
          mnemonic: null,
          verb: app.id,
          iconDataUrl: app.iconDataUrl,
          iconMonochrome: app.iconMonochrome,
          enabled: true,
          checked: false,
          separator: false,
          children: [],
          deferred: null,
        }))
      : [];

  const rootMenuNode = (
    <div
      ref={rootRef}
      className="fl-cm-panel fl-cm-root"
      role="menu"
      aria-label={
        request.fileActionsUnavailable ? '资产操作菜单' : isBackground
          ? '文件夹背景菜单'
          : singleItem
            ? `${singleItem.name} 右键菜单`
            : `已选 ${request.items.length} 项右键菜单`
      }
      data-testid="browser-context-menu"
      style={{
        left: rootPos.left,
        top: rootPos.top,
        width: APP_MENU_WIDTH,
        maxHeight: rootPos.maxHeight,
      }}
      onMouseDown={(e) => e.stopPropagation()}
      onContextMenu={(e) => e.preventDefault()}
    >
      {header}
      {request.fileActionsUnavailable ? (
        <div className="fl-cm-selection-banner" role="status">{request.fileActionsUnavailable}</div>
      ) : <>
      {/* Quick Action Bar (rustyfiles / Win11 Fluent style) */}
      <div className="fl-cm-quickbar" role="presentation">
        {!isBackground && !isSidebarOne ? (
          <>
            <button
              type="button"
              className="fl-cm-quick-btn"
              title={surface === 'canvas' ? '剪切磁盘项目' : '剪切 (Ctrl+X)'}
              disabled={readOnly || protectTarget}
              data-file-action="cut"
              aria-label="剪切"
              onClick={() => {
                const list = request.items;
                onClose();
                onCutItems(list);
              }}
            >
              <ScissorsIcon size={15} />
            </button>
            <button
              type="button"
              className="fl-cm-quick-btn"
              title={surface === 'canvas' ? '复制磁盘项目' : '复制 (Ctrl+C)'}
              data-file-action="copy"
              aria-label="复制"
              onClick={() => {
                const list = request.items;
                onClose();
                onCopyItems(list);
              }}
            >
              <CopyIcon size={15} />
            </button>
            <button
              type="button"
              className="fl-cm-quick-btn"
              title={
                surface === 'canvas'
                  ? '粘贴到 ' + pasteTargetDir
                  : singleDir
                    ? '粘贴到此文件夹 (Ctrl+V)'
                    : '粘贴 (Ctrl+V)'
              }
              data-file-action="paste"
              aria-label="粘贴"
              disabled={readOnly || !hasClipboard || !pasteTargetDir}
              onClick={() => {
                onClose();
                if (pasteTargetDir) onPaste(pasteTargetDir);
              }}
            >
              <ClipboardIcon size={15} />
            </button>
            <button
              type="button"
              className="fl-cm-quick-btn"
              title={surface === 'canvas' ? '重命名磁盘项目' : '重命名' + shortcuts.rename.getHint()}
              data-file-action="rename"
              aria-label="重命名"
              disabled={readOnly || protectTarget || !singleItem}
              onClick={() => {
                if (!singleItem) return;
                onClose();
                onRenameStart(singleItem);
              }}
            >
              <PencilIcon size={15} />
            </button>
            <button
              type="button"
              className="fl-cm-quick-btn is-danger"
              title={surface === 'canvas' ? '将磁盘项目移至回收站' : '删除到回收站 (Del)'}
              disabled={readOnly || protectTarget}
              data-file-action="delete"
              aria-label="删除"
              onClick={() => {
                const list = request.items;
                onClose();
                onDeleteItems(list, false);
              }}
            >
              <TrashIcon size={15} />
            </button>
            <button
              type="button"
              className="fl-cm-quick-btn"
              title="属性 (Alt+Enter)"
              data-file-action="properties"
              aria-label="属性"
              disabled={!nativeSupported}
              onClick={() => invokeVerb('properties')}
            >
              <InfoIcon size={15} />
            </button>
          </>
        ) : isSidebarOne ? (
          <>
            <button
              type="button"
              className="fl-cm-quick-btn"
              title="粘贴到此文件夹 (Ctrl+V)"
              data-file-action="paste"
              aria-label="粘贴"
              disabled={readOnly || !hasClipboard || !pasteTargetDir}
              onClick={() => {
                onClose();
                if (pasteTargetDir) onPaste(pasteTargetDir);
              }}
            >
              <ClipboardIcon size={15} />
            </button>
            <button
              type="button"
              className="fl-cm-quick-btn"
              title="复制路径"
              aria-label="复制路径"
              data-file-action="copy-path"
              onClick={() => copyPaths(false)}
            >
              <CopyIcon size={15} />
            </button>
            <button
              type="button"
              className="fl-cm-quick-btn"
              title="属性 (Alt+Enter)"
              data-file-action="properties"
              aria-label="属性"
              disabled={!nativeSupported}
              onClick={() => invokeVerb('properties')}
            >
              <InfoIcon size={15} />
            </button>
          </>
        ) : (
          <>
            <button
              type="button"
              className="fl-cm-quick-btn"
              title="粘贴 (Ctrl+V)"
              data-file-action="paste"
              aria-label="粘贴"
              disabled={readOnly || !hasClipboard || !request.currentPath}
              onClick={() => {
                onClose();
                if (request.currentPath) onPaste(request.currentPath);
              }}
            >
              <ClipboardIcon size={15} />
            </button>
            <button
              type="button"
              className="fl-cm-quick-btn"
              data-file-action="refresh"
              title={'刷新' + shortcuts.refresh.getHint()}
              aria-label="刷新"
              onClick={() => {
                onClose();
                onRefresh();
              }}
            >
              <RotateCwIcon size={15} />
            </button>
            <button
              type="button"
              className="fl-cm-quick-btn"
              title="属性 (Alt+Enter)"
              data-file-action="properties"
              aria-label="属性"
              disabled={!request.currentPath || !nativeSupported}
              onClick={() => invokeVerb('properties')}
            >
              <InfoIcon size={15} />
            </button>
          </>
        )}
      </div>

      <div className="fl-cm-separator" role="separator" />

      {/* App Commands */}
      {!isBackground ? (
        <>
          {singleItem ? (
            <>
              <button
                type="button"
                role="menuitem"
                className="fl-cm-item"
                data-file-action="open"
                onClick={() => {
                  onClose();
                  if (singleItem.isDir) onNavigate(singleItem.path);
                  else onOpenItem(singleItem);
                }}
              >
                <span className="fl-cm-item-main">
                  <span className="fl-cm-icon-slot">
                    {singleItem.isDir ? (
                      <FolderOpenIcon size={14} />
                    ) : (
                      <ExternalLinkIcon size={14} />
                    )}
                  </span>
                  <span className="fl-cm-label">
                    {singleItem.isDir ? '打开文件夹' : '默认程序打开'}
                  </span>
                </span>
                <span className="fl-cm-hint">Enter</span>
              </button>

              {singleFile ? (<>
                <button
                  type="button"
                  role="menuitem"
                  className="fl-cm-item"
                  data-file-action="preview"
                  onClick={() => {
                    onClose();
                    onQuickLook(singleItem);
                  }}
                >
                  <span className="fl-cm-item-main">
                    <span className="fl-cm-icon-slot">
                      <EyeIcon size={14} />
                    </span>
                    <span className="fl-cm-label">快速预览</span>
                  </span>
                  <span className="fl-cm-hint">{shortcuts.preview.value === 'off' ? '' : shortcuts.preview.value}</span>
                </button>
                {!request.fileActionsUnavailable && !isSidebarOne && (request.selectionCount ?? request.items.length) === 1 && kernel.bridge.isTauri() &&
                  <InteractiveFilePreviewAction media={kernel.ctx.assetMedia} item={singleItem} onClose={onClose} />}
              </>) : (
                <>
                  {onAddTab ? (
                    <button
                      type="button"
                      role="menuitem"
                      className="fl-cm-item"
                      onClick={() => {
                        onClose();
                        onAddTab(singleItem.path);
                      }}
                    >
                      <span className="fl-cm-item-main">
                        <span className="fl-cm-icon-slot">
                          <PlusIcon size={14} />
                        </span>
                        <span className="fl-cm-label">在新标签页打开</span>
                      </span>
                    </button>
                  ) : null}
                  {isDualMode && onOpenInOpposite ? (
                    <button
                      type="button"
                      role="menuitem"
                      className="fl-cm-item"
                      onClick={() => {
                        onClose();
                        onOpenInOpposite(singleItem.path);
                      }}
                    >
                      <span className="fl-cm-item-main">
                        <span className="fl-cm-icon-slot">
                          <Columns2Icon size={14} />
                        </span>
                        <span className="fl-cm-label">在对侧栏打开</span>
                      </span>
                    </button>
                  ) : null}
                </>
              )}
            </>
          ) : (
            <div className="fl-cm-selection-banner" role="presentation">
              已选中 {request.items.length} 项
            </div>
          )}

          {/* Open With submenu for files */}
          {allFiles ? (
            <div
              ref={setOpenwithAnchor}
              className="fl-cm-row-wrap"
              onMouseEnter={() => {
                clearSubCloseTimer();
                setActiveSub('openwith');
              }}
              onMouseLeave={scheduleCloseSub}
            >
              <button
                type="button"
                role="menuitem"
                data-submenu="openwith"
                aria-haspopup="menu"
                aria-expanded={activeSub === 'openwith'}
                className={activeSub === 'openwith' ? 'fl-cm-item is-open' : 'fl-cm-item'}
                onClick={() => setActiveSub('openwith')}
              >
                <span className="fl-cm-item-main">
                  <span className="fl-cm-icon-slot">
                    <LayoutGridIcon size={14} />
                  </span>
                  <span className="fl-cm-label">打开方式</span>
                </span>
                <ChevronRightIcon size={12} className="fl-cm-chevron" />
              </button>

              {activeSub === 'openwith' ? (
                <NativeSubmenuPanel
                  items={openWithItems}
                  anchorEl={openWithAnchor}
                  ariaLabel="打开方式"
                  loading={openWithState.status === 'loading'}
                  emptyText={
                    openWithState.status === 'ready' && !openWithState.supported
                      ? '当前环境不支持读取关联应用'
                      : '未找到推荐的关联应用'
                  }
                  onEnterPanel={clearSubCloseTimer}
                  onLeavePanel={scheduleCloseSub}
                  onInvokeItem={(item) => {
                    if (openWithState.status !== 'ready' || !openWithState.ext) return;
                    const ext = openWithState.ext;
                    const paths = request.items.map((it) => it.path);
                    onClose();
                    void kernel.bridge
                      .invoke(IPC_COMMANDS.SHELL_INVOKE_OPEN_WITH, {
                        ext,
                        handlerId: item.verb,
                        paths,
                      })
                      .catch((err) => {
                        kernel.ui.pushToast(
                          err instanceof Error ? err.message : '无法使用所选应用打开',
                          'error',
                        );
                      });
                  }}
                  footer={
                    nativeSupported ? (
                      <>
                        <div className="fl-cm-separator" role="separator" />
                        <button
                          type="button"
                          role="menuitem"
                          className="fl-cm-item"
                          onClick={() => invokeVerb('openas')}
                        >
                          <span className="fl-cm-item-main">
                            <span className="fl-cm-icon-slot" aria-hidden="true"><ExternalLinkIcon size={14} aria-hidden="true" /></span>
                            <span className="fl-cm-label">选择其他应用…</span>
                          </span>
                        </button>
                      </>
                    ) : undefined
                  }
                />
              ) : null}
            </div>
          ) : null}

          <div className="fl-cm-separator" role="separator" />

          {singleItem && singleFile && !readOnly && !protectTarget && (
            <button
              type="button"
              role="menuitem"
              className="fl-cm-item"
              data-file-action="branch"
              title="在同一文件夹复制文件并递增版本号"
              onClick={() => {
                onClose();
                void branchFile(kernel, singleItem, onRefresh);
              }}
            >
              <span className="fl-cm-item-main">
                <span className="fl-cm-icon-slot"><CopyIcon size={14} /></span>
                <span className="fl-cm-label">复制创建分支</span>
              </span>
            </button>
          )}

          {/* Copy path with inline quoted-copy side button */}
          <div className="fl-cm-row-split">
            <button
              type="button"
              role="menuitem"
              className="fl-cm-item fl-cm-item-flex"
              data-file-action="copy-path"
              onClick={() => copyPaths(false)}
            >
              <span className="fl-cm-item-main">
                <span className="fl-cm-icon-slot">
                  <CopyIcon size={14} />
                </span>
                <span className="fl-cm-label">
                  {request.items.length > 1 ? `复制路径 (${request.items.length})` : '复制路径'}
                </span>
              </span>
              <span className="fl-cm-hint">Ctrl+Shift+C</span>
            </button>
            <button
              type="button"
              className="fl-cm-side-btn"
              title="带引号复制路径 (Ctrl+Alt+C)"
              aria-label="带引号复制路径"
              data-file-action="copy-quoted"
              onClick={() => copyPaths(true)}
            >
              <QuoteIcon size={13} />
            </button>
          </div>

          <div className="fl-cm-row-split">
            <button
              type="button"
              role="menuitem"
              className="fl-cm-item fl-cm-item-flex"
              onClick={() => copyNames(false)}
            >
              <span className="fl-cm-item-main">
                <span className="fl-cm-icon-slot" aria-hidden="true"><FileTextIcon size={14} aria-hidden="true" /></span>
                <span className="fl-cm-label">
                  {request.items.length > 1 ? `复制名称 (${request.items.length})` : '复制名称'}
                </span>
              </span>
            </button>
            {allFiles ? (
              <button
                type="button"
                className="fl-cm-side-btn"
                title="复制名称（不含扩展名）"
                aria-label="复制无扩展名名称"
                onClick={() => copyNames(true)}
              >
                <PencilIcon size={12} />
              </button>
            ) : null}
          </div>

          {menu.transfer.value && isDualMode && onTransferToOpposite ? (
            <div className="fl-cm-row-split">
              <button
                type="button"
                role="menuitem"
                className="fl-cm-item fl-cm-item-flex"
                onClick={() => {
                  const list = request.items;
                  onClose();
                  onTransferToOpposite(list, 'copy');
                }}
              >
                <span className="fl-cm-item-main">
                  <span className="fl-cm-icon-slot">
                    <ArrowRightIcon size={14} />
                  </span>
                  <span className="fl-cm-label">
                    {request.items.length > 1
                      ? `复制到对侧栏 (${request.items.length})`
                      : '复制到对侧栏'}
                  </span>
                </span>
              </button>
              <button
                type="button"
                className="fl-cm-side-btn"
                title="移动到对侧栏"
                aria-label="移动到对侧栏"
                onClick={() => {
                  const list = request.items;
                  onClose();
                  onTransferToOpposite(list, 'move');
                }}
              >
                <ArrowRightIcon size={14} aria-hidden="true" /> 移
              </button>
            </div>
          ) : null}

          {menu.reveal.value && singleItem ? (
            <button
              type="button"
              role="menuitem"
              className="fl-cm-item"
              onClick={() => {
                onClose();
                onRevealPath(singleItem.path);
              }}
            >
              <span className="fl-cm-item-main">
                <span className="fl-cm-icon-slot">
                  <FolderOpenIcon size={14} />
                </span>
                <span className="fl-cm-label">在资源管理器中显示</span>
              </span>
            </button>
          ) : null}

          {singleDir && !isSidebarOne && !readOnly ? (
            <button
              type="button"
              role="menuitem"
              className="fl-cm-item"
              data-file-action="new-folder"
              onClick={() => {
                onClose();
                onCreateFolder(singleItem!.path);
              }}
            >
              <span className="fl-cm-item-main">
                <span className="fl-cm-icon-slot">
                  <FolderPlusIcon size={14} />
                </span>
                <span className="fl-cm-label">在此文件夹中新建文件夹</span>
              </span>
            </button>
          ) : null}
          {!readOnly && !protectTarget && !isSidebarOne && onGroupIntoFolder && request.items.length > 0 && request.currentPath ? (
            <button
              type="button"
              role="menuitem"
              className="fl-cm-item"
              onClick={() => {
                const list = request.items;
                onClose();
                onGroupIntoFolder(list, request.currentPath);
              }}
            >
              <span className="fl-cm-item-main">
                <span className="fl-cm-icon-slot">
                  <FolderPlusIcon size={14} />
                </span>
                <span className="fl-cm-label">
                  {request.items.length > 1 ? `将所选 ${request.items.length} 项放入新文件夹` : '放入新文件夹'}
                </span>
              </span>
            </button>
          ) : null}
          {!readOnly && !protectTarget && !isSidebarOne && singleDir && onUnwrapFolder ? (
            <button
              type="button"
              role="menuitem"
              className="fl-cm-item"
              onClick={() => {
                onClose();
                onUnwrapFolder(singleItem!);
              }}
            >
              <span className="fl-cm-item-main">
                <span className="fl-cm-icon-slot">
                  <FolderOpenIcon size={14} />
                </span>
                <span className="fl-cm-label">提取内容到上一级</span>
              </span>
            </button>
          ) : null}
          {!isSidebarOne && request.items.length > 0 ? (
            <button
              type="button"
              role="menuitem"
              className="fl-cm-item"
              onClick={() => {
                const list = request.items;
                onClose();
                addToShelf(
                  list.map((it) => ({
                    path: it.path,
                    name: it.name,
                    isDir: it.isDir,
                    source: surface === 'canvas' ? 'project' : surface === 'archive' ? 'archive' : 'browse',
                  })),
                );
                kernel.ui.pushToast(`已加入收集篮（${list.length} 项）`, 'success', 1200);
              }}
            >
              <span className="fl-cm-item-main">
                <span className="fl-cm-icon-slot">
                  <PlusIcon size={14} />
                </span>
                <span className="fl-cm-label">
                  {request.items.length > 1 ? `加入收集篮 (${request.items.length})` : '加入收集篮'}
                </span>
              </span>
            </button>
          ) : null}
          {!readOnly && !protectTarget && !isSidebarOne && onZipItems && request.items.length > 0 ? (
            <button
              type="button"
              role="menuitem"
              className="fl-cm-item"
              onClick={() => {
                const list = request.items;
                onClose();
                onZipItems(list);
              }}
            >
              <span className="fl-cm-item-main">
                <span className="fl-cm-icon-slot" aria-hidden="true"><ArchiveIcon size={14} aria-hidden="true" /></span>
                <span className="fl-cm-label">压缩为 ZIP</span>
              </span>
            </button>
          ) : null}
          {singleFile && /\.(zip|7z|rar)$/i.test(singleItem!.name) ? (
            <>
              {onBrowseArchive ? (
                <button
                  type="button"
                  role="menuitem"
                  className="fl-cm-item"
                  onClick={() => {
                    onClose();
                    onBrowseArchive(singleItem!);
                  }}
                >
                  <span className="fl-cm-item-main">
                    <span className="fl-cm-icon-slot">
                      <EyeIcon size={14} />
                    </span>
                    <span className="fl-cm-label">在 FileLane 中查看压缩包内容</span>
                  </span>
                </button>
              ) : null}
              {!readOnly && !protectTarget && onUnzipItem && /\.zip$/i.test(singleItem!.name) ? (
                <button
                  type="button"
                  role="menuitem"
                  className="fl-cm-item"
                  onClick={() => {
                    onClose();
                    onUnzipItem(singleItem!);
                  }}
                >
                  <span className="fl-cm-item-main">
                    <span className="fl-cm-icon-slot" aria-hidden="true"><FolderInputIcon size={14} aria-hidden="true" /></span>
                    <span className="fl-cm-label">解压到同名文件夹</span>
                  </span>
                </button>
              ) : null}
            </>
          ) : null}
          {menu.favorite.value && singleDir && onToggleFavorite ? (
            <button
              type="button"
              role="menuitem"
              className="fl-cm-item"
              onClick={() => {
                onClose();
                onToggleFavorite(singleItem!.path);
              }}
            >
              <span className="fl-cm-item-main">
                <span className="fl-cm-icon-slot" aria-hidden="true">
                  <StarIcon size={14} active={isFavoritePath} color={isFavoritePath ? "var(--fl-warning)" : undefined} />
                </span>
                <span className="fl-cm-label">{isFavoritePath ? '取消收藏' : '加入收藏夹'}</span>
              </span>
            </button>
          ) : null}

          {menu.project.value && singleDir && onPromoteToProject ? (
            <button
              type="button"
              role="menuitem"
              className="fl-cm-item"
              onClick={() => {
                onClose();
                onPromoteToProject(singleItem!.path);
              }}
            >
              <span className="fl-cm-item-main">
                <span className="fl-cm-icon-slot">
                  <FolderKanbanIcon size={14} />
                </span>
                <span className="fl-cm-label">设为项目</span>
              </span>
            </button>
          ) : null}

          {menu.permanent.value && !isSidebarOne && request.items.length > 0 ? (
            <button
              type="button"
              role="menuitem"
              className="fl-cm-item is-danger"
              data-file-action="permanent"
              disabled={readOnly || protectTarget}
              onClick={() => {
                const list = request.items;
                onClose();
                onDeleteItems(list, true);
              }}
            >
              <span className="fl-cm-item-main">
                <span className="fl-cm-icon-slot">
                  <TrashIcon size={14} />
                </span>
                <span className="fl-cm-label">
                  {request.items.length > 1 ? `永久删除 (${request.items.length})` : '永久删除'}
                </span>
              </span>
              <span className="fl-cm-hint">Shift+Del</span>
            </button>
          ) : null}
        </>
      ) : (
        <>
          <button
            type="button"
            role="menuitem"
            className="fl-cm-item"
            data-file-action="new-folder"
            disabled={readOnly || !request.currentPath}
            onClick={() => {
              onClose();
              if (request.currentPath) onCreateFolder(request.currentPath);
            }}
          >
            <span className="fl-cm-item-main">
              <span className="fl-cm-icon-slot">
                <FolderPlusIcon size={14} />
              </span>
              <span className="fl-cm-label">新建文件夹</span>
            </span>
            <span className="fl-cm-hint">{shortcuts.create.value === 'off' ? '' : shortcuts.create.value}</span>
          </button>
          {onCreateFile ? (
            <button
              type="button"
              role="menuitem"
              className="fl-cm-item"
              disabled={readOnly || !request.currentPath}
              onClick={() => {
                onClose();
                if (request.currentPath) onCreateFile(request.currentPath);
              }}
            >
              <span className="fl-cm-item-main">
                <span className="fl-cm-icon-slot">
                  <PlusIcon size={14} />
                </span>
                <span className="fl-cm-label">新建文件</span>
              </span>
            </button>
          ) : null}
          {onOpenTerminal && request.currentPath ? (
            <button
              type="button"
              role="menuitem"
              className="fl-cm-item"
              onClick={() => {
                onClose();
                onOpenTerminal(request.currentPath);
              }}
            >
              <span className="fl-cm-item-main">
                <span className="fl-cm-icon-slot">
                  <ExternalLinkIcon size={14} />
                </span>
                <span className="fl-cm-label">在此打开终端</span>
              </span>
            </button>
          ) : null}
          <button
            type="button"
            role="menuitem"
            className="fl-cm-item"
            onClick={() => {
              onClose();
              onRefresh();
            }}
          >
            <span className="fl-cm-item-main">
              <span className="fl-cm-icon-slot">
                <RotateCwIcon size={14} />
              </span>
              <span className="fl-cm-label">刷新</span>
            </span>
            <span className="fl-cm-hint">{shortcuts.refresh.value === 'off' ? '' : shortcuts.refresh.value}</span>
          </button>

          {request.currentPath ? (
            <>
              <div className="fl-cm-separator" role="separator" />
              <div className="fl-cm-row-split">
                <button
                  type="button"
                  role="menuitem"
                  className="fl-cm-item fl-cm-item-flex"
                  data-file-action="copy-path"
                  onClick={() => copyPaths(false)}
                >
                  <span className="fl-cm-item-main">
                    <span className="fl-cm-icon-slot">
                      <CopyIcon size={14} />
                    </span>
                    <span className="fl-cm-label">复制当前路径</span>
                  </span>
                </button>
                <button
                  type="button"
                  className="fl-cm-side-btn"
                  title="带引号复制路径"
                  aria-label="带引号复制路径"
                  data-file-action="copy-quoted"
                  onClick={() => copyPaths(true)}
                >
                  <QuoteIcon size={13} />
                </button>
              </div>
              {menu.reveal.value && <button
                type="button"
                role="menuitem"
                className="fl-cm-item"
                onClick={() => {
                  onClose();
                  onRevealPath(request.currentPath);
                }}
              >
                <span className="fl-cm-item-main">
                  <span className="fl-cm-icon-slot">
                    <FolderOpenIcon size={14} />
                  </span>
                  <span className="fl-cm-label">在资源管理器中打开</span>
                </span>
              </button>}
              {menu.project.value && onPromoteToProject ? (
                <button
                  type="button"
                  role="menuitem"
                  className="fl-cm-item"
                  onClick={() => {
                    onClose();
                    onPromoteToProject(request.currentPath);
                  }}
                >
                  <span className="fl-cm-item-main">
                    <span className="fl-cm-icon-slot">
                      <FolderKanbanIcon size={14} />
                    </span>
                    <span className="fl-cm-label">将当前目录设为项目</span>
                  </span>
                </button>
              ) : null}
            </>
          ) : null}
        </>
      )}

      </>}
      {viewActions}
      {!request.fileActionsUnavailable && !isBackground && kernel.bridge.isTauri() &&
        <ExtensionToolActions ui={kernel.ui} items={request.items} onClose={onClose} />}

      {!request.fileActionsUnavailable && !readOnly && !protectTarget && (
        <>
          <div className="fl-cm-separator" role="separator" />

          {/* Seamless Native Shell Context Menu ("更多选项") */}
          <div
            ref={setMoreAnchor}
            className="fl-cm-row-wrap"
            onMouseEnter={() => {
              clearSubCloseTimer();
              setActiveSub('more');
            }}
            onMouseLeave={scheduleCloseSub}
          >
            <button
              type="button"
              role="menuitem"
              data-submenu="more"
              data-testid="context-menu-more-options"
              aria-haspopup="menu"
              aria-expanded={activeSub === 'more'}
              className={activeSub === 'more' ? 'fl-cm-item is-open' : 'fl-cm-item'}
              onClick={() => setActiveSub('more')}
            >
              <span className="fl-cm-item-main">
                <span className="fl-cm-icon-slot">
                  <MoreDotsIcon />
                </span>
                <span className="fl-cm-label">更多选项</span>
              </span>
              <span className="fl-cm-more-trailing">
                {nativeLoading ? (
                  <span className="fl-cm-spinner fl-cm-spinner-sm" title="后台正在准备系统菜单…" />
                ) : nativeReadyCount !== null && nativeReadyCount > 0 ? (
                  <span className="fl-cm-ready-dot" title={`已就绪 (${nativeReadyCount} 项)`} />
                ) : null}
                <span className="fl-cm-hint">Shift</span>
                <ChevronRightIcon size={12} className="fl-cm-chevron" />
              </span>
            </button>

            {activeSub === 'more' ? (
              <NativeSubmenuPanel
                items={nativeItems}
                anchorEl={moreAnchor}
                ariaLabel="更多选项"
                loading={nativeLoading}
                emptyText={nativeEmptyText}
                onEnterPanel={clearSubCloseTimer}
                onLeavePanel={scheduleCloseSub}
                onInvokeItem={invokeShellItem}
                footer={
                  nativeSupported ? (
                    <>
                      <div className="fl-cm-separator" role="separator" />
                      <button
                        type="button"
                        role="menuitem"
                        className="fl-cm-item fl-cm-item-subtle"
                        onClick={invokeClassicMenu}
                      >
                        <span className="fl-cm-item-main">
                          <span className="fl-cm-icon-slot" aria-hidden="true"><SettingsIcon size={14} aria-hidden="true" /></span>
                          <span className="fl-cm-label">打开系统经典菜单</span>
                        </span>
                        <span className="fl-cm-hint">Shift+右键</span>
                      </button>
                    </>
                  ) : undefined
                }
              />
            ) : null}
          </div>
        </>
      )}
    </div>
  );

  return typeof document !== 'undefined' ? createPortal(rootMenuNode, document.body) : rootMenuNode;
}
