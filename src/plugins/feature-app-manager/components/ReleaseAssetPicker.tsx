import { useState } from 'react';
import { DownloadIcon, RotateCwIcon, XIcon } from '@shared/icons';
import type { ManagedReleaseSelection } from '@shared/protocol';

export interface ReleasePickerProps {
  selection: ManagedReleaseSelection | null;
  initialTag: string;
  busy: boolean;
  onClose(): void;
  onQuery(tag?: string): void;
  onDownload(tag: string, assetId: number): void;
}

function formatBytes(bytes: number): string {
  if (bytes >= 1024 ** 3) return (bytes / 1024 ** 3).toFixed(1) + ' GB';
  if (bytes >= 1024 ** 2) return (bytes / 1024 ** 2).toFixed(1) + ' MB';
  if (bytes >= 1024) return Math.round(bytes / 1024) + ' KB';
  return bytes + ' B';
}

export function ReleaseAssetPicker({ selection, initialTag, busy, onClose, onQuery, onDownload }: ReleasePickerProps) {
  const [tag, setTag] = useState(initialTag);
  const [choice, setChoice] = useState<{ release: string; id: number } | null>(null);
  const [needsQuery, setNeedsQuery] = useState(false);
  const selected = !needsQuery && selection && choice?.release === selection.tag
    ? selection.assets.find((asset) => asset.id === choice.id)
    : undefined;
  const assets = selection?.assets ?? [];
  return (
    <section className="fl-am-release fl-am-drawer" aria-label="发布安装包">
      <div className="fl-am-drawer-title">
        <span><DownloadIcon size={14} aria-hidden="true" /> 选择发布安装包</span>
        <button type="button" className="fl-am-btn" disabled={busy} aria-label="关闭安装包选择" onClick={onClose}>
          <XIcon size={14} aria-hidden="true" />
        </button>
      </div>
      <div className="fl-am-inline">
        <label className="fl-am-field fl-am-release-tag">
          <span>发布标签（可选）</span>
          <input type="text" value={tag} disabled={busy}
            placeholder="留空查询最新版本，例如 v1.2.0"
            onChange={(e) => { setTag(e.target.value); setNeedsQuery(true); setChoice(null); }} />
        </label>
        <button type="button" className="fl-am-btn" disabled={busy}
          onClick={() => { setChoice(null); setNeedsQuery(false); onQuery(tag.trim()); }}>
          <RotateCwIcon size={14} aria-hidden="true" /> 查询版本
        </button>
      </div>
      {selection && !needsQuery ? (
        <>
          <strong>发布版本：{selection.tag}</strong>
          {assets.length === 0 && <p>此版本没有匹配当前系统的 Windows 安装包，请查询其他版本或打开官方仓库。</p>}
          <div className="fl-am-release-assets" role="group" aria-label="可下载安装包">
            {assets.map((asset) => (
              <label className="fl-am-release-asset" key={asset.id}>
                <input type="radio" name="release-asset" disabled={busy}
                  checked={selected?.id === asset.id}
                  onChange={() => setChoice({ release: selection.tag, id: asset.id })} />
                <span className="fl-am-release-name">
                  <span className="fl-am-path">{asset.name}</span>
                  <small>{asset.size > 0 ? formatBytes(asset.size) : '下载时确认大小'} · {asset.digest ? '提供 SHA 摘要' : '未提供摘要'}</small>
                </span>
                {asset.recommended && <span className="fl-am-tag">推荐</span>}
              </label>
            ))}
          </div>
          <div className="fl-am-inline">
            <button type="button" className="fl-am-btn is-primary" disabled={busy || !selected}
              onClick={() => { if (selected) onDownload(selection.tag, selected.id); }}>
              <DownloadIcon size={14} aria-hidden="true" /> 下载所选安装包
            </button>
            <span className="fl-am-card-note">仅下载，不会自动运行安装程序。</span>
          </div>
        </>
      ) : (
        <p role="status">{busy ? '正在查询发布版本…' : '请选择发布标签并查询安装包。'}</p>
      )}
    </section>
  );
}
