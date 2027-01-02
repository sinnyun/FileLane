import { FileBrowserView, useNavigationHistory } from '@core/file-browser';
import { Operations } from '@core/file-tools/useFileOperations';
import { dragPaths } from '@core/file-tools/nativeDrag';
import { openSystemQuickLook } from '@core/services/quickLook';
import { archiveItem, archiveListing, LIBRARY } from '../logic/archiveBrowser';
import { quickDropTarget } from '../logic/quickDrop';
import { ArchiveProjectActions, applyArchiveItems } from './ArchiveProjectActions';
import { useContext, useLayoutEffect, useMemo, useState, useSyncExternalStore } from 'react';
import type { Context } from 'cordis';
import { FloatingPanel } from '@core/floating-panel';
import {
  GridIcon,
  ImageIcon,
  LayersIcon,
  PlusIcon,
  RotateCwIcon,
  PencilIcon,
  FolderOpenIcon,
  SparklesIcon,
} from '@shared/icons';
import type { PublicArchiveKind, PublicArchiveEntry } from '@shared/domain';
import { IPC_COMMANDS } from '@shared/protocol';
import { EntryForm, type ArchiveDraft } from './ArchiveForms';
import { useTemplateScanner } from './TemplateScannerPicker';
import type { PublicArchiveTab, PublicArchiveService } from '../types';
import './PublicArchivePanel.css';

const TABS: readonly { id: PublicArchiveTab; label: string }[] = [
  { id: 'all', label: '全部' },
  { id: 'asset', label: '素材' },
  { id: 'template', label: 'CDR / TraceDraw 模板' },
  { id: 'palette', label: '配色方案' },
];

function KindIcon({ kind }: { kind: PublicArchiveKind }) {
  if (kind === 'asset') return <ImageIcon size={15} aria-hidden="true" />;
  if (kind === 'template') return <LayersIcon size={15} aria-hidden="true" />;
  return <SparklesIcon size={15} aria-hidden="true" />;
}

export function PublicArchiveToolbarButton({ ctx }: { ctx: Context }) {
  const service = ctx.publicArchive;
  const open = useSyncExternalStore(
    (cb) => service?.subscribe(cb) ?? (() => {}),
    () => service?.isOpen() ?? false,
    () => false,
  );
  if (!service) return null;
  return (
    <button
      type="button"
      className={open ? 'fl-btn is-active' : 'fl-btn'}
      aria-pressed={open}
      title="打开或关闭快捷资产库"
      onClick={() => service.togglePanel()}
    >
      <LayersIcon size={14} />
      <span>快捷资产库</span>
    </button>
  );
}

export function PublicArchivePanel({ ctx }: { ctx: Context }) {
  const service = ctx.publicArchive;
  const isOpen = useSyncExternalStore(
    (cb) => service?.subscribe(cb) ?? (() => {}),
    () => service?.isOpen() ?? false,
  );
  const storageDir = useSyncExternalStore(
    (cb) => service?.subscribe(cb) ?? (() => {}),
    () => service?.getStore().storageDir ?? null,
  );
  if (!service || !isOpen) return null;
  return <ArchiveContent key={storageDir ?? ''} ctx={ctx} service={service} />;
}

// Workspace outlets remount on a switch. Keep the current search and selection per library session.
const quickViews = new WeakMap<
  PublicArchiveService,
  {
    storageDir?: string | null;
    activeTab: PublicArchiveTab;
    directory: string;
    query: string;
    group: string;
    tag: string;
    selection: Set<string>;
  }
>();

