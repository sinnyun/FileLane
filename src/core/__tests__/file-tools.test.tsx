import { afterEach, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { FrontendKernel } from '../kernel';
import { BrowserWorkspace } from '../browser-workspace/components/BrowserWorkspace';
import { createInitialWorkspaceState, saveBrowserWorkspaceState } from '../browser-workspace/logic/store';
import { ExtensionToolActions } from '../file-tools/ExtensionToolActions';
import type { FileBrowserItem } from '../file-browser';
import { IPC_COMMANDS } from '@shared/protocol';
import type { ExtensionRecord } from '@shared/extensionHost';
import featureExtensionHost from '../../plugins/feature-extension-host';
import { canvasFileSelection, fileRequest } from '../shell/canvasFileRequest';
import type { CanvasItem } from '@shared/domain';
import { diskPatches } from '../file-tools/sync';
import { FileTools } from '../file-tools/FileTools';
import type { StateService } from '../services/state.service';
import type { BridgeService } from '../services/bridge.service';

let root: FrontendKernel | undefined;
afterEach(() => {
  root?.dispose();
  root = undefined;
  cleanup();
  vi.restoreAllMocks();
  localStorage.clear();
});
function folder() {
  return {
    id: 'f',
    kind: 'folder',
    sourcePath: 'C:/art',
    title: 'art',
    metadata: { workingFiles: JSON.stringify([{ path: 'C:/art/a.png', id: 'a', name: 'a.png' }]) },
  } as unknown as CanvasItem;
}
it('rewrites working entries simultaneously, removes moved entries, preserves renamed descendants', () => {
  const f = folder();
  const items = new Map([[f.id, f]]);
  const patch = (changes: { from: string; to: string }[]) =>
    diskPatches(items, changes).patches![0]!;
  const swap = patch([
    { from: 'C:/art/a.png', to: 'C:/art/b.png' },
    { from: 'C:/art/b.png', to: 'C:/art/a.png' },
  ]);
  expect(JSON.parse(String(swap.metadata!.workingFiles))[0].path).toBe('C:/art/b.png');
  expect(patch([{ from: 'C:/art/a.png', to: 'C:/else/a.png' }]).metadata!.workingFiles).toBe('[]');
  const renamed = patch([{ from: 'C:/art', to: 'C:/design' }]);
  expect(renamed.sourcePath).toBe('C:/design');
  expect(JSON.parse(String(renamed.metadata!.workingFiles))[0].path).toBe('C:/design/a.png');
});
it('requires a fresh preview after changing a rename rule', async () => {
  vi.spyOn(window.navigator, 'platform', 'get').mockReturnValue('Win32');
  const proto = HTMLDialogElement.prototype;
  if (!proto.showModal)
    Object.defineProperty(proto, 'showModal', { value: vi.fn(), configurable: true });
  if (!proto.close) Object.defineProperty(proto, 'close', { value: vi.fn(), configurable: true });
  const invoke = vi
    .fn()
    .mockResolvedValue({ paths: ['C:/test/b.txt'], rows: [{ label: 'a.txt', value: 'b.txt' }] });
  root = new FrontendKernel();
  render(
    <FileTools
      ui={root.ui}
      items={[]}
      state={{} as StateService}
      bridge={{ invoke, isTauri: () => true } as unknown as BridgeService}
      paths={['C:/test/a.txt']}
      className="test"
    />,
  );
  const trigger = screen.getByRole('button', {name:'文件工具'});
  expect(trigger.querySelector('svg[aria-hidden="true"]')).not.toBeNull();
  fireEvent.click(trigger);
  const toolButtons = document.querySelectorAll('.fl-tools nav button');
  expect(toolButtons).toHaveLength(14);
  for (const button of toolButtons) expect(button.querySelector('svg[aria-hidden="true"]')).not.toBeNull();
  fireEvent.click(screen.getByText('批量改名'));
  fireEvent.click(screen.getByText('预览变更'));
  expect(await screen.findByText('确认执行 1 项')).toBeTruthy();
  fireEvent.change(screen.getByLabelText('查询或模板'), { target: { value: 'other' } });
  expect(screen.queryByText('确认执行 1 项')).toBeNull();
  expect(invoke.mock.calls[0][1].op).toBe('rename');
});

const textFile: FileBrowserItem = {
  id: 'a', path: 'C:/fixture/a.txt', name: 'a.txt', isDir: false,
  size: 10, mtimeMs: 1, ext: 'txt', category: 'other',
};
function nativeDialogs() {
  vi.spyOn(window.navigator, 'platform', 'get').mockReturnValue('Win32');
  const proto = HTMLDialogElement.prototype;
  Object.defineProperty(proto, 'showModal', { value: function(this: HTMLDialogElement) { this.open = true; }, configurable: true });
  Object.defineProperty(proto, 'close', { value: function(this: HTMLDialogElement) { this.open = false; }, configurable: true });
}
it('uses one active tool registry for panel and shared file menu, with the same runner and selection', async () => {
  nativeDialogs();
  const kernel = root = new FrontendKernel();
  let packaged: ExtensionRecord = {
    manifest: { schemaVersion: 1, id: 'test.packaged', name: '同名扩展', version: '1.0.0',
      worker: { entry: 'worker.exe', protocolVersion: 2 },
      capabilities: [{kind:'tool', id:'calculate', label:'统计', extensions:['txt']}] },
    enabled: true, active: true,
  };
  const builtIn = vi.fn();
  const packagedRun = vi.fn(({ id, capabilityId = 'calculate' }: {id: string; capabilityId?: string}) => ({
    extensionId: id, capabilityId, label: '统计', report: { fields: [] },
  }));
  kernel.bridge.setMockHandler(IPC_COMMANDS.EXTENSION_HOST_LIST, () => ({extensions:[packaged]}));
  kernel.bridge.setMockHandler(IPC_COMMANDS.EXTENSION_HOST_SET_ENABLED, ({enabled}) => packaged = {...packaged, enabled, active:enabled});
  kernel.bridge.setMockHandler(IPC_COMMANDS.EXTENSION_HOST_RUN_TOOL, packagedRun);
  kernel.registerPlugin({ manifest: {id:'builtin', name:'内置', category:'feature', version:'1', description:''},
    inject:['ui'], apply(ctx) {ctx.effect(() => ctx.ui.registerFileTool({
      id:'builtin:calculate', label:'统计', extensionName:'同名扩展', extensions:['txt'], run: builtIn,
    }));} });
  kernel.registerPlugin(featureExtensionHost);
  await kernel.boot({loadConfig:false});
  await waitFor(() => expect(kernel.ui.getSnapshot().fileTools).toHaveLength(2));
  vi.spyOn(kernel.bridge, 'isTauri').mockReturnValue(true);
  const draw = (items: readonly FileBrowserItem[]) => <>
    <FileTools ui={kernel.ui} state={kernel.state} bridge={kernel.bridge} paths={items.map(item=>item.path)}
      items={items} className="test" />
    <ExtensionToolActions ui={kernel.ui} items={items} />
  </>;
  const view = render(draw([textFile]));
  const open = () => fireEvent.click(screen.getByRole('button', {name:'文件工具'}));
  const close = () => fireEvent.click(screen.getByRole('button', {name:'关闭文件工具'}));
  const nameBuiltin = '统计（同名扩展 · builtin:calculate）';
  const namePackaged = '统计（同名扩展 · test.packaged:calculate）';
  const menu = (name: string) => screen.queryByRole('menuitem', {name});
  const panel = (name: string) => screen.queryByRole('button', {name});
  open();
  expect(menu(nameBuiltin)).toBeVisible();
  expect(menu(namePackaged)).toBeVisible();
  expect(panel(nameBuiltin)).toBeVisible();
  expect(panel(namePackaged)).toBeVisible();
  fireEvent.click(panel(nameBuiltin)!);
  expect(screen.queryByRole('dialog')).toBeNull();
  const targets = [{path:textFile.path,name:textFile.name}];
  expect(builtIn).toHaveBeenLastCalledWith(targets);
  fireEvent.click(menu(nameBuiltin)!);
  expect(builtIn).toHaveBeenCalledTimes(2);
  open();
  fireEvent.click(panel(namePackaged)!);
  await waitFor(() => expect(packagedRun).toHaveBeenCalledWith(expect.objectContaining({
    id:'test.packaged', capabilityId:'calculate', paths:[textFile.path],
  })));
  expect(screen.queryByRole('dialog')).toBeNull();

  // Reuse the host's real child lifetime, not a second settings/registry list.
  open();
  await act(async () => { await kernel.ctx.extensionHost!.setEnabled('test.packaged', false); });
  const simpleName = '统计（同名扩展）';
  expect(menu(namePackaged)).toBeNull();
  expect(panel(namePackaged)).toBeNull();
  expect(panel(simpleName)).toBeVisible();
  await act(async () => { await kernel.ctx.extensionHost!.setEnabled('test.packaged', true); });
  await waitFor(() => expect(panel(namePackaged)).toBeVisible());
  await act(async () => { await kernel.disablePlugin('builtin'); });
  expect(panel(nameBuiltin)).toBeNull();
  expect(panel(simpleName)).toBeVisible();
  await act(async () => { await kernel.enablePlugin('builtin'); });
  await waitFor(() => expect(panel(nameBuiltin)).toBeVisible());
  close();

  for (const rejected of [
    {...textFile,id:'unsupported',path:'C:/fixture/b.png'},
    {...textFile,id:'folder',isDir:true,path:'C:/fixture/folder'},
    {...textFile,id:'offline',offline:true,path:'C:/fixture/b.txt'},
    {...textFile,id:'web',path:'https://example.invalid/b.txt'},
    {...textFile,id:'blob',blob:new File(['x'],'b.txt'),path:'C:/fixture/b.txt'},
  ]) {
    view.rerender(draw([textFile,rejected]));
    open();
    expect(screen.queryByRole('group',{name:'扩展文件工具'})).toBeNull();
    expect(screen.queryAllByRole('menuitem')).toHaveLength(0);
    close();
  }
  view.rerender(draw([]));
  open();
  expect(screen.queryByRole('group',{name:'扩展文件工具'})).toBeNull();
  close();
  expect(builtIn).toHaveBeenCalledTimes(2);
  expect(packagedRun).toHaveBeenCalledTimes(1);
});

it('uses the same complete physical canvas selection for toolbar and context-menu, including aliases', () => {
  const node = { ...folder(), id:'a', kind:'file', sourcePath:'C:/art/a.txt', title:'User title', metadata:{size:18} } as CanvasItem;
  const alias = {...node, id:'b', sourcePath:'c:/ART/a.txt'};
  const project = (nodes: CanvasItem[]) => fileRequest({x:0,y:0,targetIds:nodes.map(n=>n.id)},nodes,'C:/art')?.request.items ?? null;
  expect(canvasFileSelection([node,alias])).toEqual(project([node,alias]));
  expect(canvasFileSelection([node,alias])).toHaveLength(1);
  for (const unsupported of [
    {...node,id:'v',kind:'note' as const},
    {...node,id:'a',archiveSource:{archivePath:'C:/a.zip',entryPath:'file.txt'}},
    {...node,id:'m',metadata:{diskMissing:true}},
  ]) {
    expect(canvasFileSelection([node,unsupported])).toBeNull();
    expect(project([node,unsupported])).toBeNull();
  }
  expect(canvasFileSelection([node,undefined])).toBeNull();
});

it('routes actual browser toolbar and context menu against the current tab selection', async () => {
  nativeDialogs();
  const kernel = root = new FrontendKernel();
  await kernel.boot({loadConfig:false});
  const ws = createInitialWorkspaceState('C:/fixture');
  ws.layoutMode = 'single';
  saveBrowserWorkspaceState(ws);
  const run = vi.fn();
  kernel.ui.registerFileTool({ id:'probe:tool', label:'统计', extensionName:'测试扩展', extensions:['txt'], run });
  kernel.bridge.setMockHandler(IPC_COMMANDS.FS_LIST_CHILDREN, ({parentPath}) => {
    const entries = parentPath === 'C:/fixture' ? ['a.txt','b.png'].map((name,i)=>({
      id: String(i), path: parentPath+'/'+name, name, kind: 'file' as const, size: 5,
      mtimeMs: 1, mimeType: null,
    })) : [];
    return {parentPath,entries,totalCount:entries.length,directFolderCount:0,
      directFileCount:entries.length,totalRecursiveCount:entries.length};
  });
  kernel.bridge.setMockHandler(IPC_COMMANDS.FS_LIST_DRIVES, () => ({drives:[]}));
  kernel.bridge.setMockHandler(IPC_COMMANDS.HOST_LIST_QUICK_ACCESS, () => ({entries:[]}));
  kernel.bridge.setMockHandler(IPC_COMMANDS.FS_CLIPBOARD_HAS_FILES, () => ({supported:false,hasFiles:false,sequence:0}));
  kernel.bridge.setMockHandler(IPC_COMMANDS.FS_WATCH_DIRECTORY, ({rootPath}) => ({watching:true,rootPath}));
  kernel.bridge.setMockHandler(IPC_COMMANDS.FS_UNWATCH_DIRECTORY, ({rootPath}) => ({watching:false,rootPath}));
  kernel.bridge.setMockHandler(IPC_COMMANDS.SHELL_BUILD_MENU, () => ({supported:false,sessionId:null,items:[]}));
  kernel.bridge.setMockHandler(IPC_COMMANDS.THUMB_REQUEST_BATCH, ({items}) => ({queued:items.length}));
  vi.spyOn(kernel.bridge, 'isTauri').mockReturnValue(true);
  const view = render(<BrowserWorkspace kernel={kernel}/>);
  const pane = await screen.findByTestId('bw-pane-left');
  const a = await within(pane).findByText('a.txt');
  const b = await within(pane).findByText('b.png');
  const label = '统计（测试扩展）';
  fireEvent.click(a);
  fireEvent.click(screen.getByRole('button',{name:'文件工具'}));
  fireEvent.click(screen.getByRole('button',{name:label}));
  expect(run).toHaveBeenLastCalledWith([{path:'C:/fixture/a.txt',name:'a.txt'}]);
  fireEvent.contextMenu(a);
  fireEvent.click(await screen.findByRole('menuitem',{name:label}));
  expect(run).toHaveBeenCalledTimes(2);

  fireEvent.click(b,{ctrlKey:true});
  fireEvent.click(screen.getByRole('button',{name:'文件工具'}));
  expect(screen.queryByRole('button',{name:label})).toBeNull();
  fireEvent.click(screen.getByRole('button',{name:'关闭文件工具'}));
  fireEvent.contextMenu(a);
  expect(screen.queryByRole('menuitem',{name:label})).toBeNull();
  fireEvent.keyDown(window,{key:'Escape'});

  view.rerender(<BrowserWorkspace kernel={kernel} externalPathRequest={{path:'C:/next',nonce:1,newTab:true}}/>);
  await waitFor(() => expect(within(pane).queryByText('a.txt')).toBeNull());
  fireEvent.click(screen.getByRole('button',{name:'文件工具'}));
  expect(screen.queryByRole('button',{name:label})).toBeNull();
  expect(run).toHaveBeenCalledTimes(2);
});

it('does not execute a stale contributed selection during or after a built-in disk edit', async () => {
  nativeDialogs();
  const kernel = root = new FrontendKernel();
  const run = vi.fn();
  kernel.ui.registerFileTool({ id:'probe:tool', label:'统计', extensionName:'测试扩展', extensions:['txt'], run });
  const destination = 'C:/fixture/renamed.txt';
  let resolvePreview!: (value: {paths:string[]; rows:{label:string;value:string}[]})=>void;
  kernel.bridge.setMockHandler(IPC_COMMANDS.FS_TOOLS, ({op}) => {
    if(op==='rename') return new Promise(resolve => { resolvePreview=resolve; });
    if(op==='applyRename') return { changed:true, changes:[{from:textFile.path,to:destination}], text:'改名成功' };
    return {};
  });
  vi.spyOn(kernel.bridge,'isTauri').mockReturnValue(true);
  const draw = (item: FileBrowserItem) => <FileTools ui={kernel.ui} state={kernel.state} bridge={kernel.bridge}
    paths={[item.path]} items={[item]} className="test"/>;
  const view = render(draw(textFile));
  const label = '统计（测试扩展）';
  fireEvent.click(screen.getByRole('button',{name:'文件工具'}));
  fireEvent.click(screen.getByText('批量改名'));
  fireEvent.click(screen.getByText('预览变更'));
  expect(screen.getByRole('button',{name:label})).toBeDisabled();
  await act(async () => { resolvePreview({paths:[destination],rows:[{label:'a.txt',value:'renamed.txt'}]}); });
  fireEvent.click(await screen.findByText('确认执行 1 项'));
  await screen.findByText('文件已变更，重新打开可使用功能扩展。');
  expect(screen.queryByRole('button',{name:label})).toBeNull();
  expect(run).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button',{name:'关闭文件工具'}));
  view.rerender(draw({...textFile,path:destination,name:'renamed.txt'}));
  fireEvent.click(screen.getByRole('button',{name:'文件工具'}));
  fireEvent.click(screen.getByRole('button',{name:label}));
  expect(run).toHaveBeenCalledWith([{path:destination,name:'renamed.txt'}]);
});
