import { useCallback, useContext, useEffect, useRef, useState } from 'react';
import {
  CopyIcon,
  ImageIcon,
  ListChecksIcon,
  PaletteIcon,
  RotateCwIcon,
  ScanSearchIcon,
  SparklesIcon,
} from '@shared/icons';
import type {
  AssetInspectorSectionContribution,
  AssetInspectorSectionProps,
} from '@core/services/assetMedia.service';
import { IPC_COMMANDS, type AssetAiEntryDetail, type AssetAiStage } from '@shared/protocol';
import type { Context } from 'cordis';
import { AssetAiDetailActionsContext } from '../logic/assetAiDetailActions';
import { describeAiEntry, stageLabels, stateLabels } from '../logic/assetAiDetail';
import { isRemoteAiEndpoint } from '../logic/aiClient';
import './AssetAiDetailReview.css';

interface Props extends AssetInspectorSectionProps {
  ctx: Context;
  onStartForEntry?: (mode: 'light' | 'full', entryId: string) => void;
  onFindSemanticSimilar?: (entryId: string) => void;
}

export function AssetAiInspectorContent(props: Props) {
  return props.ctx.bridge.isTauri() && props.vaultId ? (
    <EntryDetail key={JSON.stringify([props.vaultId, props.entry.id])} {...props} />
  ) : null;
}

