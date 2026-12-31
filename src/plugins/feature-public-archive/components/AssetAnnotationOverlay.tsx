import { useState } from 'react';
import type { AssetAnnotation, PublicArchiveEntry } from '@shared/domain';
import { PlusIcon, TrashIcon } from '@shared/icons';

export interface AssetAnnotationOverlayProps {
  entry: PublicArchiveEntry;
  editing: boolean;
  onSave?: (annotations: AssetAnnotation[]) => Promise<void>;
}

function readEagleComments(entry: PublicArchiveEntry): Array<{ x?: number; y?: number; text: string }> {
  const ext = entry.extensions?.eagle as { metadata?: { comments?: unknown[] } } | undefined;
  const raw = ext?.metadata?.comments;
  if (!Array.isArray(raw)) return [];
  return raw.map((c) => {
    if (typeof c === 'string') return { text: c };
    const obj = c as Record<string, unknown>;
    const text = String(obj.annotation ?? obj.text ?? obj.comment ?? '').trim() || '批注';
    const x = typeof obj.x === 'number' ? obj.x : undefined;
    const y = typeof obj.y === 'number' ? obj.y : undefined;
    return { x, y, text };
  });
}

export function AssetAnnotationOverlay({ entry, editing, onSave }: AssetAnnotationOverlayProps) {
  const native = entry.annotations ?? [];
  const eagleComments = readEagleComments(entry);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [draftPos, setDraftPos] = useState<{ x: number; y: number } | null>(null);
  const [draftText, setDraftText] = useState('');
  const [saving, setSaving] = useState(false);

  const handleStageClick = (e: React.MouseEvent<HTMLDivElement>) => {
    if (!editing || !onSave) return;
    if ((e.target as HTMLElement).closest('.fl-vault-anno-pin, .fl-vault-anno-pop')) return;
    const rect = e.currentTarget.getBoundingClientRect();
    if (!rect.width || !rect.height) return;
    const x = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
    const y = Math.max(0, Math.min(1, (e.clientY - rect.top) / rect.height));
    setDraftPos({ x, y });
    setDraftText('');
    setSelectedId(null);
  };

  const addAnnotation = async () => {
    if (!draftPos || !draftText.trim() || !onSave || saving) return;
    setSaving(true);
    const now = new Date().toISOString();
    const next: AssetAnnotation[] = [
      ...native,
      {
        id: `anno-${crypto.randomUUID().slice(0, 8)}`,
        text: draftText.trim(),
        x: draftPos.x,
        y: draftPos.y,
        color: '#f59e0b',
        createdAt: now,
        updatedAt: now,
      },
    ];
    try {
      await onSave(next);
      setDraftPos(null);
      setDraftText('');
    } finally {
      setSaving(false);
    }
  };

  const removeAnnotation = async (id: string) => {
    if (!onSave || saving) return;
    setSaving(true);
    try {
      await onSave(native.filter((a) => a.id !== id));
      setSelectedId(null);
    } finally {
      setSaving(false);
    }
  };

  const showLayer = editing || native.length > 0 || eagleComments.some((c) => c.x !== undefined && c.y !== undefined);
  if (!showLayer) return null;

  return (
    <div
      className={`fl-vault-anno-layer${editing ? ' is-editing' : ''}`}
      onClick={handleStageClick}
      aria-label={editing ? '点击画面添加批注' : '资产批注层'}
    >
      {native.map((anno, i) => {
        const left = `${((anno.x ?? 0.5) * 100).toFixed(1)}%`;
        const top = `${((anno.y ?? 0.5) * 100).toFixed(1)}%`;
        const isOpen = selectedId === anno.id;
        return (
          <div key={anno.id} className="fl-vault-anno-pin" style={{ left, top }}>
            <button
              type="button"
              className="fl-vault-anno-dot"
              style={{ backgroundColor: anno.color ?? '#f59e0b' }}
              aria-label={`批注 ${i + 1}: ${anno.text}`}
              onClick={(e) => {
                e.stopPropagation();
                setSelectedId(isOpen ? null : anno.id);
              }}
            >
              {i + 1}
            </button>
            {isOpen && (
              <div className="fl-vault-anno-pop" onClick={(e) => e.stopPropagation()}>
                <p>{anno.text}</p>
                {onSave && (
                  <button
                    type="button"
                    className="fl-bw-btn is-danger"
                    disabled={saving}
                    onClick={() => void removeAnnotation(anno.id)}
                  >
                    <TrashIcon size={12} />
                    删除
                  </button>
                )}
              </div>
            )}
          </div>
        );
      })}

      {eagleComments
        .filter((c) => c.x !== undefined && c.y !== undefined)
        .map((c, i) => (
          <div
            key={`eg-${i}`}
            className="fl-vault-anno-pin is-eagle"
            style={{
              left: `${(c.x! > 1 ? Math.min(98, c.x!) : c.x! * 100).toFixed(1)}%`,
              top: `${(c.y! > 1 ? Math.min(98, c.y!) : c.y! * 100).toFixed(1)}%`,
            }}
            title={c.text}
          >
            <span className="fl-vault-anno-dot is-eagle">E{i + 1}</span>
          </div>
        ))}

      {draftPos && (
        <div
          className="fl-vault-anno-pop is-draft"
          style={{
            left: `${Math.min(82, draftPos.x * 100).toFixed(1)}%`,
            top: `${Math.min(80, draftPos.y * 100).toFixed(1)}%`,
          }}
          onClick={(e) => e.stopPropagation()}
        >
          <input
            autoFocus
            aria-label="新批注内容"
            placeholder="输入批注内容…"
            value={draftText}
            onChange={(e) => setDraftText(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault();
                void addAnnotation();
              } else if (e.key === 'Escape') {
                setDraftPos(null);
              }
            }}
          />
          <div className="fl-archive-row">
            <button
              type="button"
              className="fl-bw-btn fl-bw-btn-accent"
              disabled={saving || !draftText.trim()}
              onClick={() => void addAnnotation()}
            >
              <PlusIcon size={12} />
              添加
            </button>
            <button type="button" className="fl-bw-btn" onClick={() => setDraftPos(null)}>
              取消
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
