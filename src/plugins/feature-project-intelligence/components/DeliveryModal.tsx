import { CheckIcon, ClipboardIcon, ExternalLinkIcon, FileTextIcon, XIcon } from '@shared/icons';
import { useState, useSyncExternalStore } from 'react';
import type { Context } from 'cordis';
import type { DeliveryKind } from '@shared/domain';
import type { ProjectIntelligenceApi } from '../types';

const KIND_OPTIONS: Array<{ value: DeliveryKind; label: string }> = [
  { value: 'factory_order', label: '发给工厂' },
  { value: 'client_review', label: '发客户看稿' },
  { value: 'client_confirm', label: '客户已确认' },
];

export interface DeliveryModalProps {
  ctx: Context;
}

export function DeliveryModal({ ctx }: DeliveryModalProps) {
  const api = (() => {
    try {
      return ctx.get('projectIntelligence') as ProjectIntelligenceApi | undefined;
    } catch {
      return undefined;
    }
  })();

  useSyncExternalStore(
    (listener) => (api ? api.subscribe(listener) : () => {}),
    () => (api ? api.getRevision() : 0),
  );

  const target = api?.getDeliveryModalTarget() ?? null;
  if(!api || !target)return null;
  return <DeliveryForm key={JSON.stringify(target.relPaths)} api={api} target={target}/>;
}

function DeliveryForm({api,target}:{api:ProjectIntelligenceApi;target:NonNullable<ReturnType<ProjectIntelligenceApi['getDeliveryModalTarget']>>}){

  const recentRecipients = api?.getRecentRecipients() ?? [];

  const [kind, setKind] = useState<DeliveryKind>('factory_order');
  const [recipient, setRecipient] = useState(recentRecipients[0] ?? '');
  const [note, setNote] = useState('');

  const handleSubmit = async () => {
    const cleanRecipient = recipient.trim() || (kind === 'factory_order' ? '工厂' : '客户');
    await api.recordDelivery({
      kind,
      recipient: cleanRecipient,
      note: note.trim() || undefined,
      relPaths: target.relPaths,
    });
    api.closeDeliveryModal();
  };

  return (
    <div
      className="fl-modal-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label="记录发出或确认"
      onClick={() => api.closeDeliveryModal()}
    >
      <div
        className="fl-modal"
        style={{ width: 420, maxWidth: '92vw', padding: 18 }}
        onClick={(e) => e.stopPropagation()}
      >
        <div
          style={{
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
            marginBottom: 12,
          }}
        >
          <div>
            <h3 style={{ margin: 0, fontSize: 15 }}><ExternalLinkIcon size={14} aria-hidden="true" className="inline-block shrink-0 align-middle mr-1" />记录发出 · {target.title}</h3>
            <div style={{ fontSize: 11, opacity: 0.65, marginTop: 2 }}>
              将保存当前文件的修改时间与大小快照，后续修改会自动提醒「需复核」
            </div>
          </div>
          <button type="button" className="fl-toolbar-btn" onClick={() => api.closeDeliveryModal()}><XIcon size={14} aria-hidden="true" className="inline-block shrink-0 align-middle mr-1" />
            关闭
          </button>
        </div>

        <div style={{ display: 'flex', gap: 6, marginBottom: 12 }}>
          {KIND_OPTIONS.map((opt) => (
            <button
              key={opt.value}
              type="button"
              className={kind === opt.value ? 'fl-toolbar-btn is-active' : 'fl-toolbar-btn'}
              style={{ flex: 1, fontSize: 12 }}
              onClick={() => setKind(opt.value)}
            ><ClipboardIcon size={14} aria-hidden="true" className="inline-block shrink-0 align-middle mr-1" />
              {opt.label}
            </button>
          ))}
        </div>

        <label style={{ display: 'block', fontSize: 12, marginBottom: 8 }}>
          <span style={{ display: 'block', marginBottom: 4, opacity: 0.85 }}>收件方 / 工厂</span>
          <input
            type="text"
            value={recipient}
            onChange={(e) => setRecipient(e.target.value)}
            placeholder="如：木质厂 / 快印 / 客户"
            style={{
              width: '100%',
              boxSizing: 'border-box',
              padding: '6px 8px',
              borderRadius: 6,
              background: 'var(--fl-surface-2, #1f2430)',
              color: 'inherit',
              border: '1px solid var(--fl-border, rgba(255,255,255,0.14))',
            }}
          />
        </label>

        {recentRecipients.length > 0 ? (
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4, marginBottom: 10 }}>
            {recentRecipients.map((name) => (
              <button
                key={name}
                type="button"
                className="fl-toolbar-btn"
                style={{ fontSize: 11, padding: '2px 7px' }}
                onClick={() => setRecipient(name)}
              ><FileTextIcon size={14} aria-hidden="true" className="inline-block shrink-0 align-middle mr-1" />
                {name}
              </button>
            ))}
          </div>
        ) : null}

        <label style={{ display: 'block', fontSize: 12, marginBottom: 12 }}>
          <span style={{ display: 'block', marginBottom: 4, opacity: 0.85 }}>备注（可选）</span>
          <input
            type="text"
            value={note}
            onChange={(e) => setNote(e.target.value)}
            placeholder="如：第一批下单 / 确认方案 v3"
            style={{
              width: '100%',
              boxSizing: 'border-box',
              padding: '6px 8px',
              borderRadius: 6,
              background: 'var(--fl-surface-2, #1f2430)',
              color: 'inherit',
              border: '1px solid var(--fl-border, rgba(255,255,255,0.14))',
            }}
          />
        </label>

        <div
          style={{
            fontSize: 11,
            opacity: 0.78,
            marginBottom: 14,
            maxHeight: 96,
            overflowY: 'auto',
            padding: '6px 8px',
            borderRadius: 6,
            background: 'rgba(15, 23, 42, 0.35)',
          }}
        >
          <div style={{ marginBottom: 4, opacity: 0.7 }}>包含文件 ({target.relPaths.length})</div>
          {target.relPaths.map((rel) => (
            <div key={rel} className="truncate">
              {rel}
            </div>
          ))}
        </div>

        <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
          <button type="button" className="fl-toolbar-btn" onClick={() => api.closeDeliveryModal()}><XIcon size={14} aria-hidden="true" className="inline-block shrink-0 align-middle mr-1" />
            取消
          </button>
          <button
            type="button"
            className="fl-toolbar-btn is-active"
            onClick={() => void handleSubmit()}
          ><CheckIcon size={14} aria-hidden="true" className="inline-block shrink-0 align-middle mr-1" />
            确认记录
          </button>
        </div>
      </div>
    </div>
  );
}