function EntryDetail({ ctx, entry, vaultId, onStartForEntry, onFindSemanticSimilar }: Props) {
  const actions = useContext(AssetAiDetailActionsContext);
  const [detail, setDetail] = useState<AssetAiEntryDetail | null>(null);
  const [stages, setStages] = useState<AssetAiStage[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [copy, setCopy] = useState('');
  const version = useRef(0);
  const alive = useRef(false);

  const load = useCallback(async () => {
    const current = ++version.current;
    setLoading(true);
    setError('');
    try {
      const data = await ctx.bridge.invoke(IPC_COMMANDS.ASSET_VAULT_AI_GET_ENTRY, {
        vaultId,
        entryId: entry.id,
      });
      if (current === version.current) {
        setDetail(data.detail);
        setStages(data.stages || []);
      }
    } catch (err) {
      if (current === version.current) {
        setDetail(null);
        setStages([]);
        setError(String(err));
      }
    } finally {
      if (current === version.current) setLoading(false);
    }
  }, [ctx, vaultId, entry.id]);
  useEffect(() => {
    alive.current = true;
    void load();
    const off = ctx.on('asset-vault:entries-changed', (p) => {
      if (p.vaultId === vaultId && (!p.ids?.length || p.ids.includes(entry.id))) void load();
    });
    const offProgress = ctx.on('asset-vault:ai-progress', (p) => {
      if (p.vaultId === vaultId && ['done', 'error', 'cancelled'].includes(p.phase)) void load();
    });
    return () => {
      alive.current = false;
      ++version.current;
      off();
      offProgress();
    };
  }, [ctx, load, vaultId, entry.id, entry.updatedAt]);

  const { status, attrs, hasImage, hasStyle, hasText } = describeAiEntry(detail, stages);
  const clip = async () => {
    if (!detail?.ocrText) return;
    try {
      await navigator.clipboard.writeText(detail.ocrText);
      if (alive.current) setCopy('已复制');
    } catch {
      if (alive.current) setCopy('未能复制，请选中文字后手动复制。');
    }
  };
  const findText =
    onFindSemanticSimilar || (actions ? (id: string) => actions.findSimilar(id, 'semantic') : null);
  return (
    <section className="archive-ai-inspector" aria-label="素材 AI 详情">
      <div className="archive-ai-inspector-head">
        <strong className="archive-ai-title">
          <SparklesIcon size={14} />
          AI 内容识别
        </strong>
        <span className="archive-ai-badge" role="status">
          {loading ? '读取中…' : error ? '读取失败' : status}
        </span>
      </div>
      {error && (
        <div role="alert">
          无法读取 AI 详情：{error}
          <button type="button" className="archive-ai-mini-btn" onClick={() => void load()}>
            <RotateCwIcon size={13} />
            重试
          </button>
        </div>
      )}
      {detail?.caption && (
        <p className="archive-ai-text" aria-label="画面描述">
          {detail.caption}
        </p>
      )}
      {!loading && !error && !detail && !stages.length && (
        <div className="archive-ai-empty-guide">
          <p className="archive-ai-info">
            此素材还没有 AI 识别结果。建立索引后可查看画面描述、提取图中文字，并查找相似素材。
          </p>
          {onStartForEntry && (
            <button
              type="button"
              className="archive-ai-mini-btn archive-ai-primary-mini"
              onClick={() => onStartForEntry('light', entry.id)}
            >
              <SparklesIcon size={12} />
              快速识别此素材
            </button>
          )}
        </div>
      )}
      {attrs.length > 0 && (
        <dl className="archive-ai-data">
          {attrs.map((f) => (
            <div key={f.key} className="archive-ai-data-row">
              <dt>{f.label}</dt>
              <dd>{f.value}</dd>
            </div>
          ))}
        </dl>
      )}
      {detail?.ocrText && (
        <div className="archive-ai-block">
          <div className="archive-ai-label-row">
            <span className="archive-ai-label">图片文字 (OCR)</span>
            <button
              type="button"
              aria-label="复制图中文字"
              className="archive-ai-mini-btn"
              onClick={() => void clip()}
            >
              <CopyIcon size={12} />
              复制
            </button>
          </div>
          <p className="archive-ai-text archive-ai-ocr">{detail.ocrText}</p>
          {copy && <span role="status">{copy}</span>}
        </div>
      )}
      {actions && (
        <div className="archive-ai-actions" aria-label="查找相似素材">
          <button
            className="archive-ai-mini-btn"
            type="button"
            disabled={!hasImage || !!error}
            title={hasImage ? '使用图片索引检索' : '先建立图片相似度索引'}
            onClick={() => actions.findSimilar(entry.id, 'image')}
          >
            <ImageIcon size={13} />
            找相似图片
          </button>
          <button
            className="archive-ai-mini-btn"
            type="button"
            disabled={!hasStyle || !!error}
            title={hasStyle ? '按已有风格特征查找' : '需先识别风格特征或建立图片索引'}
            onClick={() => actions.findSimilar(entry.id, 'style')}
          >
            <PaletteIcon size={13} />
            找相似风格
          </button>
          {(
            [
              ['subject', '主体', ['subject', 'subjects']],
              ['composition', '构图', ['composition', 'layout', 'negativeSpace', 'negative_space']],
              ['materials', '材质', ['materials', 'material']],
              ['palette', '配色', []],
            ] as const
          ).map(([mode, label, keys]) => (
            <button
              className="archive-ai-mini-btn"
              key={mode}
              type="button"
              disabled={
                mode !== 'palette' && (!!error || !attrs.some((a) => keys.some((k) => a.key === k)))
              }
              title={mode === 'palette' ? '使用素材已提取的颜色' : '使用已识别的' + label + '属性'}
              onClick={() => actions.findSimilar(entry.id, mode)}
            >
              找相似{label}
            </button>
          ))}
          <button
            className="archive-ai-mini-btn"
            type="button"
            onClick={() => actions.reviewEntry(entry.id, entry.title)}
          >
            <ListChecksIcon size={13} />
            审核此素材建议
          </button>
        </div>
      )}
      {detail?.errorMsg && <div className="archive-ai-error">{detail.errorMsg}</div>}
      <details>
        <summary>索引详情与操作</summary>
        {stages.length > 0 && (
          <div className="archive-ai-stages">
            {stages.map((s) => (
              <span key={s.stage} data-state={s.status}>
                {stageLabels[s.stage]} · {stateLabels[s.status]}
                {s.error ? '：' + s.error : ''}
              </span>
            ))}
          </div>
        )}
        {(detail?.l1Model || detail?.l2Model) && (
          <div className="archive-ai-info">
            {[
              detail.l1Model && '快速识别：' + detail.l1Model,
              detail.l2Model && '深度分析：' + detail.l2Model,
            ]
              .filter(Boolean)
              .join('；')}
          </div>
        )}
        {!!detail?.provenance.length && (
          <div className="archive-ai-block">
            <div className="archive-ai-label">已写入的 AI 整理项（{detail.provenance.length}）</div>
            <div className="archive-ai-attrs">
              {detail.provenance.map((p, i) => (
                <span
                  key={i}
                  className="archive-ai-prov-chip"
                  title={
                    '来源：' +
                    p.source +
                    (p.confidence
                      ? ' · 记录分值 ' + Math.round(p.confidence * 100) + '%'
                      : ' · 未提供分值')
                  }
                >
                  {p.kind === 'tag' ? '#' : p.kind === 'category' ? '分类：' : '资料夹：'}
                  {p.value}
                </span>
              ))}
            </div>
          </div>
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
                快速识别
              </button>
              <button
                type="button"
                className="archive-ai-mini-btn"
                onClick={() => onStartForEntry('full', entry.id)}
              >
                <RotateCwIcon size={12} />
                深度分析
              </button>
            </>
          )}
          {findText && hasText && (
            <button
              type="button"
              className="archive-ai-mini-btn"
              onClick={() => findText(entry.id)}
            >
              <ScanSearchIcon size={12} />
              找语义相似
            </button>
          )}
        </div>
      </details>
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
          void (async () => {
            const config = await ctx.bridge.invoke(
              IPC_COMMANDS.ASSET_VAULT_AI_GET_CONFIG,
              undefined,
            );
            if (
              isRemoteAiEndpoint(config.endpoint) &&
              !window.confirm('此次识别会将选中素材的图像或文字发送到配置的远程 AI 服务。继续？')
            )
              return;
            await ctx.bridge.invoke(IPC_COMMANDS.ASSET_VAULT_AI_START_INDEX, {
              vaultId: props.vaultId!,
              mode,
              entryIds: [id],
              force: true,
            });
          })().catch((err) => ctx.ui.pushToast(String(err), 'error'));
        }}
      />
    ),
  };
}
