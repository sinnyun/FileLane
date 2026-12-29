import { cleanup,fireEvent, render, screen } from '@testing-library/react';
import { afterEach,expect,it,vi } from 'vitest';
import { FrontendKernel } from '@core/kernel';
import type { CanvasItem } from '@shared/domain';
import type { FolderWorkbenchService } from '@shared/folderWorkbench';
import plugin from '../feature-folder-workbench';
import { FolderGridTransfer } from '../workspace-reactflow/components/FolderGridTransfer';
import { performGridTransfer,type GridTransferRequest } from '../workspace-reactflow/components/gridTransfer';
const live=new Set<FrontendKernel>();
afterEach(()=>{cleanup();for(const k of live)k.dispose();live.clear();vi.restoreAllMocks();});
const folder=(id:string):CanvasItem=>({id,kind:'folder',title:id,sourcePath:'C:/demo/'+id,archiveSource:null,mimeType:null,
 position:{x:0,y:0},size:{width:400,height:300},rotation:0,zIndex:1,parentGroupId:null,displayUrl:null,loadedLod:'lod0',metadata:{}});
const req=():GridTransferRequest=>({sourceId:'A',targetId:'B',sourceDir:'C:/demo/A',targetDir:'C:/demo/B',root:'C:/demo',project:0,
 paths:['C:/demo/A/1.txt','C:/demo/A/2.txt'],sourceCurrent:()=>true});
async function boot(){
 const k=new FrontendKernel();live.add(k);k.registerPlugin(plugin);await k.boot({loadConfig:false});
 k.state.setWorkspaceMeta('test','C:/demo');
 const svc=k.ctx.get('folderWorkbench') as FolderWorkbenchService;
 const a=folder('A'),b=folder('B');k.state.commitGraph({upserts:[a,b]});svc.add(a);svc.add(b);
 vi.spyOn(k.bridge,'isTauri').mockReturnValue(true);
 return k;
}
it('交互弹层默认取消；打开、Esc、不选择均不传输',()=>{
 const finish=vi.fn();const ui=render(<FolderGridTransfer request={req()} finish={finish}/>);
 expect(screen.getByRole('button',{name:'取消'})).toBe(document.activeElement);expect(finish).not.toHaveBeenCalled();
 fireEvent.keyDown(screen.getByRole('button',{name:'取消'}),{key:'Escape'});expect(finish).toHaveBeenCalledWith(null);
 fireEvent.click(screen.getByRole('button',{name:'复制到此处'}));expect(finish).toHaveBeenLastCalledWith('copy');
 fireEvent.click(screen.getByRole('button',{name:'移动到此处'}));expect(finish).toHaveBeenLastCalledWith('move');
 ui.unmount();
});
it('只有确认后的 copy/move 通过原生传输服务；复制不重写来源，移动才刷新真实路径',async()=>{
 const k=await boot(),r=req();k.state.commitGraph({upserts:[{...folder('ref'),kind:'file',sourcePath:r.paths[0]!}]});
 const fn=vi.fn((data:{op:string;paths?:readonly string[];target?:string;mode?:string})=>{
   const from=data.paths![0]!,to=r.targetDir+'/'+from.split('/').pop();
   return {newPath:to,changes:data.mode==='move'?[{from,to}]:[]};
 });
 k.bridge.setMockHandler('fs:tools',fn);
 await performGridTransfer(k.ctx,r,'copy');
 expect(fn).toHaveBeenCalledTimes(2);expect(k.state.getState().items.get('ref')?.sourcePath).toBe(r.paths[0]);
 await performGridTransfer(k.ctx,r,'move');
 expect(fn).toHaveBeenCalledTimes(4);expect(k.state.getState().items.get('ref')?.sourcePath).toBe('C:/demo/B/1.txt');
 expect(k.state.getState().items.size).toBe(3);
});
it('过期的选区、源目录、项目或已移出主容器的目标均不会调用磁盘',async()=>{
 const k=await boot(),fn=vi.fn();k.bridge.setMockHandler('fs:tools',fn);
 const r=req();await performGridTransfer(k.ctx,{...r,sourceCurrent:()=>false},'copy');
 await performGridTransfer(k.ctx,{...r,root:'different'},'move');
 await performGridTransfer(k.ctx,{...r,sourceDir:'C:/other'},'move');
 k.state.loadWorkspaceDocument(k.state.toWorkspaceDocument());await performGridTransfer(k.ctx,r,'move');
 r.project=k.state.getDocumentEpoch();
 (k.ctx.get('folderWorkbench') as FolderWorkbenchService).remove('B');
 await performGridTransfer(k.ctx,r,'move');expect(fn).not.toHaveBeenCalled();
});
it('部分失败只更新成功项；同名拒绝覆盖不做第二次写入',async()=>{
 const k=await boot(),r=req(),confirm=vi.spyOn(window,'confirm').mockReturnValue(false);
 k.state.commitGraph({upserts:r.paths.map((p,i)=>({...folder('ref'+i),kind:'file',sourcePath:p}))});
 const fn=vi.fn((d:{paths?:readonly string[]})=>d.paths?.[0]===r.paths[0]?{newPath:r.targetDir+'/1.txt',changes:[{from:r.paths[0]!,to:r.targetDir+'/1.txt'}]}:
   {conflict:true,canReplace:true,text:'2.txt'});
 k.bridge.setMockHandler('fs:tools',fn);await performGridTransfer(k.ctx,r,'move');
 expect(fn).toHaveBeenCalledTimes(2);expect(confirm).toHaveBeenCalledOnce();
 expect(k.state.getState().items.get('ref0')?.sourcePath).toBe(r.targetDir+'/1.txt');
 expect(k.state.getState().items.get('ref1')?.sourcePath).toBe(r.paths[1]);
});

