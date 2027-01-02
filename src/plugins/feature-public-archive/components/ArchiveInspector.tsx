import { useState, useSyncExternalStore } from 'react';
import type { Context } from 'cordis';
import {
  FileBrowserThumb,
  formatFileSize,
  formatFileDate,
  type FileBrowserItem,
} from '@core/file-browser';
import { useFileOperations } from '@core/file-tools/useFileOperations';
import { buildAssetThumbUrl } from '@shared/assetThumbUrl';
import { fileExtensionOf } from '@core/services/assetMedia.service';
import {
  Columns2Icon,
  PencilIcon,
  FolderOpenIcon,
  EyeIcon,
  PlusIcon,
  ScanSearchIcon,
  TrashIcon,
  CopyIcon,
  LayersIcon,
  StarIcon,
  XIcon,
} from '@shared/icons';
import type { PublicArchiveEntry, TagGroup, VirtualFolder } from '@shared/domain';
import type { AssetBatchMutation } from '@shared/protocol';
import {
  buildTagColorMap,
  computeSelectionTagSummary,
  getRecentTags,
  recordRecentTags,
} from '../logic/tagHelpers';
import { ArchiveProjectActions } from './ArchiveProjectActions';
import { useTemplateScanner } from './TemplateScannerPicker';
import { AssetThumbImage } from './AssetThumbImage';
import { assetType, LIBRARY } from '../logic/archiveBrowser';

