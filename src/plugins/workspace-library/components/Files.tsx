import { useCallback, useContext, useMemo, useState } from 'react';
import {
  FileBrowserView,
  useNavigationHistory,
  type BreadcrumbSegment,
  type FileBrowserGroupBy,
  type FileBrowserItem,
  type FileBrowserSortDir,
  type FileBrowserSortField,
  type FileBrowserViewMode,
} from '@core/file-browser';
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
  select,
  selected,
  save,
  action,
  report,
  back,
  onCheckoutFolder,
}: {
  p: Project;
  selected?: Entry;
  select: (f?: Entry) => void;
  save: (patch: Partial<Project>) => void;
  action: (f: Entry, menu: boolean) => void;
  report: (message: string) => void;
  back: () => void;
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
  const [viewMode, setViewMode] = useState<FileBrowserViewMode>('grid');
  const [zoom, setZoom] = useState(150);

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
          badge = '仅在归档中';
          badgeTone = 'muted';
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

  const selectedIds = useMemo(
    () => (selected ? new Set([selected.relPath]) : new Set<string>()),
    [selected],
  );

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

  const filterSlot = (
    <>
      <button type="button" onClick={back}>
        ‹ 项目卡片
      </button>
      <select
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
      </select>
      <select aria-label="文件标签" value={tag} onChange={(e) => setTag(e.target.value)}>
        <option value="">全部标签</option>
        {[...new Set(Object.values(p.fileTags).flat())].map((t) => (
          <option key={t}>{t}</option>
        ))}
      </select>
      <select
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
      </select>
      {collection === null ? (
        <button type="button" disabled={!!error} onClick={() => setCollection('')}>
          保存集合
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
            保存
          </button>
          <button type="button" onClick={() => setCollection(null)}>
            取消
          </button>
        </form>
      )}
      {active && (
        <button
          type="button"
          onClick={() => save({ searches: p.searches.filter((s) => s !== active) })}
        >
          删除集合
        </button>
      )}
    </>
  );

  return (
    <FileBrowserView
      items={browserItems}
      ctx={kernel}
      bridge={kernel.bridge}
      filterSlot={filterSlot}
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
      onSelectionChange={(_, picked) => {
        const first = picked[0];
        if (!first || first.isDir || isDirItemRaw(first.raw)) {
          select(undefined);
          return;
        }
        select(first.raw as Entry | undefined);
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
      onItemContextMenu={(item) => {
        if (isDirItemRaw(item.raw)) return;
        const entry = item.raw as Entry | undefined;
        if (entry) action(entry, true);
      }}
      onItemDragStart={(item, _all, e) => {
        if (isDirItemRaw(item.raw)) return;
        const f = item.raw as Entry | undefined;
        if (!f) return;
        if (isDesktop) {
          e.preventDefault();
          if (f.offline) report('正在准备归档文件，请保持按住鼠标');
          void kernel.bridge
            .invoke(IPC_COMMANDS.LIBRARY_DRAG, { root: p.path, rel: f.relPath })
            .then(() => report('拖动结束'))
            .catch((err) => report(String(err)));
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
                    title={`检出整个文件夹「${targetRel}」到工作区`}
                    onClick={(e) => {
                      e.stopPropagation();
                      onCheckoutFolder(targetRel);
                    }}
                  >
                    检出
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
  );
}
