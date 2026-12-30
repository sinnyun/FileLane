import { useEffect, useMemo, useRef, useState } from 'react';
import type { Context } from 'cordis';
import { RailToggle } from '@core/shell/WorkspaceControls';
import { FileBrowserSearchField } from '@core/file-browser/components/FileBrowserSearchField';
import type { PublicArchiveEntry } from '@shared/domain';
import { EyeIcon, FileTextIcon, LayersIcon, StarIcon } from '@shared/icons';
import { IPC_COMMANDS } from '@shared/protocol';
import { isNativeTemplate } from '../logic/tableModel';
import './BatchTemplateLibrary.css';

const FAVORITES_KEY = 'filelane.studio.batchTemplateFavorites.v1';
const MAX_PREVIEWS = 4;
const MAX_FAVORITES = 1000;

type Choice = { id: string; group: string };
type LibraryItem = { template: PublicArchiveEntry; group: string; key: string; caption: string; previewKey: string };
type Preview = { key: string; url: string };
type PreviewError = { key: string; message: string };

function itemKey(id: string, group: string) {
  return JSON.stringify([id, group]);
}
function readFavorites(): string[] {
  try {
    const value: unknown = JSON.parse(localStorage.getItem(FAVORITES_KEY) ?? '[]');
    if (!Array.isArray(value)) return [];
    return Array.from(new Set(value.filter((key): key is string => {
      if (typeof key !== 'string' || key.length > 1024) return false;
      try {
        const parsed: unknown = JSON.parse(key);
        return Array.isArray(parsed) && parsed.length === 2 && parsed.every(item => typeof item === 'string');
      } catch { return false; }
    }))).slice(0, MAX_FAVORITES);
  } catch { return []; }
}
function formatDimensions(template: PublicArchiveEntry): string {
  const { widthMm, heightMm } = template.fileMeta ?? {};
  if (!widthMm || !heightMm || !Number.isFinite(widthMm) || !Number.isFinite(heightMm)) return '';
  return `${widthMm} × ${heightMm} mm`;
}
function getLibraryItems(templates: readonly PublicArchiveEntry[]): LibraryItem[] {
  return templates.filter(isNativeTemplate).flatMap(template => {
    const groups = Array.from(new Set((template.templateSlots ?? []).filter(slot => slot.kind === 'frame').map(slot => slot.key)));
    return (groups.length ? groups : ['']).map(group => ({
      template, group, key: itemKey(template.id, group),
      caption: template.title + (group ? ' / ' + group : ''),
      previewKey: JSON.stringify([template.id, group, template.updatedAt, template.templateScannedAt, template.sourcePath]),
    }));
  });
}

