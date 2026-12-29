import { useSyncExternalStore } from 'react';
import { ReactFlowProvider } from '@xyflow/react';
import { act, cleanup, fireEvent, render, within } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { FrontendKernel } from '@core/kernel';
import { IPC_COMMANDS } from '@shared/protocol';
import { BUILTIN_FRONTEND_PLUGINS } from '@plugins/registry';
import { WorkspaceActionsContext } from '@plugins/workspace-reactflow';
import { FolderNode } from '@plugins/workspace-reactflow/components/nodes/FolderNode';
import { indexedEntryToPreviewItem } from '@plugins/workspace-reactflow/components/nodes/helpers';
import { useWorkspaceActions } from '@plugins/workspace-reactflow/components/useWorkspaceActions';
import { createLazyThumbStore } from '@plugins/workspace-reactflow/components/workspaceHelpers';
import type { CanvasItem } from '@shared/domain';

const featureId = 'feature-folder-focus';
const actors = new Set<FrontendKernel>();
afterEach(() => {
  cleanup();
  for (const kernel of actors) kernel.dispose();
  actors.clear();
  vi.restoreAllMocks();
});

function makeFile(id: string, kind: 'file' | 'folder' = 'file') {
  const name = kind === 'folder' ? id : id + '.pdf';
  return indexedEntryToPreviewItem(
    { id, name, path: 'C:/focus-fixture/' + name, kind, size: 1, mtimeMs: 4, mimeType: null },
    null,
  );
}
const first = makeFile('first'), second = makeFile('second'), nested = makeFile('nested', 'folder');
function folder(metadata: CanvasItem['metadata'] = {}): CanvasItem {
  return { ...makeFile('root', 'folder'), sourcePath: 'C:/focus-fixture', metadata: { viewMode: 'list', ...metadata },
    position: { x: 0, y: 0 }, size: { width: 580, height: 300 } };
}
function legacyRecord(file: CanvasItem) {
  return { id: file.id, path: file.sourcePath, name: file.title, kind: file.kind, size: 1, mtimeMs: 4, mimeType: null };
}

// Use the actual Cordis catalog, action hook, FolderNode and per-folder metadata.
// Only hit testing and the surrounding viewport geometry are synthesized in jsdom.
async function open(initial: CanvasItem, children: CanvasItem[]) {
  const kernel = new FrontendKernel();
  actors.add(kernel);
  const plugin = BUILTIN_FRONTEND_PLUGINS.find(p => p.manifest.id === featureId)!;
  expect(plugin).toBeDefined();
  kernel.registerPlugin(plugin);
  await kernel.boot({ loadConfig: false });
  kernel.state.commitGraph({ upserts: [initial] });
  const bridgeCalls = vi.spyOn(kernel.bridge, 'invoke');
  const canvas = document.createElement('div');
  canvas.getBoundingClientRect = () => new DOMRect(0, 0, 1000, 700);
  const lightbox = vi.fn(), focus = vi.fn();
  const args = { ctx: kernel.ctx, containerRef: {current: canvas},
    childDragCleanupRef: {current:null},
    lazyThumbStore: createLazyThumbStore(), dropTargetFolderId:null, focusedContainerId:null,
    handleExpandArchive:vi.fn(), fitView:vi.fn(), screenToFlowPosition: (point:{x:number;y:number}) => point,
    setSelectedEdgeId:vi.fn(), setQuickPeek:vi.fn(), setSideExpandFolderId:vi.fn(),
    setLightboxItem:lightbox, setFocusedContainerId:focus, setChildDragGhost:vi.fn() };
  const subscribe = (notify: () => void) => kernel.state.subscribe(notify);
  function MountedFolder() {
    const { actions } = useWorkspaceActions(args);
    const item = useSyncExternalStore(subscribe, () => kernel.state.getState().items.get(initial.id));
    return item ? <WorkspaceActionsContext.Provider value={actions}>
      <FolderNode item={item} childPreviews={children}/>
    </WorkspaceActionsContext.Provider> : null;
  }
  const view = render(<ReactFlowProvider><MountedFolder/></ReactFlowProvider>);
  const host = view.container.querySelector<HTMLElement>('.fl-rf-node')!;
  host.getBoundingClientRect = () => new DOMRect(0, 0, 580, 300);
  const tab = async (enabled: boolean) => {
    await act(async () => { await (enabled ? kernel.enablePlugin(featureId) : kernel.disablePlugin(featureId)); });
    expect(kernel.getPlugin(featureId)?.active).toBe(enabled);
  };
  const main = () => view.container.querySelector<HTMLElement>('.fl-rf-folder-body')!;
  const pane = () => view.container.querySelector<HTMLElement>('.fl-working');
  const rows = (el: HTMLElement) => Array.from(el.querySelectorAll('.fl-rf-folder-list-name'), n => n.textContent);
  return { kernel, view, host, main, pane, rows, tab, lightbox, bridgeCalls };
}

