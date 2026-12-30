import {it,expect,vi} from 'vitest';
import {cleanup,fireEvent,render,screen,waitFor,within} from '@testing-library/react';
import {FrontendKernel} from '@core/kernel';
import {IPC_COMMANDS} from '@shared/protocol';
import {featureProjectScaffoldPlugin} from '../feature-project-scaffold';
import {featurePublicArchivePlugin} from '../feature-public-archive';
import {ProjectScaffoldPanel} from '../feature-project-scaffold/components/ProjectScaffoldPanel';

it('pastes an arbitrary master into an editable table, cancels cleanly, then saves one sheet without opening or changing a project',async()=>{
  const kernel=new FrontendKernel();
  try {
    vi.spyOn(kernel.bridge,'isTauri').mockReturnValue(true);
    const group='TPL_奖状';
    const slots=['奖项','颁奖单位'].map(key=>({key,kind:'text' as const,label:key,layerName:group,pageIndex:1,defaultValue:''}));
    kernel.bridge.setMockHandler('public-archive:load',()=>({filePath:'D:/mock/meta.json',store:{version:2,storageDir:'D:/mock',updatedAt:'',entries:[{
      id:'certificate',kind:'template' as const,title:'奖状',category:'',sourcePath:'D:/mock/award.tdraw',tags:[],createdAt:'',updatedAt:'',
      templateSlots:[{key:group,kind:'frame' as const,label:'组',layerName:group,pageIndex:1,defaultValue:''},...slots,...slots],
    }]}}));
    for(const plugin of [featurePublicArchivePlugin,featureProjectScaffoldPlugin]){kernel.registerPlugin(plugin);await kernel.enablePlugin(plugin.manifest.id);}
    await kernel.ctx.publicArchive!.reload();
    const setPlan=vi.spyOn(kernel.state,'setIntelligenceConfig');
    const invoke=vi.spyOn(kernel.bridge,'invoke');
    render(<ProjectScaffoldPanel ctx={kernel.ctx} embedded/>);
    fireEvent.change(screen.getByLabelText('选择自定义模板'),{target:{value:JSON.stringify(['certificate',group])}});
    expect(screen.getByRole('table',{name:'模板变量表'})).toBeVisible();
    fireEvent.change(within(screen.getByRole('region',{name:'当前物料设置'})).getByLabelText('颁奖单位'),{target:{value:'城市协会'}});
    fireEvent.click(screen.getByText('粘贴清单导入'));
    fireEvent.change(screen.getByLabelText('粘贴物料清单'),{target:{value:'奖项\n金奖\n银奖\n铜奖'}});
    fireEvent.click(screen.getByRole('button',{name:'导入清单'}));
    const table=within(screen.getByRole('table',{name:'模板变量表'}));
    expect(table.getAllByRole('row')).toHaveLength(4);
    fireEvent.change(table.getByLabelText('第 2 行 奖项'),{target:{value:'最佳贡献'}});
    expect(screen.getByLabelText('合并为单页拼版')).toBeChecked();
    expect(screen.getByLabelText('独立输出文件夹')).toBeChecked();
    kernel.bridge.setMockHandler(IPC_COMMANDS.HOST_PICK_DIRECTORY,()=>({path:null}));
    fireEvent.click(screen.getByRole('button',{name:'一键批量生成'}));
    await waitFor(()=>expect(invoke.mock.calls.some(([cmd])=>cmd===IPC_COMMANDS.HOST_PICK_DIRECTORY)).toBe(true));
    await waitFor(()=>expect(screen.getByRole('button',{name:'一键批量生成'})).toBeEnabled());
    expect(invoke.mock.calls.some(([cmd])=>cmd===IPC_COMMANDS.TRACEDRAW_BATCH_GENERATE)).toBe(false);
    kernel.bridge.setMockHandler(IPC_COMMANDS.HOST_PICK_DIRECTORY,()=>({path:'D:/mock/output'}));
    kernel.bridge.setMockHandler(IPC_COMMANDS.TRACEDRAW_BATCH_GENERATE,request=>({createdDirs:[],succeeded:3,failed:0,
      results:request.rows.map(r=>({rowId:r.id,ok:true,previewPath:null,error:null,outputPath:'D:/mock/output/awards.tdraw'}))}));
    fireEvent.click(screen.getByRole('button',{name:'选择输出文件夹'}));
    await screen.findByText('D:/mock/output');
    fireEvent.click(screen.getByRole('button',{name:'一键批量生成'}));
    expect(await screen.findByText(/3 件已排入同一页/)).toBeVisible();
    expect(invoke).toHaveBeenCalledWith(IPC_COMMANDS.TRACEDRAW_BATCH_GENERATE,expect.objectContaining({projectRoot:'',
      standaloneOutputDir:'D:/mock/output',createDirs:[],grid:{columns:2,gapX:5,gapY:5,margin:10},
      rows:['金奖','最佳贡献','铜奖'].map(v=>expect.objectContaining({targetSubdir:'',saveToProject:true,templatePath:'D:/mock/award.tdraw',
        groupName:group,values:expect.objectContaining({奖项:v,颁奖单位:'城市协会'})}))}));
    expect(setPlan).not.toHaveBeenCalled();expect(kernel.state.getState().rootPath).toBeFalsy();
  } finally {cleanup();await kernel.dispose();vi.restoreAllMocks();}
});