export function BatchTemplateLibrary({ ctx, templates, chosen, onChoose, openTemplates, collapsed, onToggle, active=true }: {
  ctx: Context;
  templates: readonly PublicArchiveEntry[];
  chosen: Choice | null;
  onChoose: (id: string, group: string) => void;
  openTemplates?: () => void;
  collapsed: boolean;
  onToggle: () => void;
  active?:boolean;
}) {
  const [query, setQuery] = useState('');
  const [favoritesOnly, setFavoritesOnly] = useState(false);
  const [favorites, setFavorites] = useState(readFavorites);
  const [previews, setPreviews] = useState<Preview[]>([]);
  const [pending, setPending] = useState<string>();
  const [previewError, setPreviewError] = useState<PreviewError>();
  const pendingRef = useRef<string | undefined>(undefined);
  const searchRef = useRef<HTMLInputElement>(null);
  const items = useMemo(() => getLibraryItems(templates), [templates]);
  const favoriteSet = useMemo(() => new Set(favorites), [favorites]);
  const selected = chosen ? items.find(item => item.template.id === chosen.id && item.group === chosen.group) : undefined;
  const existingFavoriteCount = items.filter(item => favoriteSet.has(item.key)).length;
  const filtered = useMemo(() => {
    const tokens = query.trim().toLocaleLowerCase().split(/\s+/).filter(Boolean);
    return items.filter(item => {
      if (favoritesOnly && !favoriteSet.has(item.key)) return false;
      const { template, group } = item;
      const variables = (template.templateSlots ?? []).filter(s => s.layerName === group).map(s => s.label);
      const haystack = [template.title, template.category, group, ...template.tags, ...variables].join(' ').toLocaleLowerCase();
      return tokens.every(token => haystack.includes(token));
    });
  }, [items, favoriteSet, query, favoritesOnly]);
  useEffect(() => {
    // The archive is not modified. Store only group/entry IDs in workstation-local UI preferences.
    try { localStorage.setItem(FAVORITES_KEY, JSON.stringify(favorites)); } catch { /* private mode or denied storage */ }
  }, [favorites]);

  const toggleFavorite = (key: string) => setFavorites(before => before.includes(key)
    ? before.filter(item => item !== key)
    : [...before.slice(-(MAX_FAVORITES - 1)), key]);
  const getPreview = (key: string) => previews.find(preview => preview.key === key)?.url;
  const renderSelected = async () => {
    if (!selected?.template.sourcePath || pendingRef.current || !ctx.bridge.isTauri()) return;
    const { template, group, previewKey: key } = selected;
    pendingRef.current = key;
    setPending(key);
    setPreviewError(undefined);
    try {
      // Only the selected template is rendered; never fan out over the library.
      // The deferred automatic request yields to the immediate right-hand proof.
      const url = await ctx.bridge.invoke(IPC_COMMANDS.TRACEDRAW_PREVIEW_LAYOUT, {
        rows: [{
          id: template.id, enabled: true, outputFormat: 'tracedraw', saveToProject: true, layout: 'archive',
          templatePath: template.sourcePath, outputName: template.title, targetSubdir: '', values: {},
          widthMm: template.fileMeta?.widthMm, heightMm: template.fileMeta?.heightMm, groupName: group,
        }],
      });
      if (!url?.startsWith('data:image/png;base64,')) throw new Error('后台未返回 PNG 缩略图');
      setPreviews(before => [{ key, url }, ...before.filter(item => item.key !== key)].slice(0, MAX_PREVIEWS));
    } catch (error) {
      setPreviewError({ key, message: String(error) });
    } finally {
      pendingRef.current = undefined;
      setPending(undefined);
    }
  };
  const selectedPreview = selected && getPreview(selected.previewKey);
  const selectedError = previewError && selected?.previewKey === previewError.key ? previewError.message : undefined;
  useEffect(()=>{
    if(!active||collapsed||!selected?.template.sourcePath||selectedPreview||selectedError||pending||!ctx.bridge.isTauri())return;
    const timer=window.setTimeout(()=>void renderSelected(),900);
    return ()=>window.clearTimeout(timer);
  },[active,collapsed,selected?.previewKey,selectedPreview,selectedError,pending,ctx]);
  const selectedDimensions = selected && formatDimensions(selected.template);
  const variableCount = selected ? new Set((selected.template.templateSlots ?? []).filter(slot =>
    slot.kind !== 'frame' && slot.layerName === selected.group).map(slot => JSON.stringify([slot.kind, slot.key]))).size : 0;

  return <section className={'sc-template-library' + (collapsed ? ' is-collapsed' : '')} aria-label="自定义模板库">
    <header className="sc-tl-header">
      {!collapsed && <div><LayersIcon size={16}/><h3>自定义模板库</h3></div>}
      <RailToggle side="left" label="自定义模板库" open={!collapsed} onToggle={onToggle} className="sc-tl-toggle"/>
    </header>
    {!collapsed && <>
      <div className="sc-tl-filters">
        <FileBrowserSearchField inputRef={searchRef} query={query} onChange={setQuery} name="搜索模板" placeholder="搜索模板"/>
        <div className="sc-tl-filter-buttons" role="group" aria-label="模板筛选">
          <button type="button" aria-pressed={!favoritesOnly} onClick={() => setFavoritesOnly(false)}>
            <LayersIcon size={13}/>全部 <small>{items.length}</small>
          </button>
          <button type="button" aria-pressed={favoritesOnly} onClick={() => setFavoritesOnly(true)}>
            <StarIcon size={13}/>收藏 <small>{existingFavoriteCount}</small>
          </button>
        </div>
      </div>
      <div className="sc-tl-body">
        {!filtered.length ? <div className="sc-tl-empty" role="status">
          <FileTextIcon size={26}/>
          <strong>{!items.length ? '暂无可用模板' : favoritesOnly && !existingFavoriteCount ? '还没有收藏' : '没有匹配的模板'}</strong>
          <span>{!items.length ? (openTemplates ? '从公共档案导入 .tdraw 母版并扫描槽位' : '请启用公共档案与 TraceDraw') : '可切换筛选或调整搜索词'}</span>
        </div> : <ul className="sc-tl-list">
          {filtered.map(item => {
            const active = chosen?.id === item.template.id && chosen.group === item.group;
            const favorite = favoriteSet.has(item.key);
            const preview = getPreview(item.previewKey);
            const dimensions = formatDimensions(item.template);
            return <li key={item.key} className={active ? 'is-selected' : undefined}>
              <button className="sc-tl-choice" type="button" aria-pressed={active} aria-label={'选择模板 '+item.caption}
                onClick={() => onChoose(item.template.id, item.group)}>
                <span className="sc-tl-thumbnail" title={preview ? '实际渲染缩略图' : '尚未生成实际缩略图'}>
                  {preview ? <img src={preview} alt="" loading="lazy"/> : <FileTextIcon size={20}/>}
                </span>
                <span className="sc-tl-item-label">
                  <strong title={item.template.title}>{item.template.title}</strong>
                  <span title={item.group || '整份母版'}>{item.group || '整份母版'}</span>
                  <small title={[item.template.category || '未分类', dimensions].filter(Boolean).join(' · ')}>
                    {item.template.category || '未分类'}{dimensions && ' · '+dimensions}
                  </small>
                </span>
              </button>
              <button type="button" className="sc-tl-favorite" title={favorite ? '取消收藏' : '收藏模板'} aria-pressed={favorite}
                aria-label={(favorite ? '取消收藏模板 ' : '收藏模板 ') + item.caption} onClick={() => toggleFavorite(item.key)}>
                <StarIcon size={15}/>
              </button>
            </li>;
          })}
        </ul>}
      </div>
      {selected && <div className="sc-tl-selected" aria-label="所选模板">
        <div className="sc-tl-selected-name">
          <small>当前母版</small><strong title={selected.caption}>{selected.template.title}</strong>
          <span title={selected.group || '整份母版'}>{selected.group || '整份母版'}</span>
          <small>{[selected.template.category || '未分类', selectedDimensions, variableCount + ' 个变量'].filter(Boolean).join(' · ')}</small>
        </div>
        {selectedPreview && <div className="sc-tl-selected-picture"><img src={selectedPreview} alt="所选母版实际缩略图"/></div>}
        <button className="sc-tl-render" type="button" onClick={() => void renderSelected()} disabled={!!pending || !selected.template.sourcePath || !ctx.bridge.isTauri()}>
          <EyeIcon size={14}/>{pending === selected.previewKey ? '生成缩略图…' : pending ? '正在渲染其他母版…' : selectedPreview ? '重新生成母版缩略图' : '生成母版缩略图'}
        </button>
        {selectedError && <p role="alert" className="sc-tl-error">{selectedError}</p>}
        {!selectedPreview && !pending && !selectedError && <small>{ctx.bridge.isTauri() ? '尚未生成实际缩略图' : '母版缩略图需要桌面端 TraceDraw'}</small>}
      </div>}
      {openTemplates && <div className="sc-tl-footer">
        <button type="button" onClick={openTemplates}><LayersIcon size={14}/>公共档案模板</button>
      </div>}
    </>}
  </section>;
}