it('hot toggles the live ordinary folder without rewriting storage, duplicates, or loss on v1 reload/project switch', async () => {
  const marked = { ...legacyRecord(first), path: first.sourcePath!.replaceAll('/', String.fromCharCode(92)).toUpperCase() };
  const initial = folder({ workingOpen:true, workingWidth:234, sizePolicy:'auto', unrelated:'keep', workingFiles:JSON.stringify([
    marked, { ...marked, id:'duplicate' }, legacyRecord(makeFile('unavailable')),
  ]) });
  const { kernel, view, main, pane, rows, tab, lightbox } = await open(initial,[first, second]);
  const saved = kernel.state.toWorkspaceDocument();
  const geometry = kernel.state.getState().viewport;
  expect(kernel.getPlugin(featureId)?.active).toBe(true);
  expect(rows(main())).toEqual([second.title]);
  expect(rows(pane()!)).toEqual([first.title,'unavailable.pdf']);
  expect(pane()!.querySelectorAll('.fl-working-missing-item')).toHaveLength(1);
  const host = main();
  for (let i=0; i<2; i++) {
    await tab(false);
    expect(pane()).toBeNull();
    expect(view.container.querySelector('.fl-working-rail')).toBeNull();
    expect(main()).toBe(host);
    expect(rows(main())).toEqual([first.title, second.title]);
    expect(kernel.state.toWorkspaceDocument().items).toEqual(saved.items);
    expect(kernel.state.getState().viewport).toEqual(geometry);
    fireEvent.doubleClick(within(main()).getByText(first.title));
    expect(lightbox.mock.calls.at(-1)?.[0]?.id).toBe(first.id);
    await tab(true);
    expect(rows(pane()!)).toEqual([first.title,'unavailable.pdf']);
    expect(rows(main())).toEqual([second.title]);
  }
  await tab(false);
  act(() => kernel.state.loadWorkspaceDocument({ ...saved, version:1, name:'B', items:[folder()] }));
  await tab(true);
  expect(pane()).toBeNull();
  expect(rows(main())).toEqual([first.title, second.title]);
  act(() => kernel.state.loadWorkspaceDocument({...saved,version:1}));
  expect(rows(pane()!)).toEqual([first.title,'unavailable.pdf']);
  expect(kernel.state.toWorkspaceDocument().items).toEqual(saved.items);
});

it('routes a real tile pointer gesture to this pane only; after unload a drag still creates a canvas reference and keeps the file', async () => {
  const { kernel, view, main, pane, rows, tab } = await open(folder(), [first, second, nested]);
  let hit: Element | null = null;
  const old = Object.getOwnPropertyDescriptor(document,'elementFromPoint');
  Object.defineProperty(document,'elementFromPoint',{configurable:true,value:()=>hit});
  const pointer = { pointerId:8,button:0 };
  const down = (name:string) => fireEvent.pointerDown(within(main()).getByText(name),{...pointer,clientX:14,clientY:22});
  const drag = (target: Element | null,x:number, release=true) => {
    hit=target;
    fireEvent.pointerMove(window,{...pointer,clientX:x,clientY:84});
    if(release) fireEvent.pointerUp(window,{...pointer,clientX:x,clientY:84});
  };
  try {
    const rail = () => view.container.querySelector('.fl-working-rail')!;
    const foreign = rail().cloneNode(true) as HTMLElement;
    foreign.dataset.workingFolder='other-folder';
    down(first.title); drag(foreign,710);
    down(nested.title); drag(rail(),245);
    expect(kernel.state.getState().items.get('root')?.metadata.workingFiles).toBeUndefined();
    expect(kernel.state.getState().relations.size).toBe(0);
    down(first.title); drag(rail(),245);
    expect(rows(pane()!)).toEqual([first.title]);
    expect(rows(main())).toEqual([second.title,nested.title]);
    expect(kernel.state.getState().relations.size).toBe(0);
    expect(Array.from(kernel.state.getState().items.keys())).toEqual(['root']);
    // A focus file dragged back to its own main collection only removes its manual mark.
    fireEvent.pointerDown(within(pane()!).getByText(first.title),{...pointer,clientX:15,clientY:210});drag(main(),245);
    expect(rows(main())).toEqual([first.title,second.title,nested.title]);
    expect(kernel.state.getState().relations.size).toBe(0);
    down(first.title);drag(pane()!,245);
    expect(rows(pane()!)).toEqual([first.title]);
    // Turning the feature off while the pointer is down must not accept a stale drop.
    const marks = kernel.state.getState().items.get('root')!.metadata.workingFiles;
    const stalePane = pane()!;
    down(second.title); drag(stalePane,240,false); await tab(false);
    hit=stalePane;
    fireEvent.pointerUp(window,{...pointer,clientX:240,clientY:84});
    expect(kernel.state.getState().items.get('root')!.metadata.workingFiles).toBe(marks);
    expect(kernel.state.getState().relations.size).toBe(0);
    down(second.title); drag(null,810);
    const ref=Array.from(kernel.state.getState().items.values()).find(item=>item.metadata.isRef);
    expect(ref?.sourcePath).toBe(second.sourcePath);
    expect(Array.from(kernel.state.getState().relations.values()).map(edge=>edge.kind)).toEqual(['reference']);
    expect(rows(main())).toEqual([first.title,second.title,nested.title]);
    await tab(true);
    expect(rows(pane()!)).toEqual([first.title]);
    fireEvent.pointerDown(within(pane()!).getByText(first.title),{...pointer,clientX:250,clientY:42}); drag(null,840);
    expect(kernel.state.getState().relations.size).toBe(2);
    expect(kernel.state.getState().items.get('root')!.metadata.workingFiles).toBe(marks);
  } finally {
    if(old) Object.defineProperty(document,'elementFromPoint',old); else Reflect.deleteProperty(document,'elementFromPoint');
  }
});

