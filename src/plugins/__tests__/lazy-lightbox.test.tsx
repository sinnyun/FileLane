import { act, cleanup, fireEvent, render, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { FrontendKernel } from '@core/kernel';
import type { CanvasItem } from '@shared/domain';
import { IPC_COMMANDS } from '@shared/protocol';
import { LightboxOverlay } from '../ui-quicklook/components/LightboxOverlay';

const kernels=new Set<FrontendKernel>();
afterEach(()=>{cleanup();for(const k of kernels)k.dispose();kernels.clear();});
const file=(id:string,path:string,kind:'image'|'file'='file'):CanvasItem=>({
  id,kind,title:path.replaceAll('\\','/').split('/').at(-1)!,sourcePath:path,archiveSource:null,
  mimeType:kind==='image'?'image/png':'text/plain',position:{x:0,y:0},size:{width:100,height:100},
  rotation:0,zIndex:0,parentGroupId:null,displayUrl:null,loadedLod:'lod0',metadata:{},
});
async function boot(){
  const k=new FrontendKernel();kernels.add(k);await k.boot({loadConfig:false});
  return k;
}
it('opens the real lazy text snapshot without materializing a graph node and actually reads its bounded native snippet',async()=>{
  const k=await boot();
  const lazy=file('lazy-history','C:/project/A/历史版本/同名.txt');
  const snippet=vi.fn(()=> '这是历史版本中的真实文本');
  const open=vi.fn(({path}:{path:string})=>({opened:true,path}));
  k.bridge.setMockHandler(IPC_COMMANDS.LIBRARY_ARCHIVE,snippet);
  k.bridge.setMockHandler(IPC_COMMANDS.FS_OPEN_ENTRY,open);
  const view=render(<LightboxOverlay ctx={k.ctx}/>);
  act(()=>k.ctx.emit('ui:open-lightbox',{itemId:lazy.id,item:lazy}));
  await waitFor(()=>expect(view.getByLabelText('文本预览').textContent).toBe('这是历史版本中的真实文本'));
  expect(snippet).toHaveBeenCalledWith({action:'snippet',path:'C:/project/A/历史版本',rel:'同名.txt'});
  expect(view.getByText(lazy.sourcePath!)).toBeInTheDocument();
  expect(k.state.getState().items.size).toBe(0);
  fireEvent.click(view.getByRole('button',{name:'打开原文件'}));
  expect(open).toHaveBeenCalledWith({path:lazy.sourcePath});
  fireEvent.keyDown(view.getByRole('button',{name:'Esc 关闭'}),{key:'Escape'});
  expect(view.queryByRole('dialog')).toBeNull();
});
it('renders the original lazy image with the available thumbnail as fallback; switching projects dismisses the transient preview',async()=>{
  const k=await boot();k.state.setWorkspaceMeta('A','C:/project/A');
  const image=file('lazy-img','C:/project/A/original.png','image');
  image.displayUrl='asset://localhost/thumb.png';
  const url=vi.spyOn(k.bridge,'toAssetUrl').mockImplementation(path=>'asset://localhost/original.png?source='+encodeURIComponent(path));
  const view=render(<LightboxOverlay ctx={k.ctx}/>);
  act(()=>k.ctx.emit('ui:open-lightbox',{itemId:image.id,item:image}));
  const img=view.getByAltText('original.png');
  expect(img.getAttribute('src')).toContain('asset://localhost/original.png');
  expect(url).toHaveBeenCalledWith(image.sourcePath);
  fireEvent.error(img);
  expect(view.getByAltText('original.png').getAttribute('src')).toBe(image.displayUrl);
  expect(k.state.getState().items.has(image.id)).toBe(false);
  act(()=>k.state.setWorkspaceMeta('B','D:/project/B'));
  expect(view.queryByRole('dialog')).toBeNull();
  act(()=>k.state.setWorkspaceMeta('A','C:/project/A'));
  expect(view.queryByRole('dialog')).toBeNull();
});
it('uses the current graph record instead of a conflicting stale snapshot and closes if the graph node disappears',async()=>{
  const k=await boot();
  const actual=file('existing','C:/project/current.txt');
  const stale=file('existing','C:/project/stale.txt');
  k.state.commitGraph({upserts:[actual]});
  const snippet=vi.fn(()=> 'current record');
  k.bridge.setMockHandler(IPC_COMMANDS.LIBRARY_ARCHIVE,snippet);
  const view=render(<LightboxOverlay ctx={k.ctx}/>);
  act(()=>k.ctx.emit('ui:open-lightbox',{itemId:actual.id,item:stale}));
  await waitFor(()=>expect(view.getByLabelText('文本预览').textContent).toBe('current record'));
  expect(snippet).toHaveBeenCalledWith({action:'snippet',path:'C:/project',rel:'current.txt'});
  expect(view.queryByText(stale.sourcePath!)).toBeNull();
  act(()=>k.state.commitGraph({deletes:[actual.id]}));
  expect(view.queryByRole('dialog')).toBeNull();
});
