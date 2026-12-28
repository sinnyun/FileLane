import { notePaperSkin } from '../workspace-reactflow/components/notePaperSkin';
import { noteWrapperAttributes } from '../workspace-reactflow/logic/notePreview';
import { act, cleanup, fireEvent, render } from '@testing-library/react';
import { ReactFlowProvider } from '@xyflow/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { CanvasItem } from '@shared/domain';
import { NoteNode } from '../workspace-reactflow/components/nodes/NoteNode';
import {
  NoteOverviewContext,
  NoteOverviewStore,
  noteOverviewBand,
  plainOverviewNote,
} from '../workspace-reactflow/components/noteOverviewStore';
import { EMPTY_WORKSPACE_ACTIONS, WorkspaceActionsContext } from '../workspace-reactflow';

const note: CanvasItem = {
  id: 'ordinary-note',
  kind: 'note',
  title: '项目说明.md',
  sourcePath: null,
  archiveSource: null,
  mimeType: null,
  position: { x: 100, y: 50 },
  size: { width: 200, height: 120 },
  rotation: 0,
  zIndex: 1,
  parentGroupId: null,
  displayUrl: null,
  loadedLod: 'lod0',
  metadata: { content: '文字仍在' },
};
afterEach(cleanup);

describe('small projected notes on the shared graph', () => {
  it('uses actual projected size and retains uncommon, locked, grouped, rotated and non-note content', () => {
    expect(plainOverviewNote(note, 0.12)).toBe(true);
    expect(plainOverviewNote({ ...note, size: { width: 999, height: 120 } }, 0.12)).toBe(false);
    for (const alternative of [
      { metadata: { locked: true } },
      { parentGroupId: 'g' },
      { rotation: 12 },
      { kind: 'file' as const },
    ])
      expect(plainOverviewNote({ ...note, ...alternative }, 0.06)).toBe(false);
    expect(noteOverviewBand(0.13, 0)).toBe(0);
    expect(noteOverviewBand(0.13, 0.12)).toBe(0.16);
    expect(noteOverviewBand(0.18, 0.16)).toBe(0);
  });
  it('restores only hovered/focused IDs; wiring and zoom restore every native card', () => {
    const s = new NoteOverviewStore();
    s.configure(true, 0.05);
    const a = vi.fn(),
      b = vi.fn();
    const off = s.subscribe('a', a);
    s.subscribe('b', b);
    s.setHot('hover', 'a');
    expect(s.read('a')).toBe(0);
    expect(s.read('b')).toBe(0.06);
    expect(a).toHaveBeenCalledTimes(1);
    expect(b).not.toHaveBeenCalled();
    s.setHot('focus', 'a');
    s.setHot('hover', 'b');
    expect(s.read('a')).toBe(0);
    s.setHot('hover', null);
    s.setWiring(true);
    expect(s.read('b')).toBe(0);
    s.setWiring(false);
    expect(s.read('b')).toBe(0.06);
    s.camera(1);
    expect(s.read('b')).toBe(0);
    s.configure(false, 0.05);
    expect(s.read('b')).toBe(0);
    off();
  });
  it('uses the current pointer on a hybrid display and restores direct contact before click', () => {
    const s = new NoteOverviewStore();
    s.configure(true, 0.05);
    s.inputMode('mouse');
    expect(s.read(note.id)).toBe(0.06);
    for (const direct of ['touch', 'pen']) {
      s.inputMode(direct);
      expect(s.read(note.id)).toBe(0);
      s.inputMode('mouse');
      expect(s.read(note.id)).toBe(0.06);
    }
    s.setHot('focus', note.id);
    expect(s.read(note.id)).toBe(0);
    s.configure(false, 0.05);
    s.inputMode('mouse');
    expect(s.read('another')).toBe(0);
  });
  it('remeasures restored native handles exactly once per live element, before direct input', async () => {
    const s = new NoteOverviewStore(),
      measure = vi.fn();
    const a = document.createElement('div'),
      b = document.createElement('div');
    document.body.append(a, b);
    s.setMeasure(measure);
    try {
      s.restored('a', a);
      s.restored('a', a);
      s.restored('b', b);
      b.remove();
      s.flushMeasurements();
      expect(measure).toHaveBeenCalledTimes(1);
      const batch = measure.mock.calls[0]![0];
      expect([...batch.keys()]).toEqual(['a']);
      expect(batch.get('a')).toEqual({ id: 'a', nodeElement: a, force: true });
      await Promise.resolve();
      expect(measure).toHaveBeenCalledTimes(1);
    } finally {
      a.remove();
      b.remove();
      s.setMeasure(null);
    }
  });
  it('retains actual title, excerpt, editor draft/commit, native ports and toolbar', () => {
    const s = new NoteOverviewStore();
    s.configure(true, 0.05);
    const updateItemMetadata = vi.fn();
    const jsx = (selected: boolean) => (
      <ReactFlowProvider>
        <WorkspaceActionsContext.Provider
          value={{ ...EMPTY_WORKSPACE_ACTIONS, updateItemMetadata }}
        >
          <NoteOverviewContext.Provider value={s}>
            <div className="react-flow__node" data-id={note.id} {...noteWrapperAttributes(note)}>
              <NoteNode item={note} selected={selected} />
            </div>
          </NoteOverviewContext.Provider>
        </WorkspaceActionsContext.Provider>
      </ReactFlowProvider>
    );
    const { container, rerender } = render(jsx(false));
    const compact = () =>
      container.querySelector<HTMLElement>('.react-flow__node[data-fl-note-title]:empty');
    expect(compact()?.dataset.flNoteTitle).toBe('项目说明.md');
    expect(compact()?.dataset.flNotePreview).toContain('文字仍在');
    act(() => s.setHot('hover', note.id));
    expect(compact()).toBeNull();
    expect(container.querySelectorAll('.react-flow__handle').length).toBe(2);
    fireEvent.doubleClick(container.querySelector('.fl-rf-note-body')!);
    const editor = container.querySelector('textarea')!;
    fireEvent.change(editor, { target: { value: '修改后的正文' } });
    act(() => {
      s.setHot('hover', null);
      s.camera(1);
      s.camera(0.05);
    });
    expect(container.querySelector('textarea')?.value).toBe('修改后的正文');
    fireEvent.keyDown(editor, { key: 'Enter', ctrlKey: true });
    expect(updateItemMetadata).toHaveBeenCalledWith(note.id, {
      content: '修改后的正文',
      summary: '修改后的正文',
    });
    expect(compact()).not.toBeNull();
    rerender(jsx(true));
    expect(compact()).toBeNull();
    expect(container.querySelector('.fl-rf-note-toggle')).not.toBeNull();
  });
});

it('reuses the same paper skin per theme, keeping a folded corner and only ruling blank notes', () => {
  const colors = { canvas: '#fff', edge: '#abc', muted: '#555' };
  const body = (ruled: boolean) => decodeURIComponent(notePaperSkin(colors, ruled));
  expect(body(true).match(/<rect /g)).toHaveLength(3);
  expect(body(false)).not.toContain('<rect ');
  expect(body(false)).toContain('M184 0h16v16z');
  expect(body(true)).toContain('fill="#555"');
  expect(notePaperSkin(colors, true)).toBe(notePaperSkin({ ...colors }, true));
  expect(notePaperSkin({ ...colors, canvas: '#101010' }, true)).not.toBe(
    notePaperSkin(colors, true),
  );
});
