import { ArchiveIcon, CopyIcon, EyeIcon, FileIcon, FolderInputIcon, FolderOpenIcon, ImageIcon, LayersIcon, MinusIcon, PlusIcon, SaveIcon, TagIcon, TrashIcon, UndoIcon, XIcon } from '@shared/icons';
import { CommandMenu } from '@core/shell/WorkspaceControls';
import { useCallback, useContext, useLayoutEffect, useMemo, useState } from 'react';
import {
  FileBrowserView,
  useNavigationHistory,
  type BreadcrumbSegment,
  type FileBrowserGroupBy,
  type FileBrowserItem,
  type FileBrowserSortDir,
  type FileBrowserSortField,
} from '@core/file-browser';
import { view, zoomSize } from '../settings';
import { IPC_COMMANDS } from '@shared/protocol';
import { thumbnailPaths } from '../logic/archive';
import { mediaCategoryOf } from '../logic/media-formats';
import {
  categories,
  directoryListing,
  folder,
  join,
  leaf,
  type Entry,
  type Project,
} from '../logic/model';
import { matchQuery, tryParseQueryExpression } from '../logic/query';
import { addToShelf } from '@core/file-tools/shelf';
import { Host } from './host';

const PROJECTS_CRUMB_PATH = '__projects__';

const ext = (f: Entry) =>
  leaf(f.relPath)
    .match(/\.([^.]+)$/)?.[1]
    .toLowerCase() ?? '';

interface DirItemRaw {
  readonly kind: 'dir';
  readonly targetRel: string;
}

function isDirItemRaw(raw: unknown): raw is DirItemRaw {
  return (
    Boolean(raw) &&
    typeof raw === 'object' &&
    (raw as DirItemRaw).kind === 'dir' &&
    typeof (raw as DirItemRaw).targetRel === 'string'
  );
}

