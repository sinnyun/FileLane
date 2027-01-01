import { useEffect, useMemo, useRef, useState } from 'react';
import { FolderIcon, FolderOpenIcon, RotateCwIcon, SearchIcon, TrashIcon } from '@shared/icons';
import type {
  AssetAiFolderMaintenancePreview,
  AssetAiFolderMaintenanceScope,
  AssetVaultFacets,
} from '@shared/protocol';
import type { AssetAiController } from '../logic/aiClient';
import { hasAiModel } from '../logic/aiAssistant';
import { orderedFolders } from '../logic/eagleVault';
import './AssetAiFolderMaintenance.css';

type Props = { ai: AssetAiController; facets?: AssetVaultFacets | null };
type Preview = { scope: string; result: AssetAiFolderMaintenancePreview };
const emptySources: AssetVaultFacets['sources'] = [];
const emptyFolders: AssetVaultFacets['virtualFolders'] = [];
const n = (value: number) => value.toLocaleString();
const matches = (text: string, query: string) => text.toLocaleLowerCase().includes(query);

/** The server resolves selected folder IDs; the client never infers affected file IDs from cards. */
export function AssetAiFolderMaintenance({ ai, facets }: Props) {
  const sources = facets?.vaultId === ai.vaultId ? facets?.sources ?? emptySources : emptySources;
  const folders = facets?.vaultId === ai.vaultId ? facets?.virtualFolders ?? emptyFolders : emptyFolders;
  const indexed = useMemo(() => sources.filter((s) => s.mode === 'indexed'), [sources]);
  const rows = useMemo(() => orderedFolders(folders), [folders]);
  const available = !!ai.vaultId && facets?.vaultId === ai.vaultId;
  const [selectedFolders, setSelectedFolders] = useState<string[]>([]);
  const [selectedSources, setSelectedSources] = useState<string[]>([]);
  // A removed/re-added source must never silently resurrect a previous choice.
  useEffect(() => {
    const sourceSet = new Set(indexed.map((source) => source.id));
    const folderSet = new Set(rows.map((row) => row.folder.id));
    setSelectedSources((prev) => prev.every((id) => sourceSet.has(id)) ? prev : prev.filter((id) => sourceSet.has(id)));
    setSelectedFolders((prev) => prev.every((id) => folderSet.has(id)) ? prev : prev.filter((id) => folderSet.has(id)));
  }, [indexed, rows]);
  const [includeSubfolders, setIncludeSubfolders] = useState(true);
  const [removeAutomatic, setRemoveAutomatic] = useState(false);
  const [filter, setFilter] = useState('');
  const [preview, setPreview] = useState<Preview | null>(null);
  const [working, setWorking] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const lock = useRef(false);
  const reportRef = useRef<HTMLDivElement | null>(null);

  const folderIds = selectedFolders.filter((id) => rows.some((r) => r.folder.id === id)).sort();
  const sourceIds = selectedSources.filter((id) => indexed.some((s) => s.id === id)).sort();
  const count = folderIds.length + sourceIds.length;
  const scope: AssetAiFolderMaintenanceScope = {
    vaultId: ai.vaultId ?? '',
    folderIds,
    sourceIds,
    includeSubfolders,
    removeAutomatic,
  };
  const scopeKey = JSON.stringify(scope);
  const currentScope = useRef(scopeKey);
  currentScope.current = scopeKey;
  const report = preview?.scope === scopeKey ? preview.result : null;
  useEffect(() => {
    setPreview((prev) => prev?.scope === scopeKey ? prev : null);
  }, [scopeKey]);
  useEffect(() => {
    if (report) reportRef.current?.scrollIntoView?.({ block: 'nearest' });
  }, [report]);
  const disabled = working || ai.busy || !ai.isDesktop || !available;
  const running = !!ai.status?.running || !!ai.status?.paused;
  const statusKnown = ai.status?.vaultId === ai.vaultId;
  const hasModel = hasAiModel(ai.config);
  const q = filter.trim().toLocaleLowerCase();
  const selectedFolderSet = new Set(folderIds);

  const byId = useMemo(() => new Map(folders.map((f) => [f.id, f])), [folders]);
  function includedByParent(id: string): boolean {
    if (!includeSubfolders || selectedFolderSet.has(id)) return false;
    const seen = new Set([id]);
    let parent = byId.get(id)?.parentId;
    while (parent && !seen.has(parent)) {
      if (selectedFolderSet.has(parent)) return true;
      seen.add(parent);
      parent = byId.get(parent)?.parentId;
    }
    return false;
  }

  function resetPreview() {
    setPreview(null);
    setNotice('');
    setError('');
  }
  function choose(ids: string[], id: string, checked: boolean, set: (value: string[]) => void) {
    resetPreview();
    set(checked ? [...new Set([...ids, id])] : ids.filter((v) => v !== id));
  }
  async function run(action: 'preview' | 'clear' | 'rebuild') {
    if (disabled || lock.current || !count) return;
    if (action !== 'preview') {
      if (!report || !report.matched || !statusKnown || running || (action === 'rebuild' && !hasModel))
        return;
      const verb = action === 'rebuild' ? '清除并重新生成' : '仅清除';
      const affected = action === 'rebuild'
        ? ' 将按当前模型和词表重新处理所选范围。'
        : ' 所选素材的 AI 数据不会立即被后台自动重新生成，您可手动建立索引。';
      if (!window.confirm(
        verb + '所选文件夹中的 AI 数据？\n共 ' + n(report.matched) + ' 项素材（去重），' +
        '其中 ' + n(report.affected) + ' 项当前含可清除的 AI 数据。' +
        (report.outsideFolders ? '\n' + n(report.outsideFolders) + ' 项还关联其他虚拟文件夹，关联的是同一份素材，其 AI 数据会同步变化。' : '') +
        (removeAutomatic ? '\n同时撤销 AI 自动整理的标签、分组及文件夹关联。' : '') +
        '\n原始文件及人工整理内容不会被删除。' + affected + '\n确认继续？'
      )) return;
    }
    lock.current = true;
    setWorking(true);
    setError('');
    setNotice('');
    // A successful preview is necessary for each execution, including after any error.
    setPreview(null);
    try {
      const result = action === 'preview'
        ? await ai.maintainFolders({ ...scope, action })
        : await ai.maintainFolders({ ...scope, action, token: report!.token });
      if (currentScope.current !== scopeKey) return;
      if (action === 'preview') {
        if (!result.token || ![
          result.matched, result.affected, result.suggestions, result.automatic,
          result.folderLinks, result.outsideFolders,
        ].every((v) => Number.isSafeInteger(v) && v >= 0))
          throw new Error('预览返回无效');
        setPreview({ scope: scopeKey, result });
      } else {
        setNotice(action === 'rebuild'
          ? '已按所选范围提交重新生成任务。可在「概览」查看进度。'
          : '已清除所选范围的 AI 数据（' + n(result.affected) + ' 项受影响）。');
      }
    } catch (err) {
      if (currentScope.current === scopeKey)
        setError((err instanceof Error ? err.message : String(err)) + '。请重新预览后再操作。');
    } finally {
      lock.current = false;
      setWorking(false);
    }
  }

  const shownSources = indexed.filter((s) => matches(s.name + ' ' + (s.rootPath ?? ''), q));
  const shownFolders = rows.filter((r) => matches(r.breadcrumb, q));

  return (
    <section className="ai-folder-maintenance">
      <header>
        <h2>按文件夹清除 AI 数据</h2>
        <p className="ai-assist-intro">仅处理您选择的素材。清除图片描述、OCR、AI 向量、识别阶段和未人工编辑的 AI 建议；原文件、缩略图、人工标签、分类、备注及历史审核决定保留。</p>
      </header>
      {!available && <p role="status">正在读取当前资产库的文件夹…</p>}
      {available && !indexed.length && !rows.length && <p role="status">当前资产库没有可选的文件夹或索引目录。</p>}
      <label className="ai-folder-search">
        <SearchIcon size={14} />
        <input aria-label="搜索维护文件夹" value={filter} placeholder="搜索文件夹名称或路径" onChange={(e) => setFilter(e.target.value)} />
      </label>
      <div className="ai-folder-picker">
        <fieldset disabled={disabled}>
          <legend>索引目录 <span>{indexed.length}</span></legend>
          <div className="ai-folder-list">
            {shownSources.map((s) => (
              <label key={s.id} className="ai-folder-row" title={s.rootPath ?? s.name}>
                <input type="checkbox" aria-label={'索引目录：' + s.name + (s.rootPath ? '（' + s.rootPath + '）' : '')} checked={sourceIds.includes(s.id)} onChange={(e) => choose(sourceIds, s.id, e.target.checked, setSelectedSources)} />
                <FolderOpenIcon size={16} />
                <span className="ai-folder-row-name"><strong>{s.name}</strong>{s.rootPath && <small>{s.rootPath}</small>}</span>
                <small>{n(s.count)}</small>
              </label>
            ))}
            {!shownSources.length && <p className="ai-assist-footnote">{q ? '无搜索结果' : '没有索引目录'}</p>}
          </div>
        </fieldset>
        <fieldset disabled={disabled}>
          <legend>虚拟文件夹 <span>{rows.length}</span></legend>
          <div className="ai-folder-list">
            {shownFolders.map(({ folder, depth, breadcrumb }) => (
              <label key={folder.id} className="ai-folder-row" title={breadcrumb} style={{ paddingInlineStart: 8 + 10 * Math.min(depth, 4) }}>
                <input type="checkbox" aria-label={'虚拟文件夹：' + breadcrumb} checked={folderIds.includes(folder.id)} onChange={(e) => choose(folderIds, folder.id, e.target.checked, setSelectedFolders)} />
                <FolderIcon size={16} />
                <span className="ai-folder-row-name"><strong>{folder.name}</strong>{depth > 0 && <small>{breadcrumb}</small>}{includedByParent(folder.id) && <small>包含于已选上级</small>}</span>
                <small>{n(folder.count)}</small>
              </label>
            ))}
            {!shownFolders.length && <p className="ai-assist-footnote">{q ? '无搜索结果' : '没有虚拟文件夹'}</p>}
          </div>
        </fieldset>
      </div>
      <div className="ai-assist-action-row">
        <strong>已选 {count} 个位置</strong>
        {!!count && <button className="archive-ai-mini-btn" type="button" disabled={disabled} onClick={() => { setSelectedFolders([]); setSelectedSources([]); resetPreview(); }}>取消全部选择</button>}
      </div>
      <fieldset className="ai-folder-options" disabled={disabled}>
        <label><input type="checkbox" checked={includeSubfolders} onChange={(e) => { setIncludeSubfolders(e.target.checked); resetPreview(); }} /> 包含虚拟子文件夹（索引目录包含全部已索引素材）</label>
        <label><input type="checkbox" checked={removeAutomatic} onChange={(e) => { setRemoveAutomatic(e.target.checked); resetPreview(); }} /> 同时撤销 AI 自动整理的标签、分组及文件夹关联</label>
        <p className="ai-assist-footnote">不勾选时保留已经应用的 AI 分类和标签；若勾选，仅撤销机器写入的对应关系，文件夹本身及人工标签仍保留。</p>
      </fieldset>
      <div className="ai-assist-action-row">
        <button className="ai-assist-cta" type="button" disabled={disabled || !count} onClick={() => void run('preview')}><SearchIcon size={14} /> 预览影响范围</button>
        {working && <span role="status">正在处理…</span>}
      </div>
      {error && <p className="archive-ai-error" role="alert">{error}</p>}
      {notice && <p role="status">{notice}</p>}
      {report && (
        <div className="ai-folder-report" ref={reportRef}>
          <h3>预览影响范围</h3>
          <dl>
            <div><dt>匹配素材（去重）</dt><dd>{n(report.matched)}</dd></div>
            <div><dt>可清除 AI 数据的素材</dt><dd>{n(report.affected)}</dd></div>
            <div><dt>可清除 AI 建议</dt><dd>{n(report.suggestions)}</dd></div>
            {removeAutomatic && <div><dt>将撤销 AI 自动整理关系</dt><dd>{n(report.automatic)}</dd></div>}
            {removeAutomatic && <div><dt>其中自动文件夹关联</dt><dd>{n(report.folderLinks)}</dd></div>}
          </dl>
          {!!report.outsideFolders && (
            <p className="ai-folder-warning" role="status">{n(report.outsideFolders)} 项素材同时属于其他虚拟文件夹。它们仍是同一份素材，其 AI 数据会在所有位置同步变化。</p>
          )}
          {!report.matched && <p className="ai-assist-footnote">所选范围内没有可处理的素材。</p>}
          <p className="ai-assist-footnote">「仅清除」保留空白 AI 数据，之后可手动重建；「清除并重新生成」按当前模型和词表处理这些素材，不会重新索引整个资产库。</p>
          {running && <p role="status">请先在「概览」结束正在运行或暂停的 AI 索引任务。</p>}
          {!hasModel && <p className="ai-assist-footnote">尚未配置 AI 模型；可以仅清除，重新生成需先配置模型。</p>}
          <div className="ai-assist-action-row">
            <button className="ai-folder-danger archive-ai-mini-btn" type="button" disabled={disabled || running || !statusKnown || !report.matched} onClick={() => void run('clear')}><TrashIcon size={14} /> 仅清除</button>
            <button className="archive-ai-mini-btn" type="button" disabled={disabled || running || !statusKnown || !report.matched || !hasModel} onClick={() => void run('rebuild')}><RotateCwIcon size={14} /> 清除并重新生成</button>
          </div>
        </div>
      )}
    </section>
  );
}
