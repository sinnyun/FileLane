import { usePluginFilters } from '@shared/PluginFilters';
import type { ExtensionCatalogEntry, ExtensionRecord } from '@shared/extensionHost';
import { ArrowUpIcon, CheckIcon, DownloadIcon, InfoIcon, LinkIcon, PuzzleIcon, RotateCwIcon, TriangleAlertIcon } from '@shared/icons';
import { releaseState, type RepositorySnapshot } from '../logic/repository';

const STATUS = {
  available: '可安装', update: '可更新', ahead: '本地版本较新', current: '已安装', incompatible: '不兼容',
};
function size(bytes: number) {
  return bytes < 1024 * 1024 ? Math.max(1, Math.round(bytes / 1024)) + ' KB' : (bytes / (1024 * 1024)).toFixed(1) + ' MB';
}

export function ExtensionCatalogView({ state, records, locked, pending, onRefresh, onPick }: {
  state: RepositorySnapshot;
  records: readonly ExtensionRecord[];
  locked: boolean;
  pending: string | null;
  onRefresh: () => void;
  onPick: (entry: ExtensionCatalogEntry) => void;
}) {
  const { catalog, loading, error } = state;
  const stale = !!error || !!catalog?.stale;
  const installed = new Map(records.map(r => [r.manifest.id, r]));
  const priority = { update: 0, available: 1, current: 2, ahead: 3, incompatible: 4 };
  const ordered = [...(catalog?.extensions ?? [])].sort((a,b) =>
    priority[releaseState(a, installed.get(a.id))] - priority[releaseState(b, installed.get(b.id))] || a.name.localeCompare(b.name, 'zh-CN'));
  const results = usePluginFilters(ordered, entry => ({
    terms: [entry.name, entry.id], groups: [], states: [releaseState(entry, installed.get(entry.id))],
  }), '搜索仓库名称或 ID', null, STATUS);
  return <section className="fl-extension-repo" aria-label="GitHub 扩展目录" aria-busy={loading}>
    <header className="fl-extension-repo-head">
      <div><strong><LinkIcon size={16} /> 扩展来源</strong><code>{catalog?.repositoryUrl.replace(/^https:\/\/github\.com\//, '') || 'FileLane 官方 GitHub 仓库'}</code></div>
      <button type="button" className="fl-setting-action" onClick={onRefresh} disabled={locked || loading}>
        <RotateCwIcon size={14} /> {loading ? '正在检查…' : '检查更新'}
      </button>
    </header>
    {stale && <div className="fl-extension-note" role="status"><TriangleAlertIcon size={15} />
      <div>{catalog ? '当前显示缓存目录，重新连接后可安装或更新。' : '暂时无法获取扩展目录；可重试或使用本地 ZIP。'}
        {Boolean(error || catalog?.warning) && <small>{error || catalog?.warning}</small>}</div>
    </div>}
    {catalog && <p className="fl-extension-repo-meta">{ordered.length} 个扩展 · Windows x64 · 上次成功检查：{new Date(catalog.checkedAt).toLocaleString('zh-CN', { hour12: false })}</p>}
    {!catalog && !stale && <p role="status" className="fl-settings-note">正在获取仓库目录…</p>}
    {catalog && !ordered.length && <p className="fl-settings-note">仓库尚未发布可用扩展。</p>}
    {results.controls}
    <ul className="fl-extension-list">
      {results.visible.map(entry => {
        const local = installed.get(entry.id);
        const status = releaseState(entry, local);
        const actionable = status === 'available' || status === 'update';
        const working = pending === 'remote:' + entry.id;
        const ActionIcon = status === 'update' ? ArrowUpIcon : DownloadIcon;
        return <li className="fl-extension-catalog-card" key={entry.id} data-catalog-id={entry.id}>
          <div className="fl-extension-catalog-title"><PuzzleIcon size={16} /><strong>{entry.name}</strong></div>
          <div className="fl-extension-catalog-version">
            {status === 'update' ? 'v' + local!.manifest.version + ' → v' + entry.version : '仓库 v' + entry.version}
            {status === 'ahead' && ' · 本地 v' + local!.manifest.version} · {size(entry.sizeBytes)}
          </div>
          <div className="fl-extension-catalog-action">
            {actionable ? <button type="button" className={'fl-setting-action' + (status === 'update' ? ' is-primary' : '')}
              aria-label={(status === 'update' ? '更新 ' : '安装 ') + entry.name}
              disabled={locked || loading || stale} onClick={() => onPick(entry)}>
              <ActionIcon size={14} /> {working ? '正在下载并校验…' : status === 'update' ? '更新' : '安装'}
            </button> : <span className="fl-extension-status">{status === 'current' ? <CheckIcon size={14} /> : <InfoIcon size={14} />} {STATUS[status]}</span>}
          </div>
        </li>;
      })}
    </ul>
  </section>;
}