export function ArchiveInspector({
  ctx,
  selected,
  ids,
  vaultId,
  virtualFolders = [],
  allTags = [],
  tagGroups = [],
  selectedEntries = [],
  onBatchMutate,
  onFilterColor,
  onFilterTag,
  onFindSimilar,
  onBatchRename,
  onCompare,
  run,
  edit,
  remove,
  navigate,
}: {
  ctx: Context;
  selected: FileBrowserItem[];
  ids: string[];
  vaultId?: string | null;
  virtualFolders?: VirtualFolder[];
  allTags?: ReadonlyArray<{ key: string; count: number }>;
  tagGroups?: readonly TagGroup[];
  selectedEntries?: readonly PublicArchiveEntry[];
  onBatchMutate?: (patch: Omit<AssetBatchMutation, 'ids'>) => void;
  onFilterColor?: (hex: string) => void;
  onFilterTag?: (tag: string) => void;
  onFindSimilar?: (entry: PublicArchiveEntry) => void;
  onBatchRename?: () => void;
  onCompare?: () => void;
  run: (action: () => Promise<unknown>) => void;
  edit: (entry: PublicArchiveEntry) => void;
  remove: () => void;
  navigate: (path: string) => void;
}) {
  const service = ctx.publicArchive!;
  const store = service.getStore();
  const ops = useFileOperations();
  const mediaVersion = useSyncExternalStore(
    ctx.assetMedia.subscribe,
    ctx.assetMedia.getVersion,
  );
  const item = selected.length === 1 ? selected[0] : undefined;
  const entry = item?.raw as PublicArchiveEntry | undefined;
  const templateScanner = useTemplateScanner(ctx, entry?.sourcePath);
  const pluginViewer =
    entry && mediaVersion >= 0 ? ctx.assetMedia.resolveViewer('inspector', entry) : null;
  const pluginSections =
    entry && mediaVersion >= 0 ? ctx.assetMedia.getInspectorSections(entry) : [];
  const [group, setGroup] = useState('');
  const [tags, setTags] = useState('');
  const [inlineTag, setInlineTag] = useState('');
  const [batchNote, setBatchNote] = useState('');
  const [batchUrl, setBatchUrl] = useState('');
  const [name, setName] = useState(item?.name ?? '');
  const tagColorMap = buildTagColorMap(tagGroups);
  const tagSummary = selectedEntries.length > 1 ? computeSelectionTagSummary(selectedEntries) : null;
  const recentTags = getRecentTags();
  const inlineQuery = inlineTag.trim().toLowerCase();
  const singleSuggestions = entry
    ? allTags
        .filter((t) => !entry.tags.includes(t.key) && (!inlineQuery || t.key.toLowerCase().includes(inlineQuery)))
        .slice(0, 6)
    : [];
  const batchSuggestions = (() => {
    const q = tags.split(/[,，、]/).pop()?.trim().toLowerCase() ?? '';
    const source = allTags.length
      ? allTags.map((t) => t.key)
      : recentTags;
    return source
      .filter((t) => !q || t.toLowerCase().includes(q))
      .slice(0, 8);
  })();
  const disk = selected.filter((s) => s.path);
  const tagList = tags
    .split(/[,，、]/)
    .map((s) => s.trim())
    .filter(Boolean);
  const collection = item?.isDir && item.relPath?.split('/').length === 2;
  if (!selected.length)
    return (
      <>
        <strong>资产库</strong>
        <span className="fl-bw-preview-path">{store.storageDir || '尚未选择资产库文件夹'}</span>
        {store.storageDir && (
          <button
            className="fl-bw-btn"
            onClick={() =>
              ops.handleOpenItem({
                id: 'archive',
                name: '资产库',
                path: store.storageDir!,
                isDir: true,
                size: 0,
                mtimeMs: 0,
                ext: '',
                category: 'folder',
              })
            }
          >
            <FolderOpenIcon size={14} />
            打开资产库目录
          </button>
        )}
        <p>使用「添加索引目录」原地索引任意文件夹，原文件不搬移；拖入文件会拷贝进托管区。</p>
        <p>双击卡片打开全屏预览，多选可批量分配虚拟目录、增删标签、评分或拖到其他程序。</p>
      </>
    );
  const thumbState = entry?.fileMeta?.thumbState ?? 'none';
  const providerKey = entry && (!entry.diskIdentity?.status || entry.diskIdentity.status === 'online' || thumbState === 'ready') && entry.sourcePath
    ? ctx.assetMedia.thumbnailProviderKey(entry.fileMeta?.ext || fileExtensionOf(entry.sourcePath)) : '';
  const nativeThumb = !entry?.fileMeta?.thumbProviderVer?.startsWith('extension:') &&
    (thumbState === 'ready' || thumbState === 'pending');
  const defaultPreview = item?.path ? (
    <FileBrowserThumb item={item} ctx={ctx} bridge={ctx.bridge} className="fl-bw-preview-thumb" />
  ) : null;
  const fallback = entry && vaultId && (nativeThumb || providerKey) ? (
    <AssetThumbImage
      src={buildAssetThumbUrl(vaultId, entry.id, 512, entry.updatedAt + (providerKey ? '|' + providerKey : ''))}
      alt={entry.title} className="fl-bw-preview-thumb" fallback={defaultPreview}
    />
  ) : defaultPreview;
  return (
    <>
      {(pluginViewer || fallback) && (
        <div className="fl-bw-preview-media">
          {entry && pluginViewer ? pluginViewer.component({ entry, vaultId: vaultId ?? null, slot: 'inspector', fallback }) : fallback}
        </div>
      )}
      <strong className="fl-bw-preview-name">{item?.name ?? `已选择 ${selected.length} 项`}</strong>
      {entry && onBatchMutate && (
        <div className="fl-vault-rating-editor" role="group" aria-label="设置评分">
          {[1, 2, 3, 4, 5].map((n) => (
            <button
              key={n}
              type="button"
              className={`fl-vault-star-btn${(entry.rating ?? 0) >= n ? ' is-active' : ''}`}
              aria-label={`评分 ${n} 星`}
              onClick={() => onBatchMutate({ rating: entry.rating === n ? 0 : n })}
            >
              <StarIcon size={14} />
            </button>
          ))}
        </div>
      )}
      {entry?.dominantColors && entry.dominantColors.length > 0 && (
        <div className="fl-vault-dominant-colors">
          <span className="fl-vault-mini-label">主色板（点击按色搜图）</span>
          <div className="fl-pa-swatches">
            {entry.dominantColors.map((c, i) => (
              <button
                type="button"
                key={i}
                style={{ backgroundColor: c.hex }}
                className="fl-pa-swatch"
                title={`${c.hex} (${Math.round(c.weight * 100)}%)`}
                aria-label={`筛选相近颜色 ${c.hex}`}
                onClick={() => {
                  if (onFilterColor) onFilterColor(c.hex);
                  else run(() => navigator.clipboard.writeText(c.hex));
                }}
              />
            ))}
          </div>
        </div>
      )}
      {entry?.paletteColors && (
        <div className="fl-pa-swatches">
          {entry.paletteColors.map((c, i) => (
            <button
              type="button"
              key={i}
              style={{ backgroundColor: c }}
              className="fl-pa-swatch"
              title={c}
              aria-label={`复制 ${c}`}
              onClick={() => run(() => navigator.clipboard.writeText(c))}
            />
          ))}
        </div>
      )}
      <dl className="fl-bw-preview-meta">
        <dt>大小</dt>
        <dd>{formatFileSize(selected.reduce((sum, it) => sum + it.size, 0))}</dd>
        {item && (
          <>
            <dt>类型</dt>
            <dd>{item.isDir ? `文件夹 · ${item.itemCount} 项` : assetType(item)}</dd>
            <dt>时间</dt>
            <dd>{formatFileDate(item.mtimeMs)}</dd>
          </>
        )}
        {entry && (
          <>
            <dt>存储</dt>
            <dd>{entry.storageMode === 'indexed' ? '索引式（原地保留）' : '托管拷贝式'}</dd>
            {entry.diskIdentity?.status && entry.diskIdentity.status !== 'online' && (
              <>
                <dt>状态</dt>
                <dd>{entry.diskIdentity.status === 'offline' ? '磁盘未挂载（离线）' : '文件缺失'}</dd>
              </>
            )}
            {entry.fileMeta?.widthPx && entry.fileMeta?.heightPx && (
              <>
                <dt>尺寸</dt>
                <dd>
                  {entry.fileMeta.widthPx} × {entry.fileMeta.heightPx} px
                </dd>
              </>
            )}
            <dt>分组</dt>
            <dd>{entry.category || '未分组'}</dd>
            <dt>标签</dt>
            <dd className="fl-vault-inspector-tags">
              <div className="fl-vault-tag-pills">
                {entry.tags.map((t) => {
                  const dot = tagColorMap.get(t);
                  return (
                    <span key={t} className="fl-vault-tag-pill">
                      {dot && <span className="fl-vault-dot" style={{ backgroundColor: dot }} />}
                      <button
                        type="button"
                        className="fl-vault-tag-pill-name"
                        title={`筛选标签「${t}」`}
                        onClick={() => onFilterTag?.(t)}
                      >
                        {t}
                      </button>
                      {onBatchMutate && (
                        <button
                          type="button"
                          className="fl-vault-tag-pill-x"
                          aria-label={`移除标签 ${t}`}
                          onClick={() => onBatchMutate({ removeTags: [t] })}
                        >
                          <XIcon size={10} />
                        </button>
                      )}
                    </span>
                  );
                })}
                {entry.tags.length === 0 && <span className="fl-vault-muted">无</span>}
              </div>
              {onBatchMutate && (
                <>
                  <div className="fl-archive-row fl-vault-inline-tag-row">
                    <input
                      aria-label="添加标签"
                      placeholder="+ 添加标签(回车)"
                      value={inlineTag}
                      onChange={(e) => setInlineTag(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' && inlineTag.trim()) {
                          e.preventDefault();
                          const next = inlineTag.trim();
                          recordRecentTags([next]);
                          onBatchMutate({ addTags: [next] });
                          setInlineTag('');
                        }
                      }}
                    />
                    <button
                      type="button"
                      className="fl-bw-btn"
                      aria-label="确认添加标签"
                      disabled={!inlineTag.trim()}
                      onClick={() => {
                        const next = inlineTag.trim();
                        if (!next) return;
                        recordRecentTags([next]);
                        onBatchMutate({ addTags: [next] });
                        setInlineTag('');
                      }}
                    >
                      <PlusIcon size={12} />
                    </button>
                  </div>
                  {singleSuggestions.length > 0 && (inlineQuery || entry.tags.length < 3) && (
                    <div className="fl-vault-tag-suggestions">
                      {singleSuggestions.map((sug) => (
                        <button
                          key={sug.key}
                          type="button"
                          className="fl-bw-btn"
                          onClick={() => {
                            recordRecentTags([sug.key]);
                            onBatchMutate({ addTags: [sug.key] });
                            setInlineTag('');
                          }}
                        >
                          + {sug.key}
                        </button>
                      ))}
                    </div>
                  )}
                </>
              )}
            </dd>
            {entry.collection && (
              <>
                <dt>资料库</dt>
                <dd>
                  <button
                    className="fl-bw-btn"
                    onClick={() => navigate(LIBRARY + '/' + entry.collection)}
                  >
                    {entry.collection}
                  </button>
                </dd>
              </>
            )}
            {entry.sourceUrl && (
              <>
                <dt>来源链接</dt>
                <dd>
                  <a
                    href={entry.sourceUrl}
                    target="_blank"
                    rel="noreferrer"
                    className="fl-vault-ext-link"
                  >
                    {entry.sourceUrl}
                  </a>
                </dd>
              </>
            )}
            {entry.note && (
              <>
                <dt>备注</dt>
                <dd>{entry.note}</dd>
              </>
            )}
            {entry.templateSlots && (
              <>
                <dt>模板槽位</dt>
                <dd>{entry.templateSlots.map((s) => s.key).join('、') || '无'}</dd>
              </>
            )}
          </>
        )}
      </dl>
      {entry && entry.usageProjects && entry.usageProjects.length > 0 && (
        <div className="fl-vault-usage-projects">
          <span className="fl-vault-mini-label">使用足迹（{entry.usageProjects.length} 个项目）</span>
          <ul>
            {entry.usageProjects.map((p) => (
              <li key={p.rootPath} title={p.rootPath}>
                <strong>{p.name}</strong>
                <small>{p.usedAt.slice(0, 10)}</small>
              </li>
            ))}
          </ul>
        </div>
      )}
      {entry && pluginSections.length > 0 && (
        <div className="fl-vault-plugin-sections">
          {pluginSections.map((sec) => (
            <div key={sec.id}>{sec.component({ entry, vaultId: vaultId ?? null })}</div>
          ))}
        </div>
      )}
      {entry && onBatchMutate && virtualFolders.length > 0 && (
        <div className="fl-vault-folder-assign">
          <span className="fl-vault-mini-label">所属虚拟文件夹</span>
          <div className="fl-pa-tags">
            {virtualFolders.map((vf) => {
              const assigned = Boolean(entry.folderIds?.includes(vf.id));
              return (
                <button
                  key={vf.id}
                  type="button"
                  className="fl-bw-btn"
                  aria-pressed={assigned}
                  onClick={() =>
                    onBatchMutate(
                      assigned ? { removeFolderIds: [vf.id] } : { addFolderIds: [vf.id] },
                    )
                  }
                >
                  {vf.name}
                </button>
              );
            })}
          </div>
        </div>
      )}
      {item?.path && <code className="fl-bw-preview-path">{item.path}</code>}
      <div className="fl-bw-preview-actions">
        {item?.path && (
          <>
            <button
              onClick={() => (item.isDir ? navigate(item.relPath!) : ops.handleOpenItem(item))}
            >
              <FolderOpenIcon size={14} />
              打开
            </button>
            <button onClick={() => ops.handleRevealPath(item.path)}>定位文件</button>
            {!item.isDir && (
              <button onClick={() => ops.handleQuickLook(item)}>
                <EyeIcon size={14} />
                快速预览
              </button>
            )}
          </>
        )}
        {disk.length > 0 && (
          <button onClick={() => ops.handleCopyItems(disk)}>
            <CopyIcon size={14} />
            复制文件
          </button>
        )}
        {entry && (
          <>
            <button onClick={() => edit(entry)}>
              <PencilIcon size={14} />
              编辑档案
            </button>
            {onFindSimilar && (
              <button onClick={() => onFindSimilar(entry)}>
                <ScanSearchIcon size={14} />
                查找相似图
              </button>
            )}
            {(item?.ext === 'cdr' || item?.ext === 'tdraw') && (
              <>
              {templateScanner.picker}
              <button
                onClick={() =>
                  run(async () => {
                    if (entry.kind !== 'template')
                      await service.upsertEntry(
                        { ...entry, kind: 'template' },
                        {
                          storageDir: store.storageDir ?? null,
                          original: entry,
                        },
                      );
                    await service.scanTemplateSlots(entry.id, templateScanner.selection);
                  })
                }
              >
                <LayersIcon size={14} />
                {entry.kind === 'template' ? '扫描槽位' : item.ext === 'tdraw' ? '设为 TraceDraw 模板' : '设为 CDR 模板'}
              </button>
              </>
            )}
          </>
        )}
        {onBatchRename && ids.length > 0 && (
          <button onClick={onBatchRename}>
            <PencilIcon size={14} />
            批量重命名
          </button>
        )}
        {onCompare && selected.length >= 2 && selected.length <= 4 && (
          <button onClick={onCompare}>
            <Columns2Icon size={14} />
            对比查看
          </button>
        )}
        <button className="is-danger" onClick={remove}>
          <TrashIcon size={14} />
          移除档案
        </button>
      </div>
      {selected.some((selectedItem) => selectedItem.isDir) && (
        <small>复制资料夹会包含实际目录中的全部内容，不受档案筛选或条目移除影响。</small>
      )}
      <ArchiveProjectActions ctx={ctx} items={selected} run={run} />
      {collection && (
        <div className="fl-archive-row">
          <input aria-label="资料名称" value={name} onChange={(e) => setName(e.target.value)} />
          <button
            className="fl-bw-btn"
            disabled={!name.trim() || name === item.name}
            onClick={() => run(() => service.updateSelection(ids, { collection: name.trim() }))}
          >
            重命名
          </button>
        </div>
      )}
      {!entry && (
        <>
          <strong>批量整理 · {ids.length} 项</strong>
          {onBatchMutate && (
            <div className="fl-vault-rating-editor" role="group" aria-label="批量设置评分">
              {[1, 2, 3, 4, 5].map((n) => (
                <button
                  key={n}
                  type="button"
                  className="fl-vault-star-btn"
                  aria-label={`批量评分 ${n} 星`}
                  onClick={() => onBatchMutate({ rating: n })}
                >
                  <StarIcon size={14} />
                </button>
              ))}
              <button type="button" className="fl-bw-btn" onClick={() => onBatchMutate({ rating: 0 })}>
                清零
              </button>
            </div>
          )}
          <div className="fl-archive-row">
            <input
              aria-label="批量分组"
              list="archive-group-options"
              placeholder="输入或选取分组"
              value={group}
              onChange={(e) => setGroup(e.target.value)}
            />
            <datalist id="archive-group-options">
              {store.groups?.map((g) => (
                <option key={g}>{g}</option>
              ))}
            </datalist>
            <button
              className="fl-bw-btn"
              disabled={!group.trim()}
              onClick={() => {
                if (onBatchMutate) onBatchMutate({ category: group.trim() });
                else run(() => service.updateSelection(ids, { group: group.trim() }));
              }}
            >
              设定分组
            </button>
          </div>
          {tagSummary && (tagSummary.common.length > 0 || tagSummary.partial.length > 0) && (
            <div className="fl-vault-tag-pills">
              {tagSummary.common.map((t) => (
                <span key={`c-${t}`} className="fl-vault-tag-pill">
                  <span className="fl-vault-tag-pill-name">{t}</span>
                  {onBatchMutate && (
                    <button
                      type="button"
                      className="fl-vault-tag-pill-x"
                      aria-label={`从全部所选项移除标签 ${t}`}
                      onClick={() => onBatchMutate({ removeTags: [t] })}
                    >
                      <XIcon size={10} />
                    </button>
                  )}
                </span>
              ))}
              {tagSummary.partial.map((p) => (
                <span key={`p-${p.tag}`} className="fl-vault-tag-pill is-partial">
                  <button
                    type="button"
                    className="fl-vault-tag-pill-name"
                    title="点击应用到全部所选项"
                    onClick={() => {
                      if (!onBatchMutate) return;
                      recordRecentTags([p.tag]);
                      onBatchMutate({ addTags: [p.tag] });
                    }}
                  >
                    {p.tag} ({p.count}/{selectedEntries.length})
                  </button>
                  {onBatchMutate && (
                    <button
                      type="button"
                      className="fl-vault-tag-pill-x"
                      aria-label={`从全部所选项移除标签 ${p.tag}`}
                      onClick={() => onBatchMutate({ removeTags: [p.tag] })}
                    >
                      <XIcon size={10} />
                    </button>
                  )}
                </span>
              ))}
            </div>
          )}
          <input
            aria-label="批量标签"
            placeholder="标签用逗号分隔"
            value={tags}
            onChange={(e) => setTags(e.target.value)}
          />
          {batchSuggestions.length > 0 && onBatchMutate && (
            <div className="fl-vault-tag-suggestions">
              {batchSuggestions.map((t) => (
                <button
                  key={`bs-${t}`}
                  type="button"
                  className="fl-bw-btn"
                  onClick={() => {
                    recordRecentTags([t]);
                    onBatchMutate({ addTags: [t] });
                  }}
                >
                  + {t}
                </button>
              ))}
            </div>
          )}
          <div className="fl-archive-row">
            <button
              className="fl-bw-btn"
              disabled={!tagList.length}
              onClick={() => {
                recordRecentTags(tagList);
                if (onBatchMutate) onBatchMutate({ addTags: tagList });
                else run(() => service.updateSelection(ids, { addTags: tagList }));
                setTags('');
              }}
            >
              添加标签
            </button>
            <button
              className="fl-bw-btn"
              disabled={!tagList.length}
              onClick={() => {
                if (onBatchMutate) onBatchMutate({ removeTags: tagList });
                else run(() => service.updateSelection(ids, { removeTags: tagList }));
                setTags('');
              }}
            >
              移除标签
            </button>
          </div>
          {onBatchMutate && virtualFolders.length > 0 && (
            <div className="fl-vault-folder-assign">
              <span className="fl-vault-mini-label">批量加入虚拟文件夹</span>
              <div className="fl-pa-tags">
                {virtualFolders.map((vf) => (
                  <button
                    key={vf.id}
                    type="button"
                    className="fl-bw-btn"
                    onClick={() => onBatchMutate({ addFolderIds: [vf.id] })}
                  >
                    + {vf.name}
                  </button>
                ))}
              </div>
            </div>
          )}
          {onBatchMutate && (
            <>
              <div className="fl-archive-row">
                <input
                  aria-label="批量备注"
                  placeholder="统一设置备注"
                  value={batchNote}
                  onChange={(e) => setBatchNote(e.target.value)}
                />
                <button
                  className="fl-bw-btn"
                  disabled={!batchNote.trim()}
                  onClick={() => {
                    onBatchMutate({ note: batchNote.trim() });
                    setBatchNote('');
                  }}
                >
                  应用
                </button>
              </div>
              <div className="fl-archive-row">
                <input
                  aria-label="批量来源链接"
                  placeholder="统一设置来源链接"
                  value={batchUrl}
                  onChange={(e) => setBatchUrl(e.target.value)}
                />
                <button
                  className="fl-bw-btn"
                  disabled={!batchUrl.trim()}
                  onClick={() => {
                    onBatchMutate({ sourceUrl: batchUrl.trim() });
                    setBatchUrl('');
                  }}
                >
                  应用
                </button>
              </div>
            </>
          )}
        </>
      )}
    </>
  );
}
