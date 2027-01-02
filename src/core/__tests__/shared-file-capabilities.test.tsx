import { afterEach, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { FrontendKernel } from '../kernel';
import { GlobalLayers } from '../shell/WorkspaceScope';
import { ExtensionToolActions } from '../file-tools/ExtensionToolActions';
import { InteractiveFilePreviewAction } from '../file-tools/InteractiveFilePreviewAction';
import { FileTools } from '../file-tools/FileTools';
import { toolSelection } from '../file-tools/fileExtensionActions';
import { BrowserPreviewPanel } from '../browser-workspace/components/BrowserPreviewPanel';
import { BrowserWorkspace } from '../browser-workspace/components/BrowserWorkspace';
import { createInitialWorkspaceState, saveBrowserWorkspaceState } from '../browser-workspace/logic/store';
import type { FileBrowserItem } from '../file-browser';
import type { ExtensionRecord } from '@shared/extensionHost';
import { IPC_COMMANDS } from '@shared/protocol';
import extensionHost from '../../plugins/feature-extension-host';

const image: FileBrowserItem = { id:'svg', name:'sample.svg', path:'D:/fixture/sample.svg',
  ext:'svg', size:12, mtimeMs:1, category:'image', isDir:false };
const audio: FileBrowserItem = { ...image, id:'wav', name:'sample.wav', path:'D:/fixture/sample.wav',
  ext:'wav', category:'audio' };
const text: FileBrowserItem = { ...image, id:'txt', path:'D:/fixture/sample.txt',
  name:'sample.txt', ext:'txt', category:'other' };
const windows = () => {
  vi.spyOn(navigator, 'platform', 'get').mockReturnValue('Win32');
  Object.defineProperty(HTMLDialogElement.prototype,'showModal',{configurable:true,value:function(this: HTMLDialogElement){ this.open=true; }});
  Object.defineProperty(HTMLDialogElement.prototype,'close',{configurable:true,value:function(this: HTMLDialogElement){ this.open=false; }});
};
let kernel: FrontendKernel;
afterEach(() => { cleanup(); kernel?.dispose(); vi.restoreAllMocks(); localStorage.clear(); });

it('shows the native three-algorithm tool from the same actions as package reports, without imposing worker copy limits', async()=>{
  windows(); kernel = new FrontendKernel();
  await kernel.boot({ loadConfig:false }); vi.spyOn(kernel.bridge,'isTauri').mockReturnValue(true);
  const large={...text,size:600*1024*1024};
  const invoke=vi.fn((_request: unknown)=>({rows:[{label:'SHA-256',value:'256'},{label:'SHA-512',value:'512'},{label:'CRC32',value:'32'}]}));
  // Native FileTools uses the existing FS_TOOLS bridge with job cancellation/progress.
  kernel.bridge.setMockHandler(IPC_COMMANDS.FS_TOOLS, invoke);
  kernel.ui.registerFileTool({id:'fixture.integrity:sha256',label:'计算 SHA256 指纹',
    extensionName:'完整性扩展',extensions:[],run:vi.fn()});
  const draw=(items: readonly FileBrowserItem[])=><>
    <GlobalLayers kernel={kernel}/>
    <ExtensionToolActions ui={kernel.ui} items={items}/>
    <FileTools ui={kernel.ui} bridge={kernel.bridge} state={kernel.state} paths={items.map(x=>x.path)}
      items={items} className="fixture"/>
  </>;
  const view=render(draw([large]));
  const name='多算法文件校验（FileLane 内置）';
  const action=await screen.findByRole('menuitem',{name});
  expect(screen.queryByRole('menuitem',{name:'计算 SHA256 指纹（完整性扩展）'})).toBeNull();
  fireEvent.click(action);
  const dialog=screen.getByRole('dialog',{name:'文件工具'});
  expect(within(dialog).getByRole('button',{name:'文件校验'})).toBeInTheDocument();
  expect(within(dialog).queryByRole('button',{name:'多算法文件校验（FileLane 内置）'})).toBeNull();
  expect(within(dialog).queryByRole('button',{name:'批量改名'})).toBeNull();
  fireEvent.click(within(dialog).getByRole('button',{name:'文件校验 · 运行'}));
  await within(dialog).findByText('SHA-256'); expect(within(dialog).getByText('SHA-512')).toBeInTheDocument();
  expect(within(dialog).getByText('CRC32')).toBeInTheDocument();
  expect(invoke.mock.calls).toHaveLength(1);
  expect(invoke.mock.calls[0][0]).toMatchObject({op:'hash',paths:[large.path],job:expect.any(String)});
  fireEvent.click(within(dialog).getByRole('button',{name:'关闭文件工具'}));
  view.rerender(draw([text]));
  expect(screen.getByRole('menuitem',{name:'计算 SHA256 指纹（完整性扩展）'})).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button',{name:'文件工具'}));
  const old=screen.getByRole('dialog',{name:'文件工具'});
  expect(within(old).getAllByRole('button',{name:'文件校验'})).toHaveLength(1);
  expect(within(old).getByRole('button',{name:'计算 SHA256 指纹（完整性扩展）'})).toBeInTheDocument();
  fireEvent.click(within(old).getByRole('button',{name:'关闭文件工具'}));
  const native=kernel.ui.getSnapshot().fileTools.find(x=>x.id==='core:file-hash')!;
  const lots=Array.from({length:17},(_,i)=>({...text,id:String(i),path:'D:/fixture/'+i+'.txt'}));
  expect(toolSelection(lots,native)).toHaveLength(17);
  expect(toolSelection(lots,{extensions:[]})).toBeNull();
  for(const invalid of [{...text,offline:true},{...text,isDir:true},{...text,path:'https://invalid.example/a.txt'},
    {...text,blob:new File([],text.name)}]) {
    view.rerender(draw([invalid]));expect(screen.queryByRole('menuitem',{name})).toBeNull();
  }
});

function media(enabled=true): ExtensionRecord {
  return { enabled,active:enabled,manifest:{schemaVersion:1,id:'fixture.static-preview',version:'1.0.0',
    name:'Static preview',worker:{entry:'worker.exe'},capabilities:[{kind:'preview',extensions:['svg','wav']}]} };
}

it('explicit static SVG/WAV preview reuses existing extension host modal and disappears on disable',async()=>{
  windows();kernel=new FrontendKernel();
  let row=media();
  kernel.bridge.setMockHandler(IPC_COMMANDS.EXTENSION_HOST_LIST,()=>({extensions:[row]}));
  kernel.bridge.setMockHandler(IPC_COMMANDS.EXTENSION_HOST_SET_ENABLED,({enabled})=>row=media(enabled));
  const preview=vi.fn((_request: unknown)=>({path:'D:/cache/preview.png'}));
  kernel.bridge.setMockHandler(IPC_COMMANDS.EXTENSION_HOST_RENDER_PREVIEW,preview);
  kernel.registerPlugin(extensionHost);await kernel.boot({loadConfig:false});
  await waitFor(()=>expect(kernel.ctx.assetMedia.resolveFilePreview('svg')).not.toBeNull());
  const close=vi.fn(),draw=(item:FileBrowserItem)=><>
    <GlobalLayers kernel={kernel}/><InteractiveFilePreviewAction media={kernel.ctx.assetMedia} item={item} onClose={close}/>
  </>;
  const view=render(draw(image));
  fireEvent.click(screen.getByRole('menuitem',{name:'扩展预览'}));
  const panel=await screen.findByRole('dialog',{name:'扩展文件预览'});
  expect(await within(panel).findByRole('img',{name:image.name})).toHaveAttribute('data-extension-preview','fixture.static-preview@1.0.0');
  expect(preview.mock.calls[0][0]).toMatchObject({path:image.path,maxSize:1024});
  expect(screen.queryByRole('dialog',{name:'3D 模型预览'})).toBeNull();
  fireEvent.click(within(panel).getByRole('button',{name:'关闭扩展文件预览'}));
  view.rerender(draw(audio));
  fireEvent.click(screen.getByRole('menuitem',{name:'扩展预览'}));
  expect(await screen.findByRole('img',{name:audio.name})).toBeInTheDocument();
  expect(close).toHaveBeenCalledTimes(2);
  await act(async()=>{await kernel.ctx.extensionHost!.setEnabled('fixture.static-preview',false);});
  await waitFor(()=>expect(screen.queryByRole('dialog',{name:'扩展文件预览'})).toBeNull());
  expect(screen.queryByRole('menuitem',{name:'扩展预览'})).toBeNull();
});

it('preserves native audio player even when a waveform renderer advertises the same file', async()=>{
  kernel=new FrontendKernel();await kernel.boot({loadConfig:false});
  const waveform=vi.fn(()=>null);
  kernel.ctx.assetMedia.registerFileMedia({id:'waveform',version:'1',thumbnailExtensions:['wav'],
    previewExtensions:['wav'],preview:waveform});
  const noop=()=>{};
  const view=render(<BrowserPreviewPanel ctx={kernel.ctx} bridge={kernel.bridge} currentPath="D:/fixture"
    selectedItems={[audio]} folderSummary={{folders:0,files:1,totalBytes:12}} isDualMode={false}
    onQuickLook={noop} onOpenItem={noop} onRevealPath={noop} onRenameItem={noop} onDeleteItems={noop}
    onCopyItems={noop} onCutItems={noop}/>);
  expect(view.container.querySelector('audio[controls]')).toBeTruthy();
  expect(waveform).not.toHaveBeenCalled();
});

it('uses the actual BrowserWorkspace file-context menu to run native hash with its own status and cancellation route', async()=>{
  windows(); kernel=new FrontendKernel(); await kernel.boot({loadConfig:false});
  vi.spyOn(kernel.bridge,'isTauri').mockReturnValue(true);
  const ws=createInitialWorkspaceState('D:/fixture');ws.layoutMode='single';saveBrowserWorkspaceState(ws);
  kernel.bridge.setMockHandler(IPC_COMMANDS.FS_LIST_CHILDREN,({parentPath})=>{
    const entries=parentPath==='D:/fixture'?[{id:'file',path:text.path,name:text.name,kind:'file' as const,size:text.size,mtimeMs:1,mimeType:null}]:[];
    return {parentPath,entries,totalCount:entries.length,directFolderCount:0,directFileCount:entries.length,totalRecursiveCount:entries.length};
  });
  kernel.bridge.setMockHandler(IPC_COMMANDS.FS_LIST_DRIVES,()=>({drives:[]}));
  kernel.bridge.setMockHandler(IPC_COMMANDS.HOST_LIST_QUICK_ACCESS,()=>({entries:[]}));
  kernel.bridge.setMockHandler(IPC_COMMANDS.FS_CLIPBOARD_HAS_FILES,()=>({supported:false,hasFiles:false,sequence:0}));
  kernel.bridge.setMockHandler(IPC_COMMANDS.FS_WATCH_DIRECTORY,({rootPath})=>({watching:true,rootPath}));
  kernel.bridge.setMockHandler(IPC_COMMANDS.FS_UNWATCH_DIRECTORY,({rootPath})=>({watching:false,rootPath}));
  kernel.bridge.setMockHandler(IPC_COMMANDS.SHELL_BUILD_MENU,()=>({supported:false,sessionId:null,items:[]}));
  kernel.bridge.setMockHandler(IPC_COMMANDS.THUMB_REQUEST_BATCH,({items})=>({queued:items.length}));
  let reject!: (error:Error)=>void;
  const pending=new Promise<never>((_,no)=>{reject=no;});
  const call=vi.fn((r: import('@shared/protocol').FileToolRequest)=>{
    if(r.op==='hash') return pending;
    if(r.op==='cancel') { reject(Error('任务已取消')); return {text:'取消请求已发送'}; }
    if(r.op==='status')return {done:4,total:10,text:'正在校验'};
    return {};
  });
  kernel.bridge.setMockHandler(IPC_COMMANDS.FS_TOOLS,call);
  render(<><GlobalLayers kernel={kernel}/><BrowserWorkspace kernel={kernel}/></>);
  const pane=await screen.findByTestId('bw-pane-left');
  const selected=await within(pane).findByText(text.name);
  fireEvent.click(selected);fireEvent.contextMenu(selected);
  const menu=await screen.findByRole('menuitem',{name:'多算法文件校验（FileLane 内置）'});
  fireEvent.click(menu);
  const dialog=screen.getByRole('dialog',{name:'文件工具'});
  fireEvent.click(within(dialog).getByRole('button',{name:'文件校验 · 运行'}));
  await waitFor(()=>expect(call.mock.calls.some(([r])=>r.op==='status')).toBe(true));
  const hash=call.mock.calls.find(([r])=>r.op==='hash')![0];
  expect(hash.paths).toEqual([text.path]);
  fireEvent.click(within(dialog).getByRole('button',{name:'取消任务'}));
  await within(dialog).findByText(/任务已取消/);
  expect(call.mock.calls.find(([r])=>r.op==='cancel')![0].job).toBe(hash.job);
});
it('retains existing SHA256 and text reports with one request and never launches a filtered subset',async()=>{
  windows();kernel=new FrontendKernel();
  const integrity:ExtensionRecord={enabled:true,active:true,manifest:{schemaVersion:1,id:'io.filelane.extensions.file-integrity',
    name:'文件完整性与校验',version:'1.0.0',worker:{entry:'bin/worker.exe',protocolVersion:2},
    capabilities:[{kind:'tool',id:'sha256-report',label:'计算 SHA256 指纹',extensions:[]}] }};
  const textLens:ExtensionRecord={enabled:true,active:true,manifest:{schemaVersion:1,id:'io.filelane.extensions.text-lens',
    name:'文本分析与 JSON 检查',version:'1.1.0',worker:{entry:'bin/worker.exe',protocolVersion:2},
    capabilities:[{kind:'tool',id:'text-statistics',label:'文本统计',extensions:['txt','json']},
      {kind:'inspector',id:'text-metadata',label:'文本格式属性',extensions:['txt','json']}] }};
  kernel.bridge.setMockHandler(IPC_COMMANDS.EXTENSION_HOST_LIST,()=>({extensions:[integrity,textLens]}));
  const executed=vi.fn((r:{id:string;capabilityId?:string})=>({extensionId:r.id,capabilityId:r.capabilityId!,label:'报告',
    report:{fields:[{label:'结果',value:'ok'}]}}));
  kernel.bridge.setMockHandler(IPC_COMMANDS.EXTENSION_HOST_RUN_TOOL,executed);
  kernel.registerPlugin(extensionHost);await kernel.boot({loadConfig:false});
  await waitFor(()=>expect(kernel.ui.getSnapshot().fileTools).toHaveLength(2));
  vi.spyOn(kernel.bridge,'isTauri').mockReturnValue(true);
  const draw=(items:readonly FileBrowserItem[])=><><GlobalLayers kernel={kernel}/>
    <ExtensionToolActions ui={kernel.ui} items={items}/></>;
  const view=render(draw([text]));
  const integrityLabel='计算 SHA256 指纹（文件完整性与校验）';
  const textLabel='文本统计（文本分析与 JSON 检查）';
  for(const [label,id,cap] of [[integrityLabel,integrity.manifest.id,'sha256-report'],
      [textLabel,textLens.manifest.id,'text-statistics']]) {
    fireEvent.click(screen.getByRole('menuitem',{name:label!}));
    const dialog=await screen.findByRole('dialog',{name:'扩展工具报告'});
    await within(dialog).findByText('ok');
    expect(executed.mock.lastCall?.[0]).toMatchObject({id,capabilityId:cap,paths:[text.path]});
    fireEvent.click(within(dialog).getByRole('button',{name:'关闭扩展工具报告'}));
  }
  expect(executed).toHaveBeenCalledTimes(2);
  view.rerender(draw([text,image]));
  expect(screen.queryByRole('menuitem',{name:textLabel})).toBeNull();
  expect(screen.getByRole('menuitem',{name:integrityLabel})).toBeInTheDocument();
  view.rerender(draw([text,{...image,offline:true}]));
  expect(screen.queryByRole('menuitem',{name:integrityLabel})).toBeNull();
  expect(screen.queryByRole('menuitem',{name:'多算法文件校验（FileLane 内置）'})).toBeNull();
  expect(executed).toHaveBeenCalledTimes(2);
});

it('explains a failed external PNG preview instead of throwing or replacing the original file',async()=>{
  windows();kernel=new FrontendKernel();
  kernel.bridge.setMockHandler(IPC_COMMANDS.EXTENSION_HOST_LIST,()=>({extensions:[media()]}));
  kernel.bridge.setMockHandler(IPC_COMMANDS.EXTENSION_HOST_RENDER_PREVIEW,()=>({path:'https://unsafe.example/image.png'}));
  kernel.registerPlugin(extensionHost);await kernel.boot({loadConfig:false});
  await waitFor(()=>expect(kernel.ctx.assetMedia.resolveFilePreview('svg')).not.toBeNull());
  render(<><GlobalLayers kernel={kernel}/><InteractiveFilePreviewAction media={kernel.ctx.assetMedia} item={image} onClose={()=>{}}/></>);
  fireEvent.click(screen.getByRole('menuitem',{name:'扩展预览'}));
  expect(await screen.findByRole('alert')).toHaveTextContent('原文件未改变');
  expect(screen.queryByRole('img',{name:image.name})).toBeNull();
});
