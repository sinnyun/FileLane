import { useRef, useState, useEffect, useSyncExternalStore } from 'react';
import type { Context } from 'cordis';
import type { CanvasCoordinates } from '@core/services/ui.service';
import type { TrackState, ProjectIntelligenceApi } from '../types';
import { MaterialTrackBoard } from './MaterialTrackBoard';

export function TrackLayer({ ctx, canvas }: { ctx: Context; canvas?: CanvasCoordinates }) {
  const tracks = ctx.get('materialTracks') as TrackState;
  const mode = useSyncExternalStore(tracks.subscribe, tracks.mode);
  return mode === 'tracks' && canvas ? <MaterialRegion ctx={ctx} canvas={canvas} /> : null;
}
export function TrackButton({ ctx }: { ctx: Context }) {
  const tracks = ctx.get('materialTracks') as TrackState;
  const api = ctx.get('projectIntelligence') as ProjectIntelligenceApi;
  const mode = useSyncExternalStore(tracks.subscribe, tracks.mode);
  useSyncExternalStore(api.subscribe, api.getRevision);
  if (!api.isEnabled()) return null;
  const materials = api.getSnapshot()?.materials ?? [];
  const count = materials.filter((m) => !m.isAuxiliary).length || materials.length;
  return (
    <button
      type="button"
      className={mode === 'tracks' ? 'fl-toolbar-btn is-active' : 'fl-toolbar-btn'}
      data-testid="canvas-mode-tracks"
      aria-pressed={mode === 'tracks'}
      onClick={() => ctx.ui.executeCommand('material-tracks.toggle')}
      title="在画布中显示或隐藏物料轨道"
    >
      {count ? '物料看板 (' + count + ')' : '物料看板'}
    </button>
  );
}
function MaterialRegion({ ctx, canvas }: { ctx: Context; canvas: CanvasCoordinates }) {
  // Reserve a world-space area to the left of the workspace, clear of stage lanes.
  const [right] = useState(() => {
    let left = 0;
    for (const item of ctx.canvasState.getState().items.values()) {
      left = Math.min(left, item.position.x);
    }
    return left - 80;
  });
  const region = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = region.current;
    if (!el?.offsetWidth || !el.offsetHeight) return;
    // Keep the top rows readable even for very long projects.
    return canvas.fitRegion?.({
      x: right - el.offsetWidth,
      y: 0,
      width: el.offsetWidth,
      height: Math.min(el.offsetHeight, 800),
    });
  }, [canvas, right]);
  return (
    <div ref={region} className="fl-track-anchor" style={{ left: right, top: 0 }}>
      <MaterialTrackBoard ctx={ctx} />
    </div>
  );
}