function ArchiveContent({ ctx, service }: { ctx: Context; service: PublicArchiveService }) {
  const store = useSyncExternalStore(service.subscribe, service.getStore);
  const loadError = useSyncExternalStore(service.subscribe, service.getLoadError);
  const activeTab = useSyncExternalStore(service.subscribe, service.getActiveTab);
  const { entries, storageDir, groups, tags } = store;
  const desktop = ctx.bridge.isTauri();
  const saved = quickViews.get(service);
  const previous =
    saved?.storageDir === storageDir && saved?.activeTab === activeTab ? saved : undefined;
  const [query, setQuery] = useState(previous?.query ?? '');
  const [group, setGroup] = useState(
    previous && groups?.includes(previous.group) ? previous.group : '',
  );
  const [tag, setTag] = useState(previous && tags?.includes(previous.tag) ? previous.tag : '');
  const [draft, setDraft] = useState<ArchiveDraft | null>(null);
  const ops = useContext(Operations);
  const nav = useNavigationHistory(previous?.directory ?? '');
  const [selection, setSelection] = useState(previous?.selection ?? new Set<string>());
  const epoch = useSyncExternalStore(
    (cb) => ctx.canvasState.subscribe(cb),
    () => ctx.canvasState.getDocumentEpoch(),
  );
  const directory = nav.currentPath;
  useLayoutEffect(() => {
    quickViews.set(service, { storageDir, activeTab, directory, query, group, tag, selection });
  }, [service, storageDir, activeTab, directory, query, group, tag, selection]);
  const parts = directory.split('/').filter(Boolean);
  const clearSelection = () => setSelection(new Set());
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const run = async (action: () => Promise<unknown>) => {
    if (busy) return;
    setBusy(true);
    setError('');
    try {
      await action();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };
  const reset = () => {
    setDraft(null);
    clearSelection();
    setError('');
    setQuery('');
    setGroup('');
    setTag('');
  };
  const files = useMemo(
    () =>
      entries.filter((entry) => activeTab === 'all' || entry.kind === activeTab).map(archiveItem),
    [entries, activeTab],
  );
  const { items, error: queryError } = useMemo(
    () => archiveListing(files, { directory, group: group || null, tag, query, type: '', ext: '' }),
    [files, directory, group, tag, query],
  );
  const picked = items.filter((item) => selection.has(item.id));
  const single =
    picked.length === 1 ? (picked[0]?.raw as PublicArchiveEntry | undefined) : undefined;
  const templateScanner = useTemplateScanner(ctx, single?.sourcePath);
  const navigate = (path: string) => {
    reset();
    service.setActiveTab('all');
    nav.navigate(path);
  };
  const copyTarget = quickDropTarget(
    ctx,
    epoch,
    (items, path, projectRoot) =>
      void run(async () => {
        // A quick drop never opens the general replace/merge dialog.
        try {
          await applyArchiveItems(ctx, items, 'copy', path, projectRoot);
        } finally {
          if (path) ops?.bumpRefresh();
        }
      }),
  );

  const handlePickFile = async (kind: 'asset' | 'template') => {
    const picked = await ctx.bridge.invoke(IPC_COMMANDS.PUBLIC_ARCHIVE_PICK_FILE, { kind });
    if (picked.cancelled || !picked.path) return;
    const baseName = picked.path.split(/[\\/]/).pop() ?? picked.path;
    const inspected = await ctx.bridge.invoke(IPC_COMMANDS.PUBLIC_ARCHIVE_INSPECT_FILE, {
      path: picked.path,
      scanTemplate: kind === 'template',
    });
    if (!inspected.exists) throw new Error('无法读取所选文件');
    if (kind === 'template' && !/\.(cdr|tdraw)$/i.test(picked.path)) throw new Error('请选择 CDR 或 TraceDraw 文件');
    setDraft({
      kind,
      title: baseName.replace(/\.[^.]+$/, '') || baseName,
      category: group,
      tags: tag ? [tag] : [],
      sourcePath: picked.path,
      fileMeta: inspected.fileMeta,
      templateSlots: inspected.templateSlots,
      templateScannedAt: inspected.templateSlots ? new Date().toISOString() : undefined,
    });
    if (inspected.scanWarning) ctx.ui.pushToast(inspected.scanWarning, 'warning');
  };

  return (
    <FloatingPanel
      ctx={ctx}
      panelId="public-archive"
      panelData={{ 'data-drop-archive': '', 'data-group': group, 'data-tag': tag }}
      mode="modeless"
      scope="window"
      collapsible
      ariaLabel="快捷资产库"
      header={
        <div className="fl-pa-header-title">
          <LayersIcon size={15} aria-hidden="true" />
          <strong>快捷资产库</strong>
          <span className="fl-pa-count">{entries.length}</span>
        </div>
      }
      initialSize={{ width: 640, height: 520 }}
      minSize={{ width: 380, height: 300 }}
      onClose={() => service.closePanel()}
    >
      <fieldset
        data-drop-archive=""
        data-group={group}
        data-tag={tag}
        className="fl-pa-root"
        disabled={busy}
        aria-busy={busy}
      >
        {desktop && !draft && (!storageDir || !!loadError) && (
          <div className="fl-pa-folder">
            <button
              type="button"
              onClick={() =>
                void run(async () => {
                  if (await service.selectDirectory()) {
                    reset();
                    service.setActiveTab('all');
                  }
                })
              }
            >
              <FolderOpenIcon size={15} />
              {storageDir ? '更换文件夹' : '选择资产库文件夹'}
            </button>
            <small title={storageDir ?? undefined}>
              {storageDir || '选定后，素材、模板、配色和清单都保存在这里。'}
            </small>
          </div>
        )}
        {busy && <small role="status">正在处理…</small>}
        {(error || loadError) && (
          <div className="fl-pa-error" role="alert">
            {error || loadError}
            <button type="button" onClick={() => void run(service.reload)}>
              <RotateCwIcon size={13} /> 刷新资产库
            </button>
          </div>
        )}
        {!loadError &&
          (draft ? (
            <EntryForm
              service={service}
              draft={draft}
              run={run}
              onCancel={() => {
                setError('');
                setDraft(null);
              }}
              onSaved={() => {
                reset();
                nav.reset();
                service.setActiveTab(draft.kind);
              }}
            />
          ) : (
            <>
              <div className="fl-pa-toolbar">
                <div className="fl-pa-tabs" role="tablist" aria-label="资产库分类">
                  {TABS.map((tab) => (
                    <button
                      key={tab.id}
                      type="button"
                      role="tab"
                      aria-selected={!directory && activeTab === tab.id}
                      className={!directory && activeTab === tab.id ? 'is-active' : undefined}
                      onClick={() => {
                        clearSelection();
                        nav.reset();
                        service.setActiveTab(tab.id);
                      }}
                    >
                      {tab.id === 'all' ? (
                        <GridIcon size={14} aria-hidden="true" />
                      ) : (
                        <KindIcon kind={tab.id} />
                      )}{' '}
                      {tab.label}
                    </button>
                  ))}
                  <button
                    type="button"
                    role="tab"
                    aria-selected={!!directory}
                    title="拖出资料文件夹会复制完整磁盘目录，不受当前筛选或索引移除影响"
                    className={directory ? 'is-active' : undefined}
                    onClick={() => navigate(LIBRARY)}
                  >
                    <FolderOpenIcon size={14} />
                    资料库
                  </button>
                </div>
                <input
                  type="search"
                  className="fl-pa-search"
                  placeholder="搜索资产、标签、备注…"
                  aria-label="搜索资产库"
                  value={query}
                  onChange={(event) => {
                    clearSelection();
                    setQuery(event.target.value);
                  }}
                />
              </div>
              <div className="fl-pa-toolbar">
                <select
                  aria-label="筛选分组"
                  value={group}
                  onChange={(event) => {
                    clearSelection();
                    setGroup(event.target.value);
                  }}
                >
                  <option value="">全部分组</option>
                  {groups?.map((g) => (
                    <option key={g}>{g}</option>
                  ))}
                </select>
                <select
                  aria-label="筛选标签"
                  value={tag}
                  onChange={(event) => {
                    clearSelection();
                    setTag(event.target.value);
                  }}
                >
                  <option value="">全部标签</option>
                  {tags?.map((t) => (
                    <option key={t}>{t}</option>
                  ))}
                </select>

                {(query || tag || group) && (
                  <button type="button" onClick={reset}>
                    清除筛选
                  </button>
                )}
              </div>
              {(!desktop || storageDir) && (
                <div className="fl-pa-quick-add">
                  {desktop && (
                    <>
                      <button type="button" onClick={() => void run(() => handlePickFile('asset'))}>
                        <PlusIcon size={13} />
                        添加素材
                      </button>
                      <button
                        type="button"
                        onClick={() => void run(() => handlePickFile('template'))}
                      >
                        <LayersIcon size={13} />
                        添加 CDR / TraceDraw 模板
                      </button>
                    </>
                  )}
                  <button
                    type="button"
                    onClick={() =>
                      setDraft({
                        kind: 'palette',
                        title: '',
                        sourcePath: null,
                        category: group,
                        tags: tag ? [tag] : [],
                        paletteColors: ['#1d4ed8', '#f59e0b', '#111827'],
                      })
                    }
                  >
                    <SparklesIcon size={13} />
                    新建配色方案
                  </button>
                </div>
              )}

              <FileBrowserView
                ctx={ctx}
                bridge={ctx.bridge}
                items={items}
                marqueeEnabled
                availableViews={['grid', 'list', 'details', 'masonry', 'justified']}
                showStatusBar={false}
                showSearchInput={false}
                disableInternalQueryFilter
                error={queryError?.message}
                emptyTitle={
                  desktop && !storageDir
                    ? '请选择资产库文件夹'
                    : parts.length > 1 && !query && !group && !tag
                      ? '此目录为空'
                      : '暂无匹配的资产'
                }
                emptyDescription="将项目文件或文件夹拖到面板中即可收录"
                selectedIds={selection}
                onSelectionChange={setSelection}
                resetKey={JSON.stringify([storageDir, directory, query, group, tag, activeTab])}
                navigation={
                  directory
                    ? {
                        currentPath: directory,
                        editable: false,
                        breadcrumbs: parts.map((label, i) => ({
                          label,
                          path: parts.slice(0, i + 1).join('/'),
                        })),
                        canGoBack: nav.canGoBack,
                        canGoForward: nav.canGoForward,
                        canGoUp: true,
                        onGoBack: () => {
                          reset();
                          nav.goBack();
                        },
                        onGoForward: () => {
                          reset();
                          nav.goForward();
                        },
                        onGoUp: () => navigate(parts.slice(0, -1).join('/')),
                        onNavigate: navigate,
                      }
                    : undefined
                }
                onOpenFolder={(item) => navigate(item.relPath!)}
                onOpenItem={(item) =>
                  item.path
                    ? void run(() =>
                        ctx.bridge.invoke(IPC_COMMANDS.FS_OPEN_ENTRY, { path: item.path }),
                      )
                    : setDraft(item.raw as PublicArchiveEntry)
                }
                onQuickLook={(item) => {
                  if (item.path) void openSystemQuickLook(ctx, item.path);
                }}
                systemQuickLook
                onCopyItems={(items) => ops?.handleCopyItems(items.filter((i) => i.path))}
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
                resolveCopyTarget={copyTarget}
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
                      {[item.ext.toUpperCase(), entry.collection, ...entry.tags]
                        .filter(Boolean)
                        .join(' · ')}
                    </span>
                  );
                }}
              />
              <div className="fl-pa-card-actions">
                {single ? (
                  <>
                    <button type="button" onClick={() => setDraft(single)}>
                      <PencilIcon size={13} />
                      编辑
                    </button>
                    {desktop && single.kind === 'template' && (
                      <>
                      {templateScanner.picker}
                      <button
                        type="button"
                        onClick={() => void run(() => service.scanTemplateSlots(single.id, templateScanner.selection))}
                      >
                        <RotateCwIcon size={13} />
                        扫描槽位
                      </button>
                      </>
                    )}
                    {single.templateSlots?.map((slot, index) => (
                      <span className="fl-pa-slot-chip" key={slot.layerName + slot.kind + slot.key + index}>
                        @{slot.kind}:{slot.key}
                      </span>
                    ))}
                  </>
                ) : (
                  <small>
                    {picked.length
                      ? `已选 ${picked.length} 项`
                      : '拖入收藏，拖出至项目文件夹或画布复制'}
                  </small>
                )}
              </div>
              {picked.some((pickedItem) => pickedItem.isDir) && (
                <small>复制资料夹会包含实际目录中的全部内容，不受档案筛选或条目移除影响。</small>
              )}
              <ArchiveProjectActions ctx={ctx} items={picked} run={run} />
            </>
          ))}
      </fieldset>
    </FloatingPanel>
  );
}