it('keeps an empty focus area compact until explicitly resized, without writing defaults', async () => {
  const { kernel, view, pane } = await open(folder({ workingOpen: true }), [first]);
  expect(pane()!.style.getPropertyValue('--fl-working-pane-height')).toBe('80px');
  expect(kernel.state.getState().items.get('root')?.metadata.workingHeight).toBeUndefined();
  fireEvent.keyDown(view.getByRole('separator', { name: '调整焦点区高度' }), { key: 'ArrowDown' });
  expect(pane()!.style.getPropertyValue('--fl-working-pane-height')).toBe('90px');
  expect(kernel.state.getState().items.get('root')?.metadata.workingHeight).toBe(90);
});

it('keeps old dimensions and marks, uses a horizontal divider, and persists only focus height',async()=>{
  const initial=folder({workingOpen:true,workingWidth:204,workingFiles:JSON.stringify([legacyRecord(first)])});
  const {kernel,view,main,pane,host,tab}=await open(initial,[first,second]);
  const sep=view.getByRole('separator',{name:'调整焦点区高度'});
  expect(sep.getAttribute('aria-orientation')).toBe('horizontal');
  expect(main().parentElement?.dataset.folderPanePlacement).toBe('top');
  expect(pane()?.previousElementSibling?.className).toBe('fl-rf-folder-chrome');
  expect(pane()?.nextElementSibling).toBe(sep);expect(sep.nextElementSibling).toBe(main());
  expect(pane()!.style.getPropertyValue('--fl-working-pane-height')).toBe('153px');
  expect(kernel.state.getState().items.get('root')?.metadata.workingHeight).toBeUndefined();
  fireEvent.keyDown(sep,{key:'ArrowDown'});
  expect(kernel.state.getState().items.get('root')?.metadata.workingHeight).toBe(163);
  fireEvent.keyDown(sep,{key:'ArrowUp'});
  expect(kernel.state.getState().items.get('root')?.metadata.workingHeight).toBe(153);
  fireEvent.keyDown(sep,{key:'ArrowUp'});
  expect(kernel.state.getState().items.get('root')?.metadata.workingHeight).toBe(143);
  expect(kernel.state.getState().items.get('root')?.metadata.workingWidth).toBe(204);
  expect(kernel.state.getState().items.get('root')?.size).toEqual(initial.size);
  fireEvent.click(view.getByRole('button',{name:'收起焦点区'}));
  expect(view.getByRole('button',{name:'展开焦点区'})).toBe(host.querySelector('.fl-working-rail'));
  expect(view.getByRole('button',{name:'展开焦点区'}).nextElementSibling).toBe(main());
  expect(kernel.state.getState().items.get('root')?.size).toEqual(initial.size);
  fireEvent.click(view.getByRole('button',{name:'展开焦点区'}));
  expect(pane()!.style.getPropertyValue('--fl-working-pane-height')).toBe('143px');
  const marks=kernel.state.getState().items.get('root')!.metadata.workingFiles;
  await tab(false);expect(pane()).toBeNull();await tab(true);expect(kernel.state.getState().items.get('root')?.metadata.workingFiles).toBe(marks);
  expect(pane()!.style.getPropertyValue('--fl-working-pane-height')).toBe('143px');
});

it('does not reissue the initial lazy-directory page read when its optional pane toggles', async () => {
  const {tab,bridgeCalls,rows,main} = await open(folder({lazyDirectory:true, workingOpen:true}), [second]);
  const calls = () => bridgeCalls.mock.calls.filter(([cmd]) => cmd===IPC_COMMANDS.FS_LIST_CHILDREN).length;
  expect(calls()).toBe(1);
  await tab(false); await tab(true); await tab(false);
  expect(calls()).toBe(1);
  expect(rows(main())).toContain(second.title);
});
