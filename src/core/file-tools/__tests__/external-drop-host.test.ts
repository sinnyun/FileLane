import { PhysicalPosition } from '@tauri-apps/api/dpi';
import type { DragDropEvent } from '@tauri-apps/api/webview';
import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { FrontendKernel } from '../../kernel/kernel';
import {
  type ExternalDropTarget,
  createExternalDropRouter,
  useExternalDropHost,
  useExternalFileDrop,
} from '../externalDrop';

const attach = vi.hoisted(() => vi.fn());
vi.mock('@tauri-apps/api/webviewWindow', () => ({
  getCurrentWebviewWindow: () => ({ onDragDropEvent: attach }),
}));
const originalDpr = window.devicePixelRatio;
const originalHit = document.elementFromPoint;
const position = new PhysicalPosition(90, 60);
const paths = ['C:\\drop\\素材.png'];

function surface(markup: string) {
  document.body.innerHTML = markup;
  const el = document.querySelector<HTMLElement>('#hit')!;
  document.elementFromPoint = vi.fn(() => el);
  return el;
}
function kernel() {
  return {
    bridge: { isTauri: () => true },
    ui: { pushToast: vi.fn() },
  } as unknown as FrontendKernel;
}
afterEach(() => {
  cleanup();
  attach.mockReset();
  document.body.innerHTML = '';
  document.elementFromPoint = originalHit;
  Object.defineProperty(window, 'devicePixelRatio', { value: originalDpr, configurable: true });
});

