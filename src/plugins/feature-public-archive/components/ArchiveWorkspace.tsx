import { useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import type { WorkspaceComponentProps } from '@core/services/workspace.service';
import { WorkspaceFrame } from '@core/shell/WorkspaceFrame';
import { RailToggle } from '@core/shell/WorkspaceControls';
import { WorkspaceOutlet, useActiveWorkspaceId } from '@core/shell/WorkspaceScope';
import {
  FileBrowserView,
  formatFileSize,
  getFileStem,
  useNavigationHistory,
} from '@core/file-browser';
import { useFileOperations } from '@core/file-tools/useFileOperations';
import { useExternalFileDrop } from '@core/file-tools/externalDrop';
import { dragPaths } from '@core/file-tools/nativeDrag';
import {
  FolderInputIcon,
  FolderOpenIcon,
  FolderIcon,
  LayersIcon,
  PlusIcon,
  TagIcon,
  RotateCwIcon,
  GridIcon,
  SparklesIcon,
  XIcon,
} from '@shared/icons';
import { IPC_COMMANDS } from '@shared/protocol';
import type { PublicArchiveEntry } from '@shared/domain';
import {
  archiveItem,
  archiveListing,
  entryIdsFor,
  assetType,
  LIBRARY,
  ALL,
  TYPES,
} from '../logic/archiveBrowser';
import { EntryForm, LabelForm, type ArchiveDraft } from './ArchiveForms';
import { ArchiveInspector } from './ArchiveInspector';
import './ArchiveWorkspace.css';

export function ArchiveWorkspace({ ctx, searchHost }: WorkspaceComponentProps) {
  const service = ctx.publicArchive!;
  const store = useSyncExternalStore(service.subscribe, service.getStore);
  const loadError = useSyncExternalStore(service.subscribe, service.getLoadError);
  const ops = useFileOperations();
  const active = useActiveWorkspaceId() === 'archive';
  const desktop = ctx.bridge.isTauri();
  const [left, setLeft] = useState(true);
  const [right, setRight] = useState(true);
  const [type, setType] = useState('');
  const [group, setGroup] = useState<string | null>(null);
  const [tag, setTag] = useState('');
  const [ext, setExt] = useState('');
  const [query, setQuery] = useState('');
  const [busy, setBusy] = useState(false);
  const [editor, setEditor] = useState<ArchiveDraft | 'labels' | 'remove' | null>(null);
  const [selection, setSelection] = useState(new Set<string>());
  const nav = useNavigationHistory('');
  const directory = nav.currentPath;
  const previousFolder = useRef(store.storageDir);
  useLayoutEffect(() => {
    if (previousFolder.current === store.storageDir) return;
    previousFolder.current = store.storageDir;
    nav.reset('');
    setSelection(new Set());
    setEditor(null);
    setGroup(null);
    setTag('');
    setType('');
    setExt('');
    setQuery('');
  }, [store.storageDir, nav.reset]);
  const parts = directory.split('/').filter(Boolean);
  const files = useMemo(() => store.entries.map(archiveItem), [store]);
  const collectionNames = useMemo(
    () => [...new Set(store.entries.flatMap((e) => (e.collection ? [e.collection] : [])))],
    [store],
  );
  const formats = useMemo(
    () => [...new Set(files.map((item) => item.ext).filter(Boolean))].sort(),
    [files],
  );
  const counts = useMemo(() => {
    const map = new Map<string, number>();
    for (const file of files) {
      const key = assetType(file);
      map.set(key, (map.get(key) ?? 0) + 1);
    }
    return map;
  }, [files]);
  const { items, error } = useMemo(
    () => archiveListing(files, { directory, type, group, tag, ext, query }),
    [files, directory, type, group, tag, ext, query],
  );
  const selected = useMemo(
    () => items.filter((item) => selection.has(item.id)),
    [items, selection],
  );
  const ids = useMemo(() => entryIdsFor(selected, files), [selected, files]);
  const filters = !!(type || tag || ext || query || group !== null);
  const ready = !!store.storageDir && !loadError;
  const clearSelection = () => {
    setSelection(new Set());
    setEditor(null);
  };
  const clear = () => {
    setGroup(null);
    setTag('');
    setType('');
    setExt('');
    setQuery('');
    clearSelection();
  };
  const navigate = (path: string) => {
    clear();
    nav.navigate(path);
  };
  const show = (value: typeof editor) => {
    setRight(true);
    setEditor(value);
  };
  const run = async (action: () => Promise<unknown>) => {
    if (busy) return;
    setBusy(true);
    try {
      await action();
    } catch (err) {
      ctx.ui.pushToast(err instanceof Error ? err.message : String(err), 'error');
    } finally {
      setBusy(false);
    }
  };
  const choose = () =>
    run(async () => {
      if (await service.selectDirectory()) {
        clear();
        nav.reset('');
      }
    });
  const receive = async (paths?: string[], targetGroup = group, targetTag = tag) => {
    if (!ready && !(await service.selectDirectory())) return;
    const count = await service.importFiles(paths, targetGroup ?? '', targetTag ? [targetTag] : []);
    if (count) {
      const latest = service.getEntries()[0]?.collection;
      clear();
      nav.reset(latest ? LIBRARY + '/' + latest : '');
      ctx.ui.pushToast(`已收录 ${count} 项`, 'success');
    } else if (paths?.length) ctx.ui.pushToast('没有可导入的项目', 'warning');
  };
  const addFolder = () =>
    run(async () => {
      const result = await ctx.bridge.invoke(IPC_COMMANDS.HOST_PICK_DIRECTORY, {
        title: '选择整套资料文件夹',
      });
      if (result.path) await receive([result.path]);
    });
  const paste = () =>
    run(async () => {
      const result = await ctx.bridge.invoke(IPC_COMMANDS.FS_CLIPBOARD_GET, {});
      const paths = result.paths.length ? result.paths : ops.clipboard?.paths;
      if (!paths?.length) throw new Error('请先复制文件或文件夹');
      await receive([...paths]);
    });
  useExternalFileDrop(desktop && active, target => target.kind === 'archive', (paths, target) => {
    if (busy) { ctx.ui.pushToast('正在收录上一批文件，请完成后再拖入。', 'warning'); return; }
    if (target.kind === 'archive')
      void run(() =>
        receive(paths, target.element.dataset.group ?? group, target.element.dataset.tag ?? tag),
      );
  });
  const up = () => navigate(parts.slice(0, -1).join('/'));
  const folderButton = (
    <button
      type="button"
      className="fl-bw-btn"
      disabled={busy || !desktop}
      onClick={choose}
      title="已有档案将直接打开，新文件夹会复制当前档案"
    >
      <FolderOpenIcon size={15} />
      {store.storageDir ? '更换文件夹' : '选择档案文件夹'}
    </button>
  );
  const controls = (
    <div className="fl-bw-cmd-group">
      <RailToggle
        side="left"
        label="档案导航"
        className="fl-bw-btn"
        open={left}
        onToggle={() => setLeft(!left)}
      />
      <button
        className="fl-bw-btn fl-bw-btn-accent"
        disabled={!desktop || busy}
        onClick={() => void run(() => receive())}
      >
        <PlusIcon size={15} />
        导入素材
      </button>
      <button className="fl-bw-btn" disabled={!desktop || busy} onClick={addFolder}>
        <FolderInputIcon size={15} />
        导入资料夹
      </button>
      <button className="fl-bw-btn" disabled={!desktop || busy} onClick={paste}>
        <LayersIcon size={14} />
        粘贴导入
      </button>
      <button
        className="fl-bw-btn"
        disabled={busy || (desktop && !ready)}
        onClick={() => show('labels')}
      >
        <TagIcon size={14} />
        分组和标签
      </button>
      <button
        className="fl-bw-btn"
        disabled={busy || (desktop && !ready)}
        onClick={() =>
          show({
            title: '',
            kind: 'palette',
            category: group ?? '',
            tags: tag ? [tag] : [],
            sourcePath: null,
            paletteColors: ['#1d4ed8', '#f59e0b', '#111827'],
          })
        }
      >
        <SparklesIcon size={14} />
        新建配色
      </button>
      {folderButton}
      <button
        className="fl-bw-btn"
        aria-label="刷新全局档案"
        title="刷新全局档案"
        disabled={busy}
        onClick={() => void run(service.reload)}
      >
        <RotateCwIcon size={14} />
      </button>
    </div>
  );
  const sidebar = (
    <aside className="fl-bw-sidebar" aria-label="档案导航">
      <button
        className="fl-archive-link"
        aria-pressed={!directory && !filters}
        onClick={() => navigate('')}
      >
        <GridIcon size={15} />
        {ALL}
        <small>{files.length}</small>
      </button>
      <button
        className="fl-archive-link"
        aria-pressed={directory === LIBRARY}
        onClick={() => navigate(LIBRARY)}
      >
        <FolderInputIcon size={15} />
        {LIBRARY}
        <small>{collectionNames.length}</small>
      </button>
      {collectionNames.map((name) => (
        <button
          key={name}
          className="fl-archive-link is-child"
          aria-pressed={parts[1] === name}
          onClick={() => navigate(LIBRARY + '/' + name)}
        >
          <FolderIcon size={14} />
          <span>{name}</span>
        </button>
      ))}
      <div className="fl-bw-sidebar-title">素材类型</div>
      {TYPES.map((key) => (
        <button
          className="fl-archive-link"
          key={key}
          aria-pressed={type === key}
          onClick={() => {
            clearSelection();
            setType(type === key ? '' : key);
            setExt('');
          }}
        >
          {key}
          <small>{counts.get(key) ?? 0}</small>
        </button>
      ))}
      <div className="fl-bw-sidebar-title">分组</div>
      {['', ...(store.groups ?? [])].map((name) => (
        <button
          data-drop-archive=""
          data-group={name}
          className="fl-archive-link"
          key={name}
          aria-pressed={group === name}
          onClick={() => {
            clearSelection();
            setGroup(group === name ? null : name);
          }}
        >
          <LayersIcon size={14} />
          {name || '未分组'}
        </button>
      ))}
      <div className="fl-bw-sidebar-title">标签</div>
      <div className="fl-pa-tags">
        {store.tags?.map((name) => (
          <button
            data-drop-archive=""
            data-tag={name}
            key={name}
            className="fl-bw-btn"
            aria-pressed={tag === name}
            onClick={() => {
              clearSelection();
              setTag(tag === name ? '' : name);
            }}
          >
            {name}
          </button>
        ))}
      </div>
      <WorkspaceOutlet region="left" />
    </aside>
  );
  const detail = (
    <aside className="fl-bw-preview" aria-label="档案详情">
      <div className="fl-bw-preview-header">
        <strong>{editor ? '管理档案' : '档案详情'}</strong>
      </div>
      <div className="fl-bw-preview-body">
        {editor === 'labels' ? (
          <LabelForm service={service} run={run} onCancel={clear} />
        ) : editor === 'remove' ? (
          <>
            <strong>移除 {ids.length} 个档案条目？</strong>
            <p>
              只从档案清单移除，不删除磁盘文件或已有项目引用。以后复制整套资料夹时，仍会复制实际目录中的全部内容。
            </p>
            <div className="fl-archive-row">
              <button
                className="fl-bw-btn"
                disabled={!ids.length || busy}
                onClick={() =>
                  void run(async () => {
                    await service.updateSelection(ids, 'remove');
                    clearSelection();
                  })
                }
              >
                确认移除
              </button>
              <button className="fl-bw-btn" onClick={() => setEditor(null)}>
                取消
              </button>
            </div>
          </>
        ) : editor ? (
          <EntryForm
            service={service}
            draft={editor}
            run={run}
            onCancel={() => setEditor(null)}
            onSaved={() => {
              setEditor(null);
              if (!editor.id) navigate('');
            }}
          />
        ) : (
          <ArchiveInspector
            key={selected.map((i) => i.id).join('|')}
            ctx={ctx}
            selected={selected}
            ids={ids}
            run={run}
            edit={show}
            remove={() => show('remove')}
            navigate={navigate}
          />
        )}
        <WorkspaceOutlet region="right" />
      </div>
    </aside>
  );
  const center = (
    <div className="fl-bw-center">
      <FileBrowserView
        showStatusBar={false}
        ctx={ctx}
        bridge={ctx.bridge}
        items={items}
        marqueeEnabled
        availableViews={['grid', 'details', 'list', 'masonry', 'justified']}
        searchHost={searchHost}
        query={query}
        onQueryChange={(value) => {
          clearSelection();
          setQuery(value);
        }}
        searchPlaceholder={parts[1] ? `搜索 ${parts[1]} 内的资料…` : '搜索名称、分组、标签、备注…'}
        disableInternalQueryFilter
        error={loadError || error?.message || null}
        emptyTitle={
          !desktop
            ? '请使用桌面端管理本地档案'
            : !ready
              ? '选择全局档案的存储位置'
              : filters
                ? '没有符合条件的档案'
                : parts.length > 1
                  ? '此目录为空'
                  : directory
                    ? '导入整套资料文件夹'
                    : '导入第一份素材'
        }
        emptyDescription={
          !ready
            ? '素材副本、分组和标签将保存在指定文件夹中。'
            : parts.length > 1 && !filters
              ? '此资料目录没有可显示的内容。可通过地址栏返回上级。'
              : directory
                ? '例如酒店平面图和场地照片。拖入整个文件夹即可保留目录结构。'
                : '拖入文件或文件夹，或使用上方的导入按钮。'
        }
        emptyActionSlot={desktop && !ready ? folderButton : undefined}
        navigation={{
          currentPath: directory,
          breadcrumbs: [
            { label: ALL, path: '' },
            ...parts.map((label, index) => ({ label, path: parts.slice(0, index + 1).join('/') })),
          ],
          editable: false,
          canGoBack: nav.canGoBack,
          canGoForward: nav.canGoForward,
          canGoUp: !!directory,
          onGoBack: () => {
            clear();
            nav.goBack();
          },
          onGoForward: () => {
            clear();
            nav.goForward();
          },
          onGoUp: up,
          onNavigate: navigate,
        }}
        toolbarTrailingSlot={
          <div className="fl-archive-row">
            <select
              aria-label="文件格式"
              value={ext}
              onChange={(e) => {
                clearSelection();
                setExt(e.target.value);
              }}
            >
              <option value="">全部格式</option>
              {formats.map((f) => (
                <option key={f} value={f}>
                  {f.toUpperCase()}
                </option>
              ))}
            </select>
            {filters && (
              <button type="button" className="fl-bw-btn" onClick={clear}>
                <XIcon size={13} />
                清除筛选
              </button>
            )}
          </div>
        }
        resetKey={JSON.stringify([directory, group, tag, type, ext, query, store.storageDir])}
        selectedIds={selection}
        onSelectionChange={(next) => {
          setEditor(null);
          setSelection(next);
        }}
        onOpenFolder={(item) => navigate(item.relPath!)}
        onOpenItem={(item) =>
          item.path ? ops.handleOpenItem(item) : show(item.raw as PublicArchiveEntry)
        }
        onQuickLook={(item) => (item.path ? ops.handleQuickLook(item) : setRight(true))}
        systemQuickLook
        onShowProperties={() => setRight(true)}
        onItemContextMenu={() => {
          setRight(true);
          setEditor(null);
        }}
        onCopyItems={(chosen) => ops.handleCopyItems(chosen.filter((i) => i.path))}
        onPaste={paste}
        onDeleteItems={() => show('remove')}
        onNativeFileDrag={(chosen) => {
          if (chosen.some((item) => !item.path)) {
            ctx.ui.pushToast(
              '配色等无本地文件的条目不能拖到其他程序，请仅选本地文件或目录',
              'warning',
            );
            return;
          }
          dragPaths(
            ctx,
            chosen.map((item) => item.path),
          );
        }}
        onRenameItem={async (item, name) => {
          const entry = item.raw as PublicArchiveEntry | undefined;
          if (entry)
            await run(() =>
              service.upsertEntry(
                {
                  ...entry,
                  title:
                    item.ext && name.toLowerCase().endsWith('.' + item.ext)
                      ? getFileStem(name)
                      : name,
                },
                { storageDir: store.storageDir ?? null, original: entry },
              ),
            );
          else if (item.relPath?.split('/').length === 2)
            await run(() =>
              service.updateSelection(entryIdsFor([item], files), { collection: name.trim() }),
            );
          else ctx.ui.pushToast('请在资料库根目录重命名整套资料', 'info');
        }}
        renderItemMeta={(item) => {
          const entry = item.raw as PublicArchiveEntry | undefined;
          if (!entry) return null;
          return entry.paletteColors ? (
            <span className="fl-pa-swatches">
              {entry.paletteColors.map((color, i) => (
                <span key={i} className="fl-pa-swatch" style={{ backgroundColor: color }} />
              ))}
            </span>
          ) : (
            <span className="fl-fb-card-sub">
              {[
                item.ext.toUpperCase() || assetType(item),
                entry.collection,
                entry.category,
                ...entry.tags,
              ]
                .filter(Boolean)
                .join(' · ')}
            </span>
          );
        }}
      />
    </div>
  );
  return (
    <div className="fl-bw-shell fl-archive" data-drop-archive="" aria-busy={busy}>
      <WorkspaceFrame
        layout="browser"
        toolbar={controls}
        toolbarEnd={
          <RailToggle
            className="fl-bw-btn"
            side="right"
            label="档案详情"
            open={right}
            onToggle={() => setRight(!right)}
          />
        }
        left={left && { label: '档案导航', content: sidebar }}
        center={center}
        right={right && { label: '档案详情', content: detail }}
        status={
          <>
            <span>
              {busy
                ? '正在处理档案…'
                : `全局档案 · ${files.length} 项 · ${collectionNames.length} 套资料`}
            </span>
            <span>
              显示 {items.length} 项 · 已选 {selected.length} 项
            </span>
            <span className="fl-archive-status" title={store.storageDir ?? undefined}>
              {store.storageDir}
            </span>
            <span>{formatFileSize(files.reduce((sum, item) => sum + item.size, 0))}</span>
          </>
        }
      />
    </div>
  );
}
