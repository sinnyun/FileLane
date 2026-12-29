import { LinkIcon } from '@shared/icons';
import type { Context } from 'cordis';
import { setCanvasEdgeAppearance, useCanvasEdgeAppearance } from '@core/services/canvasEdgeAppearance';
import { EDGE_ROUTE_OPTIONS, isCanvasEdgeRoute } from '@shared/edgeAppearance';
import './EdgeAppearanceToolbar.css';

export function EdgeAppearanceToolbar({ ctx }: { ctx: Context }) {
  const appearance = useCanvasEdgeAppearance(ctx.canvasState);
  return <div className="fl-edge-appearance-toolbar" role="group" aria-label="画布连线显示">
    <label>
      <span><LinkIcon size={13} aria-hidden="true" />连线</span>
      <select className="fl-select" aria-label="连线样式" data-testid="canvas-edge-route"
        title="选择当前项目的连线形状；原有默认保留智能避障和预设"
        value={appearance.route} onChange={event => {
          const route = event.target.value;
          if (isCanvasEdgeRoute(route)) setCanvasEdgeAppearance(ctx.canvasState, { route });
        }}>
        {EDGE_ROUTE_OPTIONS.map(option => <option key={option.id} value={option.id}>{option.label}</option>)}
      </select>
    </label>
    <button type="button" className={'fl-btn' + (appearance.dashed ? ' fl-btn-primary' : '')}
      aria-label="虚线" aria-pressed={appearance.dashed} data-testid="canvas-edge-dash"
      title={appearance.dashed ? '恢复实线（保留分析关联等语义虚线）' : '将连线显示为虚线，可与形状组合'}
      onClick={() => setCanvasEdgeAppearance(ctx.canvasState, { dashed: !appearance.dashed })}>
      <svg width="15" height="12" viewBox="0 0 15 12" aria-hidden="true">
        <path d="M 1 6 H 14" fill="none" stroke="currentColor" strokeWidth="1.5" strokeDasharray="3 2"/>
      </svg>虚线
    </button>
  </div>;
}
