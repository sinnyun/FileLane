import { createElement } from 'react';
import type { FrontendPluginDefinition } from '@core/kernel';
import { manifest } from './manifest';
import { TrackLayer, TrackButton } from './components/TrackLayer';
import type { ProjectIntelligenceApi, TrackState, CanvasDisplayMode } from './types';

const plugin: FrontendPluginDefinition = {
  manifest,
  inject: {
    ui: { required: true },
    bridge: { required: true },
    canvasState: { required: true },
    projectIntelligence: { required: true },
    lineagePanel: { required: false },
  },
  apply(ctx) {
    const api = ctx.get('projectIntelligence') as ProjectIntelligenceApi;
    let mode: CanvasDisplayMode = 'spatial';
    const listeners = new Set<() => void>();
    const change = (next: CanvasDisplayMode) => {
      if (next === mode) return;
      mode = next;
      if (next === 'spatial') api.setActiveMaterialLens(null);
      for (const listener of listeners) listener();
    };
    const tracks: TrackState = {
      mode: () => mode,
      close: () => change('spatial'),
      subscribe(listener) {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
    };
    ctx.set('materialTracks', tracks);
    const toggle = () => {
      if (mode === 'tracks') return tracks.close();
      const root = ctx.canvasState.getState().rootPath;
      const snapshot = api.getSnapshot();
      change('tracks');
      if (!root && !snapshot)
        ctx.ui.pushToast('请先打开一个项目或本地文件夹，再查看「物料看板」', 'info', 2400);
      else if (!api.isEnabled()) void api.setEnabled(true);
      else if (root && (!snapshot || !snapshot.totalFiles)) void api.analyzeNow();
    };
    ctx.effect(() =>
      api.subscribe(() => {
        if (!api.isEnabled()) tracks.close();
      }),
    );
    ctx.effect(() =>
      ctx.canvasState.subscribeNonViewport((next, prev) => {
        if (next.rootPath !== prev.rootPath) tracks.close();
      }),
    );
    ctx.effect(() =>
      ctx.ui.registerCommand({ id: 'material-tracks.toggle', label: '物料看板', execute: toggle }),
    );
    ctx.effect(() =>
      ctx.ui.registerCanvasOverlay({
        id: 'material-tracks.board',
        space: 'world',
        order: 29,
        component: TrackLayer,
      }),
    );
    ctx.effect(() =>
      ctx.ui.registerToolbarAction({
        id: 'material-tracks.toolbar',
        label: '物料看板',
        order: 36,
        render: () => createElement(TrackButton, { ctx }),
      }),
    );
    ctx.effect(() =>
      ctx.ui.registerContextMenuItem({
        id: 'intel-show-tracks',
        label: '物料看板',
        order: 27,
        group: 'utility',
        when: ({ targetIds }) => targetIds.length === 0 && api.isEnabled(),
        isChecked: () => mode === 'tracks',
        onSelect: toggle,
      }),
    );
    return () => {
      listeners.clear();
      tracks.close();
    };
  },
};
export { MaterialTrackBoard } from './components/MaterialTrackBoard';
export default plugin;
