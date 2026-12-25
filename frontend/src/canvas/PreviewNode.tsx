import { Handle, Position, type NodeProps } from '@xyflow/react';
import { memo, useState } from 'react';
import { getRawFileUrl } from '../api/client';
import {
  BracesIcon,
  CheckIcon,
  CloseIcon,
  CopyIcon,
  ExternalIcon,
  FileCodeIcon,
  FileIcon,
  FileTextIcon,
  ImageIcon,
  RefreshIcon,
} from '../components/icons';
import { formatDateTime, formatFileSize, getFileCategory } from '../lib/format';
import type { PreviewCanvasNode } from './types';

function PreviewNodeComponent({ id, data, selected }: NodeProps<PreviewCanvasNode>) {
  const [wrapLines, setWrapLines] = useState(false);
  const [copied, setCopied] = useState(false);

  const preview = data.preview;
  const category = getFileCategory(preview?.extension ?? null);

  function renderHeaderIcon() {
    switch (category) {
      case 'image':
        return <ImageIcon size={15} />;
      case 'code':
        return <FileCodeIcon size={15} />;
      case 'data':
        return <BracesIcon size={15} />;
      case 'doc':
        return <FileTextIcon size={15} />;
      default:
        return <FileIcon size={15} />;
    }
  }

  async function handleCopy() {
    if (!preview?.content) return;
    try {
      await navigator.clipboard.writeText(preview.content);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1500);
    } catch {
      // Clipboard API may be unavailable in restricted contexts.
    }
  }

  return (
    <div className={`fl-node fl-preview-node${selected ? ' is-selected' : ''}`}>
      <Handle
        type="target"
        position={Position.Left}
        className="fl-handle fl-handle--preview"
        isConnectable={false}
      />

      <div className="fl-node__header fl-node__header--preview">
        <div className="fl-node__title-group">
          <span
            className={`fl-node__badge-icon fl-node__badge-icon--preview fl-entry__icon--${category}`}
            aria-hidden="true"
          >
            {renderHeaderIcon()}
          </span>
          <div className="fl-node__titles">
            <div className="fl-node__name" title={data.path}>
              {data.name}
            </div>
            <div className="fl-node__sub">
              <span>{preview ? formatFileSize(preview.size) : '文件预览'}</span>
              {preview?.lineCount !== null && preview?.lineCount !== undefined && (
                <span>{preview.lineCount} 行</span>
              )}
              {preview?.isReadonly && <span className="fl-node__depth">只读</span>}
            </div>
          </div>
        </div>

        <div className="fl-node__actions nodrag">
          {preview?.content && (
            <button
              type="button"
              className="fl-mini-btn"
              title="复制内容"
              aria-label="复制文件内容"
              onClick={() => void handleCopy()}
            >
              {copied ? <CheckIcon size={13} /> : <CopyIcon size={13} />}
            </button>
          )}
          <button
            type="button"
            className="fl-mini-btn"
            title="刷新预览"
            aria-label="刷新预览"
            onClick={() => data.callbacks.onRefreshPreview(id)}
          >
            <RefreshIcon size={13} className={data.loading ? 'is-spinning' : undefined} />
          </button>
          <button
            type="button"
            className="fl-mini-btn"
            title="用系统默认应用打开"
            aria-label="用系统默认应用打开"
            onClick={() => data.callbacks.onOpenExternal(data.path)}
          >
            <ExternalIcon size={13} />
          </button>
          <button
            type="button"
            className="fl-mini-btn fl-mini-btn--danger"
            title="关闭预览节点"
            aria-label="关闭预览节点"
            onClick={() => data.callbacks.onCloseNode(id)}
          >
            <CloseIcon size={13} />
          </button>
        </div>
      </div>

      <div className="fl-preview__meta">
        <span>{preview?.mimeHint ?? '检测中…'}</span>
        <span>{formatDateTime(preview?.modifiedAt ?? null)}</span>
        {preview?.content && (
          <button
            type="button"
            className={`fl-wrap-toggle nodrag${wrapLines ? ' is-active' : ''}`}
            onClick={() => setWrapLines((prev) => !prev)}
          >
            {wrapLines ? '已换行' : '自动换行'}
          </button>
        )}
      </div>

      <div className="fl-preview__body nodrag nopan nowheel">
        {data.loading ? (
          <div className="fl-node__state">
            <span className="fl-spinner" aria-hidden="true" />
            <span>正在加载预览…</span>
          </div>
        ) : data.error ? (
          <div className="fl-node__state fl-node__state--error" role="alert">
            <span>{data.error}</span>
          </div>
        ) : preview?.isImage ? (
          preview.truncated ? (
            <div className="fl-node__state">
              <span>图片超过 16 MB 内联预览上限。</span>
              <button
                type="button"
                className="fl-text-btn"
                onClick={() => data.callbacks.onOpenExternal(data.path)}
              >
                用系统应用打开
              </button>
            </div>
          ) : (
            <div className="fl-preview__image-stage">
              <img src={getRawFileUrl(preview.path)} alt={preview.name} loading="lazy" />
            </div>
          )
        ) : preview?.isBinary ? (
          <div className="fl-node__state">
            <span>二进制文件，画布内暂不渲染文本内容。</span>
            <button
              type="button"
              className="fl-text-btn"
              onClick={() => data.callbacks.onOpenExternal(data.path)}
            >
              用系统默认程序打开
            </button>
          </div>
        ) : (
          <>
            <pre className={`fl-code${wrapLines ? ' is-wrapped' : ''}`}>
              <code>{preview?.content || '（空文件）'}</code>
            </pre>
            {preview?.truncated && (
              <div className="fl-preview__truncated">已截断显示前 64 KB，完整查看请用系统应用打开。</div>
            )}
          </>
        )}
      </div>
    </div>
  );
}

export const PreviewNode = memo(PreviewNodeComponent);
