import { useCallback, useEffect, useState } from 'react';
import {
  CopyIcon,
  RotateCwIcon,
  ScanSearchIcon,
  SparklesIcon,
} from '@shared/icons';
import type { AssetInspectorSectionContribution, AssetInspectorSectionProps } from '@core/services/assetMedia.service';
import { IPC_COMMANDS, type AssetAiEntryDetail } from '@shared/protocol';
import type { Context } from 'cordis';

interface AiInspectorExtraProps extends AssetInspectorSectionProps {
  ctx: Context;
  onStartForEntry?: (mode: 'light' | 'full', entryId: string) => void;
  onFindSemanticSimilar?: (entryId: string) => void;
}

export function AssetAiInspectorContent({
  ctx,
  entry,
  vaultId,
  onStartForEntry,
  onFindSemanticSimilar,
}: AiInspectorExtraProps) {
  const isDesktop = ctx.bridge.isTauri();
  const [detail, setDetail] = useState<AssetAiEntryDetail | null>(null);
  const [loading, setLoading] = useState(false);
  const [copied, setCopied] = useState(false);

  const load = useCallback(async () => {
    if (!isDesktop || !vaultId) {
      setDetail(null);
      return;
    }
    setLoading(true);
    try {
      const res = await ctx.bridge.invoke(IPC_COMMANDS.ASSET_VAULT_AI_GET_ENTRY, {
        entryId: entry.id,
      });
      setDetail(res.detail);
    } catch {
      setDetail(null);
    } finally {
      setLoading(false);
    }
  }, [ctx, isDesktop, vaultId, entry.id]);

  useEffect(() => {
    void load();
  }, [load, entry.updatedAt]);

  if (!isDesktop || !vaultId) return null;

  const statusLabel =
    detail?.l2Status === 'ready'
      ? 'L2 已精标'
      : detail?.l1Status === 'ready'
        ? 'L1 已索引'
        : detail?.l1Status === 'failed' || detail?.l2Status === 'failed'
          ? '识别失败'
          : detail?.l1Status === 'skipped' || detail?.l2Status === 'skipped'
            ? '已跳过'
            : '未索引';

  const structuredEntries = detail?.structured
    ? Object.entries(detail.structured).filter(([, v]) => typeof v === 'string' && v.trim())
    : [];

  return (
    <section className="archive-ai-inspector">
      <div className="archive-ai-inspector-head">
        <span className="archive-ai-title">
          <SparklesIcon size={13} />
          AI 识别与内容索引
        </span>
        <span className={`archive-ai-badge archive-ai-badge--${detail?.l2Status === 'ready' ? 'l2' : detail?.l1Status === 'ready' ? 'l1' : 'idle'}`}>
          {loading ? '读取中…' : statusLabel}
        </span>
      </div>

      {detail?.caption && (
        <div className="archive-ai-block">
          <div className="archive-ai-label">画面描述</div>
          <p className="archive-ai-text">{detail.caption}</p>
        </div>
      )}

      {detail?.ocrText && (
        <div className="archive-ai-block">
          <div className="archive-ai-label-row">
            <span className="archive-ai-label">图中文字 (OCR)</span>
            <button
              type="button"
              className="archive-ai-mini-btn"
              aria-label="复制图中文字"
              onClick={() => {
                void navigator.clipboard?.writeText(detail.ocrText ?? '');
                setCopied(true);
                setTimeout(() => setCopied(false), 1200);
              }}
            >
              <CopyIcon size={11} />
              {copied ? '已复制' : '复制'}
            </button>
          </div>
          <p className="archive-ai-text archive-ai-ocr">{detail.ocrText}</p>
        </div>
      )}

      {structuredEntries.length > 0 && (
        <div className="archive-ai-block">
          <div className="archive-ai-label">结构化属性</div>
          <div className="archive-ai-attrs">
            {structuredEntries.map(([k, v]) => (
              <span key={k} className="archive-ai-attr-chip">
                {String(v)}
              </span>
            ))}
          </div>
        </div>
      )}

      {detail?.provenance && detail.provenance.length > 0 && (
        <div className="archive-ai-block">
          <div className="archive-ai-label">
            AI 自动写入项（{detail.provenance.length}）
          </div>
          <div className="archive-ai-attrs">
            {detail.provenance.slice(0, 12).map((p) => (
              <span
                key={`${p.kind}-${p.value}`}
                className="archive-ai-prov-chip"
                title={`来源：${p.source} · 置信度 ${Math.round(p.confidence * 100)}%`}
              >
                {p.kind === 'tag' ? '#' : p.kind === 'category' ? '分类:' : '目录:'}
                {p.value}
              </span>
            ))}
          </div>
        </div>
      )}

      {detail?.errorMsg && (
        <div className="archive-ai-error">{detail.errorMsg}</div>
      )}

      <div className="archive-ai-actions">
        {onStartForEntry && (
          <>
            <button
              type="button"
              className="archive-ai-mini-btn"
              onClick={() => onStartForEntry('light', entry.id)}
            >
              <SparklesIcon size={12} />
              轻量重标
            </button>
            <button
              type="button"
              className="archive-ai-mini-btn"
              onClick={() => onStartForEntry('full', entry.id)}
            >
              <RotateCwIcon size={12} />
              深度精标
            </button>
          </>
        )}
        {onFindSemanticSimilar && detail?.hasEmbedding && (
          <button
            type="button"
            className="archive-ai-mini-btn"
            onClick={() => onFindSemanticSimilar(entry.id)}
          >
            <ScanSearchIcon size={12} />
            语义相似
          </button>
        )}
      </div>
    </section>
  );
}

export function createAiInspectorSection(ctx: Context): AssetInspectorSectionContribution {
  return {
    id: 'asset-vault-ai-inspector',
    order: 30,
    match: () => true,
    component: (props) => (
      <AssetAiInspectorContent
        ctx={ctx}
        {...props}
        onStartForEntry={(mode, id) => {
          void ctx.bridge
            .invoke(IPC_COMMANDS.ASSET_VAULT_AI_START_INDEX, {
              mode,
              entryIds: [id],
              force: true,
            })
            .catch((err) => ctx.ui.pushToast(String(err), 'error'));
        }}
      />
    ),
  };
}