describe('native drop routing', () => {
  it('routes physical coordinates at 150% once, and clears only its own hover', () => {
    Object.defineProperty(window, 'devicePixelRatio', { value: 1.5, configurable: true });
    const el = surface('<div data-drop-canvas><div id="hit" data-drop-dir="C:/dest"></div></div>');
    const drop = vi.fn(),
      other = vi.fn(),
      rejected = vi.fn();
    const router = createExternalDropRouter(
      new Set([
        { accepts: (t: ExternalDropTarget) => t.kind === 'dir', drop },
        { accepts: () => true, drop: other },
      ]),
      rejected,
    );
    router.receive({ type: 'enter', paths, position });
    expect(el.dataset.dragHover).toBe('true');
    router.receive({ type: 'drop', paths: [...paths, ...paths], position });
    expect(document.elementFromPoint).toHaveBeenLastCalledWith(60, 40);
    expect(drop).toHaveBeenCalledExactlyOnceWith(
      paths,
      { kind: 'dir', path: 'C:/dest', element: el },
      { x: 60, y: 40 },
    );
    expect(other).not.toHaveBeenCalled();
    expect(rejected).not.toHaveBeenCalled();
    expect(el.dataset.dragHover).toBeUndefined();
  });
  it('routes canvas directory decorations to the canvas but never crosses an embedded browser', () => {
    const hit = surface('<div data-drop-canvas><div id="hit" data-drop-dir="C:/folder"></div></div>');
    const drop = vi.fn(), rejected = vi.fn();
    const router = createExternalDropRouter(new Set([{ accepts: t => t.kind === 'canvas', drop }]), rejected);
    router.receive({ type: 'drop', paths, position });
    expect(drop).toHaveBeenCalledExactlyOnceWith(paths, expect.objectContaining({ kind: 'canvas' }), expect.anything());
    hit.dataset.externalBrowser = '';
    router.receive({ type: 'drop', paths, position });
    expect(rejected).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ kind: 'dir' }));
  });
  it('offers destination selection only in the content area of an empty browser tab', () => {
    surface(
      '<div data-drop-pick-dir="right"><div class="fl-fb-scroll"><p id="hit"></p></div></div>',
    );
    const drop = vi.fn(),
      rejected = vi.fn();
    const router = createExternalDropRouter(
      new Set([{ accepts: (t) => t.kind === 'pick-dir', drop }]),
      rejected,
    );
    router.receive({ type: 'drop', paths, position });
    expect(drop.mock.calls[0][1].element.dataset.dropPickDir).toBe('right');
    surface('<div data-drop-pick-dir="right"><button id="hit"></button></div>');
    router.receive({ type: 'drop', paths, position });
    expect(drop).toHaveBeenCalledTimes(1);
    expect(rejected).toHaveBeenCalledExactlyOnceWith(null);
  });
  it('rejects a library virtual folder before it can reach the browser copy handler', () => {
    surface('<div data-workspace="library"><div id="hit" data-drop-dir="C:/locked"></div></div>');
    const rejected = vi.fn(),
      drop = vi.fn();
    const router = createExternalDropRouter(
      new Set([{ accepts: (t: ExternalDropTarget) => t.kind === 'dir', drop }]),
      rejected,
    );
    router.receive({ type: 'drop', paths, position });
    expect(drop).not.toHaveBeenCalled();
    expect(rejected.mock.calls[0][0].kind).toBe('library');
  });
  it('lets a visible archive collector receive a drop instead of the virtual folder under it', () => {
    surface(
      '<div data-workspace="library"><div data-drop-archive data-group="酒店"><div id="hit" data-drop-dir="virtual/path"></div></div></div>',
    );
    const drop = vi.fn(),
      rejected = vi.fn();
    const router = createExternalDropRouter(
      new Set([{ accepts: (t) => t.kind === 'archive', drop }]),
      rejected,
    );
    router.receive({ type: 'drop', paths, position });
    expect(drop.mock.calls[0][1].element.dataset.group).toBe('酒店');
    expect(rejected).not.toHaveBeenCalled();
  });
  it('does not accept invisible targets, empty payloads or leave events', () => {
    surface('<div hidden><div id="hit" data-drop-dir="C:/invisible"></div></div>');
    const drop = vi.fn(),
      rejected = vi.fn();
    const router = createExternalDropRouter(new Set([{ accepts: () => true, drop }]), rejected);
    router.receive({ type: 'drop', paths: [], position });
    router.receive({ type: 'leave' });
    expect(rejected).not.toHaveBeenCalled();
    router.receive({ type: 'drop', paths, position });
    expect(rejected).toHaveBeenCalledExactlyOnceWith(null);
    expect(drop).not.toHaveBeenCalled();
  });
  it('keeps the native subscription between workspace mounts, and ignores late events after unmount', async () => {
    const k = kernel(),
      stop = vi.fn(),
      old = vi.fn(),
      next = vi.fn();
    let fire!: (e: { payload: DragDropEvent }) => void;
    attach.mockImplementation(async (handler) => {
      fire = handler;
      return stop;
    });
    const host = renderHook(() => useExternalDropHost(k));
    const first = renderHook(() => useExternalFileDrop(true, (t) => t.kind === 'dir', old));
    surface('<div id="hit" data-drop-dir="C:/dest"></div>');
    await waitFor(() => expect(attach).toHaveBeenCalledTimes(1));
    act(() => fire({ payload: { type: 'drop', paths, position } }));
    expect(old).toHaveBeenCalledTimes(1);
    first.unmount();
    renderHook(() => useExternalFileDrop(true, (t) => t.kind === 'archive', next));
    surface('<div id="hit" data-drop-archive></div>');
    act(() => fire({ payload: { type: 'drop', paths, position } }));
    expect(next).toHaveBeenCalledTimes(1);
    host.unmount();
    fire({ payload: { type: 'drop', paths, position } });
    expect(stop).toHaveBeenCalledTimes(1);
    expect(attach).toHaveBeenCalledTimes(1);
    expect(next).toHaveBeenCalledTimes(1);
  });
  it('reports a failed native subscription instead of silently ignoring all later drops', async () => {
    attach.mockRejectedValue(new Error('test: source unavailable'));
    const k = kernel();
    renderHook(() => useExternalDropHost(k));
    await waitFor(() =>
      expect(k.ui.pushToast).toHaveBeenCalledWith(expect.stringContaining('拖入'), 'warning', 6000),
    );
  });
});
