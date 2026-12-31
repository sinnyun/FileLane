import { useEffect, useRef, useState } from 'react';
import { ExternalLinkIcon, ImageIcon, MinusIcon, PlusIcon, RotateCwIcon } from '@shared/icons';
import { defaultModelCamera, orbitModel, zoomModel, type ModelCamera, type ModelMesh } from '../logic/modelMesh';
import { createModelRenderer } from '../logic/modelRenderer';

export function ModelViewport({ mesh, title, camera, compact, onExpand, onMaterial, onError }: {
  mesh: ModelMesh;
  title: string;
  camera: React.RefObject<ModelCamera>;
  compact: boolean;
  onExpand?: () => void;
  onMaterial?: () => void;
  onError: () => void;
}) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const redraw = useRef<() => void>(() => {});
  const [starting, setStarting] = useState(mesh.format === 2);
  const drag = useRef<{ pointerId: number; x: number; y: number } | null>(null);
  const failure = useRef(onError);
  failure.current = onError;
  useEffect(() => {
    const canvas = canvasRef.current!;
    let live = true;
    let renderer: ReturnType<typeof createModelRenderer> | null = null;
    let frame = 0;
    const schedule = () => {
      if (!frame) frame = requestAnimationFrame(() => {
        frame = 0;
        try { renderer?.draw(camera.current); } catch { failure.current(); }
      });
    };
    redraw.current = schedule;
    const onWheel = (event: WheelEvent) => {
      event.preventDefault();
      event.stopPropagation();
      const factor = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? 200 : 1;
      zoomModel(camera.current, Math.exp(-Math.max(-200, Math.min(200, event.deltaY * factor)) * .002));
      schedule();
    };
    const lost = (event: Event) => { event.preventDefault(); failure.current(); };
    let observer: ResizeObserver | null = null;
    async function start() {
      try {
        if (mesh.format === 2) {
          const { createRichModelRenderer } = await import('../logic/threeModelRenderer');
          if (!live) return;
          renderer = createRichModelRenderer(canvas, mesh);
        } else renderer = createModelRenderer(canvas, mesh);
        if (!live) return;
        setStarting(false);
        observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(schedule);
        observer?.observe(canvas);
        canvas.addEventListener('wheel', onWheel, { passive: false });
        canvas.addEventListener('webglcontextlost', lost);
        schedule();
      } catch { if (live) failure.current(); }
    }
    void start();
    return () => {
      live=false;
      observer?.disconnect();
      cancelAnimationFrame(frame);
      canvas.removeEventListener('wheel', onWheel);
      canvas.removeEventListener('webglcontextlost', lost);
      redraw.current = () => {};
      renderer?.dispose();
    };
  }, [mesh, camera]);

  function zoom(factor: number) { zoomModel(camera.current, factor); redraw.current(); }
  function reset() { camera.current = defaultModelCamera(); redraw.current(); }
  return <div className={'fl-model-viewport' + (compact ? ' is-compact' : '')} data-model-viewer
    data-triangles={mesh.triangleCount} data-model-format={mesh.format} aria-busy={starting} onPointerDown={e => e.stopPropagation()} onDragStart={e => { e.preventDefault(); e.stopPropagation(); }}>
    <canvas ref={canvasRef} className="fl-model-canvas" tabIndex={0} role="img" aria-label={'可旋转的 3D 模型：' + title}
      aria-description="拖动或方向键旋转，滚轮或加减键缩放，Home 恢复视角"
      onPointerDown={event => {
        if (event.button !== 0 || drag.current) return;
        event.preventDefault();
        event.currentTarget.focus({ preventScroll: true });
        drag.current = { pointerId: event.pointerId, x: event.clientX, y: event.clientY };
        event.currentTarget.setPointerCapture(event.pointerId);
      }}
      onPointerMove={event => {
        const current = drag.current;
        if (!current || current.pointerId !== event.pointerId) return;
        orbitModel(camera.current, event.clientX - current.x, event.clientY - current.y);
        drag.current = { pointerId: current.pointerId, x: event.clientX, y: event.clientY };
        redraw.current();
      }}
      onLostPointerCapture={() => { drag.current = null; }}
      onPointerCancel={() => { drag.current = null; }}
      onPointerUp={event => {
        if (drag.current?.pointerId !== event.pointerId) return;
        drag.current = null;
        if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId);
      }}
      onKeyDown={event => {
        if (event.key === 'ArrowLeft') orbitModel(camera.current,-10,0);
        else if (event.key === 'ArrowRight') orbitModel(camera.current,10,0);
        else if (event.key === 'ArrowUp') orbitModel(camera.current,0,-10);
        else if (event.key === 'ArrowDown') orbitModel(camera.current,0,10);
        else if (event.key === '+' || event.key === '=') zoom(1.2);
        else if (event.key === '-') zoom(1/1.2);
        else if (event.key === 'Home') reset();
        else return;
        event.preventDefault(); event.stopPropagation(); redraw.current();
      }} />
    {starting && <span className="fl-model-render-status" role="status">正在准备三维材质…</span>}
    <div className="fl-model-controls">
      <span title="拖动旋转，滚轮缩放">{compact ? '3D 模型' : '拖动旋转 · 滚轮缩放'}</span>
      <button type="button" title="缩小模型" aria-label="缩小模型" className="fl-bw-btn" onClick={() => zoom(1/1.2)}><MinusIcon size={14} /></button>
      <button type="button" title="放大模型" aria-label="放大模型" className="fl-bw-btn" onClick={() => zoom(1.2)}><PlusIcon size={14} /></button>
      <button type="button" title="恢复初始模型视角" aria-label="恢复初始模型视角" className="fl-bw-btn" onClick={reset}><RotateCwIcon size={14} /></button>
      {onMaterial && <button type="button" className="fl-bw-btn" title="查看原生材质图" aria-label="查看原生材质图" onClick={onMaterial}><ImageIcon size={14} /></button>}
      {onExpand && <button type="button" title="打开大型模型预览" aria-label="打开大型模型预览" className="fl-bw-btn" onClick={onExpand}><ExternalLinkIcon size={14} /></button>}
    </div>
  </div>;
}
