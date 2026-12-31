import { useEffect, useState } from 'react';
import { formatFileSize } from '@core/file-browser';
import { buildAssetThumbUrl } from '@shared/assetThumbUrl';
import type { DuplicateGroup } from '@shared/protocol';
import { CopyIcon, StarIcon, TrashIcon, XIcon } from '@shared/icons';
import { AssetThumbImage } from './AssetThumbImage';

export interface DuplicateFinderModalProps {
  vaultId: string | null;
  onFind: () => Promise<DuplicateGroup[]>;
  onMerge: (keeperId: string, removeIds: string[], trashRemoved: boolean) => Promise<void>;
  onNotify: (msg: string, level?: 'info' | 'success' | 'warning' | 'error') => void;
  onClose: () => void;
}

export function DuplicateFinderModal({
  vaultId,
  onFind,
  onMerge,
  onNotify,
  onClose,
}: DuplicateFinderModalProps) {
  const [groups, setGroups] = useState<DuplicateGroup[]>([]);
  const [loading, setLoading] = useState(true);
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [keepers, setKeepers] = useState<Record<string, string>>({});

  const refresh = async () => {
    setLoading(true);
    try {
      const list = await onFind();
      setGroups(list);
      const nextKeepers: Record<string, string> = {};
      for (const g of list) {
        if (g.entries[0]) nextKeepers[g.key] = g.entries[0].id;
      }
      setKeepers(nextKeepers);
    } catch (e) {
      onNotify(e instanceof Error ? e.message : String(e), 'error');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void refresh();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const handleMerge = async (group: DuplicateGroup) => {
    const keeperId = keepers[group.key] ?? group.entries[0]?.id;
    if (!keeperId) return;
    const removeIds = group.entries.filter((e) => e.id !== keeperId).map((e) => e.id);
    if (!removeIds.length) return;
    setBusyKey(group.key);
    try {
      await onMerge(keeperId, removeIds, true);
      onNotify(`已合并 ${removeIds.length} 个重复副本（已移入回收站）`, 'success');
      await refresh();
    } catch (e) {
      onNotify(e instanceof Error ? e.message : String(e), 'error');
    } finally {
      setBusyKey(null);
    }
  };

  return (
    <div
      className="fl-vault-modal-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label="重复素材检测"
      onClick={onClose}
      onKeyDown={(e) => {
        if (e.key === 'Escape') {
          e.stopPropagation();
          onClose();
        }
      }}
    >
      <div className="fl-vault-modal fl-vault-modal-wide" onClick={(e) => e.stopPropagation()}>
        <div className="fl-vault-modal-header">
          <strong>
            <CopyIcon size={15} /> 重复素材检测（{groups.length} 组）
          </strong>
          <button type="button" className="fl-bw-btn" aria-label="关闭" onClick={onClose}>
            <XIcon size={14} />
          </button>
        </div>

        {loading ? (
          <p className="fl-vault-muted">正在按文件大小与快速哈希扫描重复项…</p>
        ) : groups.length === 0 ? (
          <p className="fl-vault-muted">未发现重复素材（仅比对已完成哈希计算的在线文件）。</p>
        ) : (
          <div className="fl-vault-dup-list">
            {groups.map((g) => {
              const keeperId = keepers[g.key] ?? g.entries[0]?.id;
              return (
                <div key={g.key} className="fl-vault-dup-group">
                  <div className="fl-vault-dup-header">
                    <span>
                      {g.entries.length} 项重复 · 单文件 {formatFileSize(g.sizeBytes)}
                    </span>
                    <button
                      type="button"
                      className="fl-bw-btn fl-bw-btn-accent"
                      disabled={busyKey !== null}
                      onClick={() => void handleMerge(g)}
                    >
                      <TrashIcon size={13} />
                      合并并移出副本到回收站
                    </button>
                  </div>
                  <div className="fl-vault-dup-items">
                    {g.entries.map((entry) => (
                      <label
                        key={entry.id}
                        className={`fl-vault-dup-item${keeperId === entry.id ? ' is-keeper' : ''}`}
                      >
                        <input
                          type="radio"
                          name={`dup-${g.key}`}
                          checked={keeperId === entry.id}
                          onChange={() => setKeepers((prev) => ({ ...prev, [g.key]: entry.id }))}
                        />
                        {vaultId && (
                          <AssetThumbImage
                            src={buildAssetThumbUrl(vaultId, entry.id, 160, entry.updatedAt)}
                            alt={entry.title}
                            className="fl-vault-dup-thumb"
                            fallback={<div className="fl-vault-dup-thumb" />}
                          />
                        )}
                        <div className="fl-vault-dup-meta">
                          <strong>{entry.title}</strong>
                          <small>{entry.sourcePath || '无本地路径'}</small>
                          <small>
                            {entry.storageMode === 'indexed' ? '索引' : '托管'}
                            {entry.tags.length ? ` · ${entry.tags.join(', ')}` : ''}
                            {entry.rating ? (
                              <>
                                {' '}
                                · <StarIcon size={10} /> {entry.rating}
                              </>
                            ) : null}
                          </small>
                        </div>
                      </label>
                    ))}
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}