export function Files({
  p,
  fileSelection,
  taskSelection,
  searchHost,
  select,
  selected,
  save,
  action,
  report,
  back,
  onCheckoutFolder,
  checkoutBlockReason,
}: {
  p: Project;
  fileSelection?: { current: (() => string[]) | null };
  taskSelection?: { current: (() => readonly FileBrowserItem[] | null) | null };
  searchHost?: HTMLElement | null;
  selected?: Entry;
  select: (f?: Entry) => void;
  save: (patch: Partial<Project>) => void;
  action: (f: Entry, menu: boolean) => void;
  report: (message: string) => void;
  back: () => void;
  checkoutBlockReason?: string;
  onCheckoutFolder?: (folderRel: string) => void;
}) {
  const kernel = useContext(Host)!;
  const isDesktop = kernel.bridge.isTauri();

  const [collection, setCollection] = useState<string | null>(null);
  const [query, setQuery] = useState('');
  const [category, setCategory] = useState('');
  const [tag, setTag] = useState('');
  const [group, setGroup] = useState<FileBrowserGroupBy>('folder');
  const [sortBy, setSortBy] = useState<FileBrowserSortField>('name');
  const [sortDir, setSortDir] = useState<FileBrowserSortDir>('asc');
  const [viewMode, setViewMode] = view.useValue();
  const [zoom, setZoom] = zoomSize.useValue();
  const [batchTag, setBatchTag] = useState('');
  const [ctxMenu, setCtxMenu] = useState<{ entry: Entry; x: number; y: number } | null>(null);

  const nav = useNavigationHistory('');
  const directory = nav.currentPath;

  const { expression, error } = useMemo(() => tryParseQueryExpression(query), [query]);

  const navigateDirectory = useCallback(
    (nextPath: string) => {
      if (nextPath === PROJECTS_CRUMB_PATH) {
        back();
        return;
      }
      const cleaned = nextPath.replace(/\\/g, '/').replace(/^\/+|\/+$/g, '');
      if (cleaned && group !== 'browse') {
        setGroup('browse');
      }
      nav.navigate(cleaned);
      select(undefined);
    },
    [back, group, nav, select],
  );

  const matches = useMemo(
    () =>
      p.files.filter((f) => {
        const type = mediaCategoryOf(f.relPath);
        const fileTags = Object.hasOwn(p.fileTags, f.relPath) ? p.fileTags[f.relPath] : [];
        return (
          (!category || category === type) &&
          (!tag || fileTags.includes(tag)) &&
          matchQuery(expression, {
            filename: leaf(f.relPath),
            folder_path: folder(f.relPath),
            tags: fileTags,
            metadata_text: [ext(f), type, categories[type], ...fileTags].join(' '),
          })
        );
      }),
    [p, category, tag, expression],
  );

  const listing = useMemo(
    () => (group === 'browse' ? directoryListing(matches, directory) : null),
    [matches, group, directory],
  );

  const files = listing?.files ?? matches;

  const browserItems = useMemo<FileBrowserItem[]>(() => {
    const dirItems: FileBrowserItem[] = listing
      ? listing.folders.map(([name, info]) => {
          const targetRel = directory ? `${directory}/${name}` : name;
          return {
            id: `dir:${targetRel}`,
            name,
            path: join(p.path, targetRel),
            relPath: targetRel,
            isDir: true,
            size: info.bytes,
            mtimeMs: 0,
            ext: '',
            category: 'folder',
            itemCount: info.count,
            badge: info.offline ? '归档' : undefined,
            badgeTone: info.offline ? 'muted' : undefined,
            offline: info.offline,
            folderDisplayPath: directory || '根目录',
            raw: { kind: 'dir', targetRel } satisfies DirItemRaw,
          };
        })
      : [];

    const hasLocalFiles = files.some((entry) => !entry.offline);
    const fileItems: FileBrowserItem[] = files.map((f) => {
      const fileTags = Object.hasOwn(p.fileTags, f.relPath) ? p.fileTags[f.relPath] : [];
      const cachedRel = thumbnailPaths(p.path, f);
      let badge: string | undefined;
      let badgeTone: FileBrowserItem['badgeTone'];
      if (p.archive) {
        if (p.markedRemove?.includes(f.relPath)) {
          badge = '待下版移除';
          badgeTone = 'danger';
        } else if (f.offline) {
          if (hasLocalFiles) {
            badge = '仅在归档中';
            badgeTone = 'muted';
          }
        } else if (p.delta?.added.some((x) => x.relPath === f.relPath)) {
          badge = '本地新增';
          badgeTone = 'accent';
        } else if (p.delta?.modified.some((x) => x.relPath === f.relPath)) {
          badge = '本地已修改';
          badgeTone = 'warn';
        } else {
          badge = '已同步副本';
          badgeTone = 'accent';
        }
      }
      return {
        id: f.relPath,
        name: leaf(f.relPath),
        path: join(p.path, f.relPath),
        relPath: f.relPath,
        isDir: false,
        size: f.size,
        mtimeMs: f.mtimeMs,
        ext: ext(f),
        category: mediaCategoryOf(f.relPath),
        tags: fileTags,
        badge,
        badgeTone,
        offline: f.offline,
        cachedThumbUrls: cachedRel.map((rel) => kernel.bridge.toAssetUrl(join(p.path, rel))),
        blob: f.blob,
        folderDisplayPath: folder(f.relPath),
        raw: f,
      };
    });

    return [...dirItems, ...fileItems];
  }, [directory, files, kernel.bridge, listing, p]);

  // The inspector has a single entry, but the file view owns the full selection.
  const scope = JSON.stringify([p.path, group, directory, query, category, tag]);
  const [selection, setSelection] = useState<{ scope: string; ids: Set<string>; primary?: string }>(
    () => ({ scope, ids: new Set(selected ? [selected.relPath] : []), primary: selected?.relPath }),
  );
  const selectedIds = selection.scope !== scope ? new Set<string>()
    : selection.primary === selected?.relPath ? selection.ids
    : new Set(selected ? [selected.relPath] : []);
  useLayoutEffect(() => {
    if (!fileSelection) return;
    fileSelection.current = () => {
      const picked = browserItems.filter(item => selectedIds.has(item.id));
      // A cross-library search can select a nested file before its folder is open.
      if (!picked.length && selected && selectedIds.has(selected.relPath)) {
        if (selected.offline) throw new Error('请先提取为本地文件，再加入资产库');
        return [join(p.path, selected.relPath)];
      }
      if (picked.some(item => item.offline || (item.isDir && p.files.some(f =>
        f.offline && f.relPath.startsWith(item.relPath!.replace(/\/$/, '') + '/'))))) {
        throw new Error('所选项目含仅在归档中的文件；请先提取为本地文件，再加入资产库');
      }
      return picked.map(item => item.path);
    };
    return () => { fileSelection.current = null; };
  }, [fileSelection, browserItems, selectedIds, selected, p.path, p.files]);

  useLayoutEffect(() => {
    if (!taskSelection) return;
    taskSelection.current = () => {
      const picked = browserItems.filter(item => selectedIds.has(item.id));
      // Only actual visible complete file selection. Cross-library search
      // before opening the containing folder has not acquired full file view.
      return picked.length === selectedIds.size ? picked : null;
    };
    return () => { taskSelection.current = null; };
  }, [taskSelection, browserItems, selectedIds]);

  const breadcrumbs = useMemo<BreadcrumbSegment[]>(() => {
    const segs: BreadcrumbSegment[] = [
      { label: '项目库', path: PROJECTS_CRUMB_PATH },
      { label: p.name, path: '' },
    ];
    if (directory) {
      const parts = directory.split('/').filter(Boolean);
      parts.forEach((part, index) => {
        segs.push({
          label: part,
          path: parts.slice(0, index + 1).join('/'),
        });
      });
    }
    return segs;
  }, [directory, p.name]);

  const listSubfolders = useCallback(
    async (segPath: string): Promise<BreadcrumbSegment[]> => {
      if (segPath === PROJECTS_CRUMB_PATH) {
        return [];
      }
      const sub = directoryListing(matches, segPath);
      return sub.folders.map(([name]) => ({
        label: name,
        path: segPath ? `${segPath}/${name}` : name,
      }));
    },
    [matches],
  );

  const active = p.searches.find(
    (s) => s.query === query && s.category === category && s.tag === tag,
  );

  const filterCount = Number(!!category) + Number(!!tag);
  const categoryLabel = Object.entries(categories).find(([key]) => key === category)?.[1];
  const filters = (
    <CommandMenu
      popover
      label={<span className="fl-lib-toolbar-icon"><LayersIcon size={15} />
        <span className="fl-lib-accessible-label">{active?.name || (filterCount ? `筛选 · ${filterCount}` : '筛选与集合')}</span>
        {(active || filterCount > 0) && <i aria-hidden="true" />}
      </span>}
      name={['筛选与集合', active?.name, categoryLabel, tag].filter(Boolean).join('，')}
    >
      <div className="lib-file-filters">
        <span className="lib-select-control"><FileIcon size={14} aria-hidden="true" className="lib-action-glyph" /><select
          aria-label="文件类型"
          value={category}
          onChange={(e) => setCategory(e.target.value)}
        >
          <option value="">全部类型</option>
          {Object.entries(categories).map(([k, v]) => (
            <option key={k} value={k}>
              {v}
            </option>
          ))}
        </select></span>
        <span className="lib-select-control"><TagIcon size={14} aria-hidden="true" className="lib-action-glyph" /><select aria-label="文件标签" value={tag} onChange={(e) => setTag(e.target.value)}>
          <option value="">全部标签</option>
          {[...new Set(Object.values(p.fileTags).flat())].map((t) => (
            <option key={t}>{t}</option>
          ))}
        </select></span>
        <span className="lib-select-control"><LayersIcon size={14} aria-hidden="true" className="lib-action-glyph" /><select
          aria-label="智能集合"
          value={active?.name ?? ''}
          onChange={(e) => {
            const s = p.searches.find((saved) => saved.name === e.target.value);
            setQuery(s?.query ?? '');
            setCategory(s?.category ?? '');
            setTag(s?.tag ?? '');
          }}
        >
          <option value="">智能集合</option>
          {p.searches.map((s) => (
            <option key={s.name}>{s.name}</option>
          ))}
        </select></span>
        {collection === null ? (
          <button type="button" disabled={!!error} onClick={() => setCollection('')}>
            <SaveIcon size={14} aria-hidden="true" className="lib-action-glyph" /> 保存集合
          </button>
        ) : (
          <form
            className="lib-row"
            onSubmit={(e) => {
              e.preventDefault();
              const name = collection.trim();
              if (name) {
                save({
                  searches: [
                    ...p.searches.filter((s) => s.name !== name),
                    { name, query, tag, category },
                  ],
                });
                setCollection(null);
              }
            }}
          >
            <input
              autoFocus
              maxLength={80}
              placeholder="集合名称"
              value={collection}
              onChange={(e) => setCollection(e.target.value)}
            />
            <button type="submit" disabled={!collection.trim() || !!error}>
              <SaveIcon size={14} aria-hidden="true" className="lib-action-glyph" /> 保存
            </button>
            <button type="button" onClick={() => setCollection(null)}>
              <XIcon size={14} aria-hidden="true" className="lib-action-glyph" /> 取消
            </button>
          </form>
        )}
        {active && (
          <button
            type="button"
            onClick={() => save({ searches: p.searches.filter((s) => s !== active) })}
          >
            <TrashIcon size={14} aria-hidden="true" className="lib-action-glyph" /> 删除集合
          </button>
        )}
        {filterCount > 0 && (
          <button type="button" onClick={() => { setCategory(''); setTag(''); }}>
            <XIcon size={14} aria-hidden="true" className="lib-action-glyph" /> 清空类型和标签
          </button>
        )}
      </div>
    </CommandMenu>
  );

  return (
    <>
    <FileBrowserView
      items={browserItems}
      ctx={kernel}
      bridge={kernel.bridge}
      marqueeEnabled
      blankDoubleClickUp
      toolbarInAddressBar
      searchHost={searchHost}
      searchTestId="library-title-search"
      searchScopeLabel="当前项目"
      toolbarTrailingSlot={filters}
      subHeaderSlot={
        selectedIds.size > 1 ? (
          <div className="lib-row" style={{ padding: '4px 8px' }}>
            <small>已选 {selectedIds.size} 项</small>
            <input
              placeholder="批量添加标签（逗号分隔）"
              value={batchTag}
              onChange={(e) => setBatchTag(e.target.value)}
            />
            <button
              type="button"
              disabled={!batchTag.trim()}
              onClick={() => {
                const newTags = batchTag
                  .split(/[,，]/)
                  .map((t) => t.trim())
                  .filter(Boolean);
                const next = { ...p.fileTags };
                for (const id of selectedIds) {
                  if (id.startsWith('dir:')) continue;
                  const existing = Object.hasOwn(next, id) ? next[id]! : [];
                  next[id] = [...new Set([...existing, ...newTags])];
                }
                save({ fileTags: next });
                setBatchTag('');
                report(`已为选中文件添加标签`);
              }}
            >
              <PlusIcon size={14} aria-hidden="true" className="lib-action-glyph" /> 添加标签
            </button>
            {p.archive && (
              <button
                type="button"
                onClick={() => {
                  const filesToMark = [...selectedIds].filter((id) => !id.startsWith('dir:'));
                  const nextMarked = [...new Set([...(p.markedRemove ?? []), ...filesToMark])];
                  save({ markedRemove: nextMarked });
                  report(`已标记 ${filesToMark.length} 项下版移除`);
                }}
              >
                <MinusIcon size={14} aria-hidden="true" className="lib-action-glyph" /> 批量标记下版移除
              </button>
            )}
            <button
              type="button"
              onClick={() => {
                setSelection({ scope, ids: new Set(), primary: undefined });
                select(undefined);
              }}
            >
              <XIcon size={14} aria-hidden="true" className="lib-action-glyph" /> 清除选择
            </button>
          </div>
        ) : undefined
      }
      navigation={{
        currentPath: directory,
        breadcrumbs,
        canGoBack: nav.canGoBack,
        canGoForward: nav.canGoForward,
        canGoUp: true,
        historyEntries: nav.entries,
        historyIndex: nav.index,
        placeholder: '输入项目内相对路径…',
        onGoBack: () => {
          nav.goBack();
          select(undefined);
        },
        onGoForward: () => {
          nav.goForward();
          select(undefined);
        },
        onGoUp: () => {
          if (!directory) {
            back();
            return;
          }
          const parts = directory.split('/').filter(Boolean);
          parts.pop();
          navigateDirectory(parts.join('/'));
        },
        onNavigate: navigateDirectory,
        onSelectHistoryIndex: (idx) => {
          nav.goToIndex(idx);
          select(undefined);
        },
        onListSubfolders: listSubfolders,
        onCopyPath: (rel) => {
          const full = rel ? join(p.path, rel) : p.path;
          void navigator.clipboard
            ?.writeText(full)
            .then(() => report('已复制路径'))
            .catch((err) => report(String(err)));
        },
      }}
      viewMode={viewMode}
      onViewModeChange={setViewMode}
      availableViews={['details', 'grid', 'masonry', 'justified', 'list']}
      sortBy={sortBy}
      onSortByChange={setSortBy}
      sortDir={sortDir}
      onSortDirChange={setSortDir}
      groupBy={group}
      onGroupByChange={(next) => {
        setGroup(next);
        nav.reset('');
        select(undefined);
      }}
      availableGroups={['browse', 'folder', 'time', 'type', 'name', 'none']}
      disableInternalQueryFilter={true}
      query={query}
      onQueryChange={setQuery}
      searchPlaceholder="搜索文件、文件夹、标签…"
      zoom={zoom}
      onZoomChange={setZoom}
      selectedIds={selectedIds}
      onSelectionChange={(ids, picked) => {
        const first = picked.find(item => !item.isDir)?.raw as Entry | undefined;
        setSelection({ scope, ids, primary: first?.relPath });
        select(first);
      }}
      onOpenFolder={(item) => {
        if (isDirItemRaw(item.raw)) {
          navigateDirectory(item.raw.targetRel);
        }
      }}
      onItemDoubleClick={(item) => {
        if (isDirItemRaw(item.raw)) {
          navigateDirectory(item.raw.targetRel);
          return;
        }
        const entry = item.raw as Entry | undefined;
        if (entry) action(entry, false);
      }}
      onQuickLook={(item) => {
        if (isDirItemRaw(item.raw)) {
          navigateDirectory(item.raw.targetRel);
          return;
        }
        const entry = item.raw as Entry | undefined;
        if (entry) action(entry, false);
      }}
      onItemContextMenu={(item, event) => {
        if (isDirItemRaw(item.raw)) return;
        const entry = item.raw as Entry | undefined;
        if (!entry) return;
        select(entry);
        setCtxMenu({ entry, x: event.clientX, y: event.clientY });
      }}
      onNativeFileDrag={(items) => {
        // Archive folders can mix edited local files with offline members.
        // Use the complete project index, including items hidden by the current filter.
        const folders = new Set(items.filter(item => item.isDir).map(item => item.relPath!));
        const prefix = directory ? directory + '/' : '';
        const folderFiles: string[] = [];
        const archived = new Set<string>();
        if (folders.size) {
          const parent = (file: Entry) => file.relPath.startsWith(prefix)
            ? prefix + file.relPath.slice(prefix.length).split('/', 1)[0]
            : '';
          for (const file of p.files) {
            if (!file.offline) continue;
            const dirPath = parent(file);
            if (folders.has(dirPath)) archived.add(dirPath);
          }
          if (archived.size) {
            for (const file of p.files) {
              if (archived.has(parent(file))) folderFiles.push(file.relPath);
            }
          }
        }
        const offline = archived.size > 0 || items.some(item => item.offline);
        if (offline) report('正在准备归档文件…');
        void kernel.bridge.invoke(IPC_COMMANDS.LIBRARY_DRAG, {
          root: p.path, rels: items.map(item => item.relPath!), offline,
          ...(folderFiles.length ? { folderFiles } : {}),
        }).then(dropped => {
          if (offline) report(dropped ? '归档文件已交给目标程序' : '已取消拖动');
        }).catch(err => report(String(err)));
      }}
      onItemDragStart={(item, _all, e) => {
        if (isDirItemRaw(item.raw)) return;
        const f = item.raw as Entry | undefined;
        if (!f) return;
        if (isDesktop) {
          e.preventDefault();
          report('当前平台不支持原生文件拖放');
        } else if (f.blob) {
          e.dataTransfer.effectAllowed = 'copy';
          const url = URL.createObjectURL(f.blob);
          e.dataTransfer.setData(
            'DownloadURL',
            `${f.blob.type || 'application/octet-stream'}:${f.blob.name}:${url}`,
          );
          setTimeout(() => URL.revokeObjectURL(url), 60000);
        }
      }}
      renderItemMeta={(item) => {
        if (isDirItemRaw(item.raw)) {
          const targetRel = item.raw.targetRel;
          return (
            <>
              {item.badge ? (
                <span className="fl-fb-card-sub lib-file-state">{item.badge}</span>
              ) : null}
              {p.archive && onCheckoutFolder && isDesktop ? (
                <span className="fl-fb-card-sub">
                  <button
                    type="button"
                    disabled={!!checkoutBlockReason}
                    title={checkoutBlockReason || `检出整个文件夹「${targetRel}」到工作区`}
                    onClick={(e) => {
                      e.stopPropagation();
                      onCheckoutFolder(targetRel);
                    }}
                  >
                    <FolderInputIcon size={14} aria-hidden="true" className="lib-action-glyph" /> 检出
                  </button>
                </span>
              ) : null}
            </>
          );
        }
        const f = item.raw as Entry | undefined;
        if (!f) return null;
        const fileTags = Object.hasOwn(p.fileTags, f.relPath) ? p.fileTags[f.relPath] : [];
        return (
          <>
            {item.badge ? (
              <span className="fl-fb-card-sub lib-file-state">{item.badge}</span>
            ) : null}
            {fileTags.length > 0 ? (
              <span className="fl-fb-card-sub">{fileTags.join(' · ')}</span>
            ) : null}
          </>
        );
      }}
      resetKey={`${p.path}:${group}:${directory}`}
      emptyTitle={error ? error.message : '没有符合条件的文件'}
      showStatusBar={true}
    />
    {ctxMenu && (
      <div
        className="fl-context-menu-backdrop"
        onMouseDown={(e) => {
          if (e.target === e.currentTarget) setCtxMenu(null);
        }}
      >
        <div
          className="fl-context-menu"
          role="menu"
          aria-label="项目库文件菜单"
          style={{
            position: 'fixed',
            left: Math.max(8, Math.min(ctxMenu.x, (typeof window !== 'undefined' ? window.innerWidth : 1200) - 224)),
            top: Math.max(8, Math.min(ctxMenu.y, (typeof window !== 'undefined' ? window.innerHeight : 800) - 240)),
            zIndex: 1200,
          }}
          onKeyDown={(e) => {
            if (e.key === 'Escape') setCtxMenu(null);
          }}
        >
        <button
          type="button"
          role="menuitem"
          className="fl-context-menu-item"
          onClick={() => {
            const target = ctxMenu.entry;
            setCtxMenu(null);
            action(target, false);
          }}
        >
          <EyeIcon size={14} aria-hidden="true" className="lib-action-glyph" /> 快速预览
        </button>
        {!p.path.startsWith('web://') && (
          <button
            type="button"
            role="menuitem"
            className="fl-context-menu-item"
            onClick={() => {
              const target = ctxMenu.entry;
              setCtxMenu(null);
              const parent = folder(target.relPath);
              kernel.emit('nav:open-browse', {
                path: parent ? join(p.path, parent) : p.path,
                newTab: true,
              });
            }}
          >
            <FolderOpenIcon size={14} aria-hidden="true" className="lib-action-glyph" /> 在浏览中打开所在目录
          </button>
        )}
        {mediaCategoryOf(ctxMenu.entry.relPath) === 'image' && (
          <button
            type="button"
            role="menuitem"
            className="fl-context-menu-item"
            onClick={() => {
              const rel = ctxMenu.entry.relPath;
              setCtxMenu(null);
              save({ cover: rel, manualCover: true });
              report('已设为项目封面');
            }}
          >
            <ImageIcon size={14} aria-hidden="true" className="lib-action-glyph" /> 设为项目封面
          </button>
        )}
        <button
          type="button"
          role="menuitem"
          className="fl-context-menu-item"
          onClick={() => {
            const target = ctxMenu.entry;
            setCtxMenu(null);
            addToShelf([
              {
                path: join(p.path, target.relPath),
                name: leaf(target.relPath),
                isDir: false,
                source: 'library',
              },
            ]);
            report('已加入收集篮');
          }}
        >
          <ArchiveIcon size={14} aria-hidden="true" className="lib-action-glyph" /> 加入收集篮
        </button>
        <button
          type="button"
          role="menuitem"
          className="fl-context-menu-item"
          onClick={() => {
            const rel = ctxMenu.entry.relPath;
            setCtxMenu(null);
            void navigator.clipboard?.writeText(rel).then(() => report('已复制相对路径'));
          }}
        >
          <CopyIcon size={14} aria-hidden="true" className="lib-action-glyph" /> 复制相对路径
        </button>
        {p.archive && !p.delta?.added.some((a) => a.relPath === ctxMenu.entry.relPath) && (
          <button
            type="button"
            role="menuitem"
            className="fl-context-menu-item"
            onClick={() => {
              const rel = ctxMenu.entry.relPath;
              setCtxMenu(null);
              const cur = p.markedRemove ?? [];
              save({
                markedRemove: cur.includes(rel) ? cur.filter((r) => r !== rel) : [...cur, rel],
              });
            }}
          >
            {p.markedRemove?.includes(ctxMenu.entry.relPath) ? <UndoIcon size={14} aria-hidden="true" className="lib-action-glyph" /> : <MinusIcon size={14} aria-hidden="true" className="lib-action-glyph" />} {p.markedRemove?.includes(ctxMenu.entry.relPath) ? '取消下版移除标记' : '标记下版移除'}
          </button>
        )}
        </div>
      </div>
    )}
    </>
  );
}
