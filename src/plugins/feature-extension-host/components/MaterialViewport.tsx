import { useState, type ComponentProps } from 'react';
import { EyeIcon, ExternalLinkIcon, ImageIcon } from '@shared/icons';
import { ExtensionPreview } from './ExtensionPreview';

type Props = ComponentProps<typeof ExtensionPreview> & {
  compact: boolean;
  onInteractive: () => void;
  onExpand?: () => void;
};

/** User-selected native renderer proof, not silently substituted for the live geometry. */
export function MaterialViewport({ compact, onInteractive, onExpand, ...props }: Props) {
  const [status,setStatus] = useState<'loading'|'ready'|'error'>('loading');
  return <div className={'fl-model-viewport fl-model-material' + (compact ? ' is-compact' : '')}
    aria-label="原生材质图" data-model-material-view onPointerDown={event=>event.stopPropagation()}>
    <div className="fl-model-material-stage">
      <ExtensionPreview {...props} maxSize={compact ? 512 : 1024} className={undefined} onStatus={setStatus} />
      {status !== 'ready' && <span role="status" className="fl-model-render-status">{status==='loading'?'正在渲染原生材质图…':'原生材质图不可用，可返回交互模型'}</span>}
    </div>
    <div className="fl-model-controls">
      <span><ImageIcon size={13} /> 原生材质图</span>
      <button type="button" className="fl-bw-btn" aria-label="返回交互模型" title="返回交互模型" onClick={onInteractive}><EyeIcon size={14}/>{!compact && ' 交互模型'}</button>
      {onExpand && <button type="button" className="fl-bw-btn" aria-label="打开大型模型预览" title="打开大型模型预览" onClick={onExpand}><ExternalLinkIcon size={14}/></button>}
    </div>
  </div>;
}
