import { useMemo, useState, useSyncExternalStore } from 'react';
import type { Context } from 'cordis';
import { FloatingPanel } from '@core/floating-panel';
import {
  CopyIcon,
  FileIcon,
  GridIcon,
  ImageIcon,
  LayersIcon,
  LinkIcon,
  PlusIcon,
  RotateCwIcon,
  SaveIcon,
  SparklesIcon,
  TrashIcon,
} from '@shared/icons';
import type { PublicArchiveEntry, PublicArchiveKind } from '@shared/domain';
import { IPC_COMMANDS } from '@shared/protocol';
import type { PublicArchiveTab } from '../types';
import './PublicArchivePanel.css';

const TABS: readonly { id: PublicArchiveTab; label: string }[] = [
  { id: 'all', label: '全部' },
  { id: 'asset', label: '素材 Logo' },
  { id: 'template', label: 'CDR 模板' },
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
      title="打开或关闭跨项目公共档案"
      onClick={() => service.togglePanel()}
    >
      <LayersIcon size={14} />
      <span>公共档案</span>
    </button>
  );
}

export function PublicArchivePanel({ ctx }: { ctx: Context }) {
  const service = ctx.publicArchive;
  useSyncExternalStore(
    (cb) => service?.subscribe(cb) ?? (() => {}),
    () =>
      service
        ? `${service.isOpen()}|${service.getActiveTab()}|${service.getEntries().length}|${service
            .getEntries()
            .map((e) => `${e.id}:${e.updatedAt}:${e.templateSlots?.length ?? 0}`)
            .join(',')}`
        : '',
    () => '',
  );

  const [query, setQuery] = useState('');
  const [showPaletteForm, setShowPaletteForm] = useState(false);
  const [paletteTitle, setPaletteTitle] = useState('');
  const [paletteColorsText, setPaletteColorsText] = useState('#1d4ed8, #f59e0b, #111827');
  const [busyId, setBusyId] = useState<string | null>(null);

  if (!service || !service.isOpen()) return null;

  const activeTab = service.getActiveTab();
  const entries = service.getEntries();

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return entries.filter((entry) => {
      if (activeTab !== 'all' && entry.kind !== activeTab) return false;
      if (!q) return true;
      const haystack = [
        entry.title,
        entry.category,
        entry.sourcePath ?? '',
        entry.note ?? '',
        ...entry.tags,
        ...(entry.templateSlots?.map((s) => `${s.kind}:${s.key}`) ?? []),
      ]
        .join(' ')
        .toLowerCase();
      return haystack.includes(q);
    });
  }, [activeTab, entries, query]);

  const handlePickFile = async (kind: 'asset' | 'template') => {
    if (!ctx.bridge.isTauri()) {
      ctx.ui.pushToast('桌面端支持直接选取本地素材或 CDR 模板文件', 'warning');
      return;
    }
    const picked = await ctx.bridge.invoke(IPC_COMMANDS.PUBLIC_ARCHIVE_PICK_FILE, { kind });
    if (picked.cancelled || !picked.path) return;
    const baseName = picked.path.replace(/[\\/]+$/, '').split(/[\\/]/).pop() ?? picked.path;
    const title = baseName.replace(/\.[^.]+$/, '') || baseName;
    const inspected = await ctx.bridge.invoke(IPC_COMMANDS.PUBLIC_ARCHIVE_INSPECT_FILE, {
      path: picked.path,
      scanTemplate: kind === 'template',
    });
    await service.upsertEntry({
      kind,
      title,
      category: kind === 'template' ? 'CDR 模板' : '常用素材',
      tags: kind === 'template' ? ['模板'] : ['素材'],
      sourcePath: picked.path,
      fileMeta: inspected.fileMeta,
      templateSlots: inspected.templateSlots,
      templateScannedAt: inspected.templateSlots ? new Date().toISOString() : undefined,
      originProject: null,
    });
    if (inspected.scanWarning) {
      ctx.ui.pushToast(inspected.scanWarning, 'warning');
    } else {
      ctx.ui.pushToast(`已添加到公共档案：${title}`, 'success');
    }
  };

  const handleCreatePalette = async () => {
    const title = paletteTitle.trim() || '新配色方案';
    const colors = paletteColorsText
      .split(/[\s,，]+/)
      .map((c) => c.trim())
      .filter(Boolean);
    if (colors.length === 0) return;
    await service.upsertEntry({
      kind: 'palette',
      title,
      category: '配色方案',
      tags: ['配色'],
      sourcePath: null,
      paletteColors: colors,
      originProject: null,
    });
    setPaletteTitle('');
    setShowPaletteForm(false);
    service.setActiveTab('palette');
  };

  const handleScan = async (entry: PublicArchiveEntry) => {
    setBusyId(entry.id);
    try {
      await service.scanTemplateSlots(entry.id);
    } finally {
      setBusyId(null);
    }
  };

  return (
    <FloatingPanel
      ctx={ctx}
      panelId="public-archive"
      mode="modeless"
      scope="window"
      collapsible
      ariaLabel="公共档案"
      header={
        <div className="fl-pa-header-title">
          <LayersIcon size={15} aria-hidden="true" />
          <strong>项目公共档案</strong>
          <span className="fl-pa-count">{entries.length}</span>
        </div>
      }
      initialSize={{ width: 640, height: 520 }}
      minSize={{ width: 380, height: 300 }}
      onClose={() => service.closePanel()}
    >
      <div className="fl-pa-root">
        <div className="fl-pa-toolbar">
          <div className="fl-pa-tabs" role="tablist" aria-label="公共档案分类">
            {TABS.map((tab) => (
              <button
                key={tab.id}
                type="button"
                role="tab"
                aria-selected={activeTab === tab.id}
                className={activeTab === tab.id ? 'is-active' : undefined}
                onClick={() => service.setActiveTab(tab.id)}
              >
                {tab.id === "all" ? <GridIcon size={14} aria-hidden="true" /> : <KindIcon kind={tab.id} />} {tab.label}
              </button>
            ))}
          </div>

          <input
            type="search"
            className="fl-pa-search"
            placeholder="搜索名称、标签、槽位…"
            aria-label="搜索公共档案"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
        </div>

        <div className="fl-pa-quick-add">
          <button type="button" onClick={() => void handlePickFile('asset')}>
            <PlusIcon size={13} />
            <span>添加素材/Logo</span>
          </button>
          <button type="button" onClick={() => void handlePickFile('template')}>
            <LayersIcon size={13} />
            <span>添加 CDR 模板</span>
          </button>
          <button type="button" onClick={() => setShowPaletteForm((v) => !v)}>
            <SparklesIcon size={13} />
            <span>新建配色方案</span>
          </button>
        </div>

        {showPaletteForm && (
          <div className="fl-pa-palette-form">
            <input
              type="text"
              placeholder="配色方案名称"
              aria-label="配色方案名称"
              value={paletteTitle}
              onChange={(e) => setPaletteTitle(e.target.value)}
            />
            <input
              type="text"
              placeholder="#1d4ed8, #f59e0b, #111827"
              aria-label="色值列表"
              value={paletteColorsText}
              onChange={(e) => setPaletteColorsText(e.target.value)}
            />
            <button type="button" className="primary" onClick={() => void handleCreatePalette()}>
              <SaveIcon size={14} aria-hidden="true" /> 保存
            </button>
          </div>
        )}

        <div className="fl-pa-list">
          {filtered.length === 0 ? (
            <div className="fl-pa-empty">
              <FileIcon size={24} />
              <span>暂无匹配的公共档案项。可从上方添加，或在画布节点右键「加入公共档案」。</span>
            </div>
          ) : (
            filtered.map((entry) => (
              <article key={entry.id} className="fl-pa-card">
                <div className="fl-pa-card-head">
                  <span className="fl-pa-card-icon">
                    <KindIcon kind={entry.kind} />
                  </span>
                  <div className="fl-pa-card-title">
                    <strong>{entry.title}</strong>
                    <small>
                      {entry.category}
                      {entry.fileMeta?.ext ? ` · .${entry.fileMeta.ext.toUpperCase()}` : ''}
                      {entry.originProject ? ` · 来源：${entry.originProject}` : ''}
                    </small>
                  </div>
                </div>

                {entry.sourcePath && <code className="fl-pa-card-path">{entry.sourcePath}</code>}

                {entry.kind === 'palette' && entry.paletteColors && (
                  <div className="fl-pa-swatches">
                    {entry.paletteColors.map((color, idx) => (
                      <span
                        key={`${color}-${idx}`}
                        className="fl-pa-swatch"
                        style={{ backgroundColor: color }}
                        title={color}
                      />
                    ))}
                  </div>
                )}

                {entry.kind === 'template' && (
                  <div className="fl-pa-slots">
                    <span className="fl-pa-slot-summary">
                      脚本槽位：{entry.templateSlots?.length ?? 0}
                    </span>
                    {entry.templateSlots?.map((slot) => (
                      <span key={`${slot.kind}:${slot.key}`} className="fl-pa-slot-chip">
                        @{slot.kind}:{slot.key}
                      </span>
                    ))}
                  </div>
                )}

                <div className="fl-pa-card-actions">
                  <button
                    type="button"
                    onClick={() => void service.addToCurrentProject(entry, 'reference')}
                  >
                    <LinkIcon size={13} />
                    <span>引用到画布</span>
                  </button>
                  {entry.sourcePath && (
                    <button
                      type="button"
                      onClick={() => void service.addToCurrentProject(entry, 'copy')}
                    >
                      <CopyIcon size={13} />
                      <span>复制到项目</span>
                    </button>
                  )}
                  {entry.kind === 'template' && entry.sourcePath && (
                    <button
                      type="button"
                      disabled={busyId === entry.id}
                      onClick={() => void handleScan(entry)}
                    >
                      <RotateCwIcon size={13} />
                      <span>{busyId === entry.id ? '扫描中…' : '扫描槽位'}</span>
                    </button>
                  )}
                  <button
                    type="button"
                    aria-label={`删除 ${entry.title}`}
                    title="从公共档案移除"
                    onClick={() => void service.removeEntry(entry.id)}
                  >
                    <TrashIcon size={13} />
                  </button>
                </div>
              </article>
            ))
          )}
        </div>
      </div>
    </FloatingPanel>
  );
}
