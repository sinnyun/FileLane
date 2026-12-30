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
    },{
      id:'second',kind:'template' as const,title:'标签',category:'',sourcePath:'D:/mock/label.tdraw',tags:[],createdAt:'',updatedAt:'',
      templateSlots:[{key:'TPL_2',kind:'frame' as const,label:'组',layerName:'TPL_2',pageIndex:1,defaultValue:''},
        {key:'内容',kind:'text' as const,label:'内容',layerName:'TPL_2',pageIndex:1,defaultValue:''}],
    }]}}));
    for(const plugin of [featurePublicArchivePlugin,featureProjectScaffoldPlugin]){kernel.registerPlugin(plugin);await kernel.enablePlugin(plugin.manifest.id);}
    await kernel.ctx.publicArchive!.reload();
    const setPlan=vi.spyOn(kernel.state,'setIntelligenceConfig');
    const invoke=vi.spyOn(kernel.bridge,'invoke');
    render(<ProjectScaffoldPanel ctx={kernel.ctx} embedded/>);
    fireEvent.click(screen.getByRole('button',{name:'选择模板 奖状 / '+group}));
    expect(screen.getByRole('table',{name:'模板变量表'})).toBeVisible();
    fireEvent.change(screen.getByLabelText('共用 颁奖单位'),{target:{value:'城市协会'}});
    fireEvent.click(screen.getByRole('button',{name:'粘贴表格'}));
    fireEvent.change(screen.getByLabelText('粘贴物料清单'),{target:{value:'奖项\n金奖\n银奖\n铜奖'}});
    fireEvent.click(screen.getByRole('button',{name:'导入清单'}));
    const table=within(screen.getByRole('table',{name:'模板变量表'}));
    expect(table.getAllByRole('row')).toHaveLength(4);
    fireEvent.change(table.getByLabelText('第 2 行 奖项'),{target:{value:'最佳贡献'}});
    fireEvent.change(screen.getByLabelText('批次文件名'),{target:{value:'奖状批次'}});
    fireEvent.click(screen.getByRole('button',{name:'选择模板 标签 / TPL_2'}));
    fireEvent.change(screen.getByLabelText('第 1 行 内容'),{target:{value:'标签 A'}});
    fireEvent.click(screen.getByRole('button',{name:'选择模板 奖状 / '+group}));
    expect(screen.getByLabelText('批次文件名')).toHaveValue('奖状批次');
    expect(screen.getByLabelText('第 2 行 奖项')).toHaveValue('最佳贡献');
    fireEvent.click(screen.getByRole('button',{name:'普通画稿'}));
    expect(screen.getByRole('button',{name:'新增 TraceDraw 草稿'})).toBeVisible();
    fireEvent.click(screen.getByRole('button',{name:'模板批量生产'}));
    expect(screen.getByLabelText('第 2 行 奖项')).toHaveValue('最佳贡献');
    expect(screen.getByRole('radio',{name:'独立输出文件夹'})).toBeChecked();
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
      standaloneOutputDir:'D:/mock/output',batchFileName:'奖状批次',createDirs:[],grid:{columns:2,gapX:5,gapY:5,margin:10},
      rows:['金奖','最佳贡献','铜奖'].map(v=>expect.objectContaining({targetSubdir:'',saveToProject:true,templatePath:'D:/mock/award.tdraw',
        groupName:group,values:expect.objectContaining({奖项:v,颁奖单位:'城市协会'})}))}));
    expect(setPlan).not.toHaveBeenCalled();expect(kernel.state.getState().rootPath).toBeFalsy();
  } finally {cleanup();await kernel.dispose();vi.restoreAllMocks();}
});
