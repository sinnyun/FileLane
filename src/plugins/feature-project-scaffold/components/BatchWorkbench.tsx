import { useMemo,useRef,useState,useSyncExternalStore } from 'react';
import type { Context } from 'cordis';
import type { PublicArchiveService } from '@shared/publicArchive';
import type { PublicArchiveEntry,TemplateSlotDescriptor } from '@shared/domain';
import { createEmptyIntelligenceConfig } from '@shared/domain';
import { WorkspaceFrameColumns } from '@core/shell/WorkspaceFrame';
import { CheckIcon,FileTextIcon,FolderInputIcon,FolderOpenIcon,LayersIcon,PlayIcon,GridIcon,CopyIcon,SettingsIcon } from '@shared/icons';
import { IPC_COMMANDS,IPC_EVENTS,type TraceDrawBatchGenerateRow,type TraceDrawBatchGenerateRequest } from '@shared/protocol';
import type { ScaffoldRow } from '../types';
import { isNativeTemplate,buildPlannedMaterialNames } from '../logic/tableModel';
import { MAX_ROSTER_ROWS } from '../logic/rosterImport';
import { createBatchDraft,masterSlots,sourceRow,effectiveValues,changeCommon,importIntoDraft,filenameIssue,type ChosenTemplate,type BatchDraft } from '../logic/batchWorkbenchModel';
import { SlotCellInput } from './SlotCellInput';
import { TemplateVariableGrid } from './TemplateVariableGrid';
import { BatchDataImport } from './BatchDataImport';
import { BatchTemplateLibrary } from './BatchTemplateLibrary';
import { BatchLivePreview } from './BatchLivePreview';
import './BatchWorkbench.css';

type Grid=NonNullable<TraceDrawBatchGenerateRequest['grid']>;
const keyOf=(t:ChosenTemplate)=>JSON.stringify([t.id,t.group]);
const hasValue=(value:unknown)=>value!=null&&(typeof value!=='string'||value.trim()!=='');
const imageAssets=(assets:readonly PublicArchiveEntry[])=>assets.filter(a=>/\.(png|jpe?g|bmp|webp|gif)$/i.test(a.sourcePath??''));
function commonAssets(slot:TemplateSlotDescriptor,value:unknown,assets:readonly PublicArchiveEntry[]){
  if(slot.kind==='image'&&typeof value==='string'&&value&&!assets.some(a=>a.sourcePath===value)){
    return [...assets,{id:'current-image',kind:'asset' as const,title:value.split(/[\\/]/).pop()||value,sourcePath:value,category:'',tags:[],createdAt:'',updatedAt:''}];
  }
  return assets;
}

export function BatchWorkbench({ctx,active}:{ctx:Context;active:boolean}){
  const archive=ctx.get('publicArchive') as PublicArchiveService|undefined;
  useSyncExternalStore(cb=>archive?.subscribe(cb)??(()=>{}),()=>archive?.getEntries().map(e=>e.id+':'+e.updatedAt+':'+e.templateSlots?.length).join(',')??'',()=> '');
  const rootPath=useSyncExternalStore(cb=>ctx.canvasState.subscribe(cb),()=>ctx.canvasState.getState().rootPath);
  const templates=(archive?.getTemplates()??[]).filter(isNativeTemplate);
  const assets=imageAssets(archive?.getAssets()??[]),palettes=archive?.getPalettes()??[];
  const [selected,setSelected]=useState<ChosenTemplate|null>(null);
  const [drafts,setDrafts]=useState<Record<string,BatchDraft>>({});
  const [picked,setPicked]=useState<string[]>([]);
  const [collapsed,setCollapsed]=useState(false),[automatic,setAutomatic]=useState(true);
  const [grid,setGrid]=useState<Grid>({columns:1,gapX:5,gapY:5,margin:10});
  const [target,setTarget]=useState<'standalone'|'project'>('standalone'),[outputDir,setOutputDir]=useState('');
  const [working,setWorking]=useState(false),[status,setStatus]=useState(''),[failed,setFailed]=useState(false);
  const [resultPath,setResultPath]=useState('');
  const currentKey=selected?keyOf(selected):'';
  const draft=drafts[currentKey];
  const current=selected?templates.find(t=>t.id===selected.id):undefined;
  const slots=useMemo(()=>selected?masterSlots(selected,templates):[],[selected,templates]);
  const [switchMessage,setSwitchMessage]=useState('');
  const running=useRef(false);
  const alter=(change:(d:BatchDraft)=>BatchDraft)=>{
    if(running.current || !currentKey)return;
    setDrafts(prev=>prev[currentKey]?{...prev,[currentKey]:change(prev[currentKey]!)}:prev);
    setResultPath('');setStatus('');setFailed(false);
  };
  const choose=(id:string,group:string)=>{
    if(running.current)return;
    const next={id,group},key=keyOf(next);
    if(key===currentKey)return;
    setSelected(next);setPicked([]);setResultPath('');setStatus('');setFailed(false);
    setSwitchMessage(draft?'已保留上一组数据，切回即可继续编辑；新组仅继承同名同类型字段。':'');
    setDrafts(prev=>prev[key]?prev:{...prev,[key]:createBatchDraft(next,templates,draft)});
  };
  const enabled=(draft?.rows??[]).filter(row=>row.enabled);
  const actualGrid={...grid,columns:automatic?Math.max(1,Math.ceil(Math.sqrt(enabled.length))):grid.columns};
  const projectMode=target==='project'&&!!rootPath;
  const dirHint=projectMode?(rootPath+'\\02_平面设计文件'):outputDir;
  const dataRows:TraceDrawBatchGenerateRow[]=selected&&current&&draft ? draft.rows.map((row,index)=>({
    id:row.id,enabled:row.enabled,outputFormat:'tracedraw',layout:'archive',saveToProject:true,
    templatePath:current.sourcePath,groupName:selected.group,outputName:row.outputName.trim()||('记录 '+(index+1)),
    targetSubdir:projectMode?'02_平面设计文件':'',values:effectiveValues(draft,row),
    widthMm:row.widthMm,heightMm:row.heightMm,fitToA3:false,
  })):[];
  const blankRows=draft?enabled.filter(r=>slots.some(s=>!hasValue(effectiveValues(draft,r)[s.key])&&!s.defaultValue&&s.kind!=='image')).length:0;
  const usable=enabled.length-blankRows;
  const filenameError=filenameIssue(draft?.fileName??'');
  const gridError=!Number.isInteger(actualGrid.columns)||actualGrid.columns<1||actualGrid.columns>MAX_ROSTER_ROWS||
    [actualGrid.gapX,actualGrid.gapY,actualGrid.margin].some(n=>!Number.isFinite(n)||n<0||n>10000);
  const error=!draft||!current?'先选择档案母版':!selected?.group?'模板需要顶级 TPL_ 分组才能单页拼版':!enabled.length?'没有启用的数据行':enabled.length>MAX_ROSTER_ROWS?'一次最多 200 行':filenameError||(gridError?'拼版参数无效':'');
  const setValue=(id:string,key:string,value:string|number|boolean)=>alter(d=>({...d,rows:d.rows.map(r=>r.id===id?{...r,values:{...r.values,[key]:value}}:r)}));
  const update=(id:string,patch:Partial<ScaffoldRow>)=>alter(d=>({...d,rows:d.rows.map(r=>r.id===id?{...r,...patch}:r)}));
  const add=()=>alter(d=>{
    if(d.rows.length>=MAX_ROSTER_ROWS||!selected){ctx.ui.pushToast('一次最多 '+MAX_ROSTER_ROWS+' 行','warning');return d;}
    const item={...sourceRow(selected),outputName:'物料 '+(d.rows.length+1)};
    return {...d,rows:[...d.rows,item],selectedId:item.id};
  });
  const remove=(id:string)=>{
    setPicked(prev=>prev.filter(v=>v!==id));
    alter(d=>{const rows=d.rows.filter(r=>r.id!==id);return {...d,rows,selectedId:d.selectedId===id?rows[Math.min(d.rows.findIndex(r=>r.id===id),rows.length-1)]?.id??'':d.selectedId};});
  };
  const pickDirectory=async()=>{
    try{const {path}=await ctx.bridge.invoke(IPC_COMMANDS.HOST_PICK_DIRECTORY,{title:'选择批次图稿输出文件夹'});if(path)setOutputDir(path);return path;}
    catch(cause){ctx.ui.pushToast('选择输出目录失败：'+String(cause),'error');return null;}
  };
  const generate=async()=>{
    if(running.current||!draft||error)return;
    running.current=true;setWorking(true);setStatus('正在准备输出…');setResultPath('');setFailed(false);
    let taskId:ReturnType<typeof ctx.tasks.startTask>|undefined;
    let dispose:(()=>void)|undefined;
    try{
      const state=ctx.canvasState.getState(),epoch=ctx.canvasState.getDocumentEpoch();
      const folder=projectMode?null:outputDir||await pickDirectory();
      if(!projectMode&&!folder){setStatus('已取消，数据仍保留。');return;}
      taskId=ctx.tasks.startTask({category:'other',title:'模板批量生产',total:1});
      dispose=ctx.on(IPC_EVENTS.TRACEDRAW_PROGRESS,p=>{if(p.message){setStatus(p.message);if(taskId)ctx.tasks.updateTask(taskId,{detail:p.message});}});
      const result=await ctx.bridge.invoke(IPC_COMMANDS.TRACEDRAW_BATCH_GENERATE,{
        projectRoot:projectMode?state.rootPath!:'',standaloneOutputDir:projectMode?undefined:folder!,
        batchFileName:draft.fileName.trim(),grid:actualGrid,createDirs:[],rows:dataRows,
      });
      const paths=new Set(result.results.filter(r=>r.ok&&r.outputPath).map(r=>r.outputPath!));
      const detail=result.results.find(r=>!r.ok)?.error;
      if(result.failed||result.succeeded!==enabled.length||paths.size!==1){
        setFailed(true);setStatus('生成失败：'+(detail||result.failed+' 项失败或返回的单页结果不完整。'));ctx.tasks.failTask(taskId,detail||'单页输出不完整');return;
      }
      if(projectMode&&state.rootPath===ctx.canvasState.getState().rootPath&&epoch===ctx.canvasState.getDocumentEpoch()){
        const config=ctx.canvasState.getState().intelligence??createEmptyIntelligenceConfig();
        ctx.canvasState.setIntelligenceConfig({...config,plannedMaterials:buildPlannedMaterialNames(enabled,config.plannedMaterials)});
      }
      const path=[...paths][0]!;setResultPath(path);setStatus('生成完成：'+result.succeeded+' 件已排入同一页。');ctx.ui.pushToast('单页图稿生成成功','success');ctx.tasks.completeTask(taskId);
    }catch(cause){const message='生成失败：'+String(cause);setStatus(message);setFailed(true);ctx.ui.pushToast(message,'error');if(taskId)ctx.tasks.failTask(taskId,message);}
    finally{dispose?.();running.current=false;setWorking(false);}
  };
  const openResult=async(reveal:boolean)=>{
    if(!resultPath)return;
    try{if(reveal)await ctx.bridge.invoke(IPC_COMMANDS.FS_REVEAL_ENTRY,{path:resultPath});else await ctx.bridge.invoke(IPC_COMMANDS.FS_OPEN_ENTRY,{path:resultPath});}
    catch(cause){ctx.ui.pushToast('无法打开：'+String(cause),'error');}
  };
  return <div className="fl-sc-root sc-batch-root" role="region" aria-label="自定义模板批量生产">
    <div className={'sc-batch-workbench'+(collapsed?' is-library-collapsed':'')}>
      <WorkspaceFrameColumns left={{label:'调整模板库宽度',resizable:!collapsed,content:<BatchTemplateLibrary ctx={ctx} templates={templates} chosen={selected} onChoose={choose} collapsed={collapsed} active={active}
        onToggle={()=>setCollapsed(v=>!v)} openTemplates={archive?()=>archive.openPanel('template'):undefined}/>}}
        center={<section className="sc-batch-data" aria-label="变量数据">
        <header className="sc-batch-data-head">
          <div><h3><GridIcon size={16}/>变量数据</h3><small>{current?.title??'从左侧选择已登记的模板'}{selected?' / '+selected.group:''}</small></div>
          {selected&&draft&&<div className="sc-batch-import-actions"><BatchDataImport key={currentKey} source={sourceRow(selected)} slots={slots}
            disabled={working} onImport={incoming=>{alter(d=>importIntoDraft(d,incoming));setPicked([]);}}/></div>}
        </header>
        {draft&&selected&&current?<div className="sc-batch-data-body">

          <section className="sc-batch-common" aria-label="共用变量">
            <div className="sc-batch-fields-head"><h4><CopyIcon size={14}/>共用变量</h4><small>一次填写，应用于所有行</small></div>
            {draft.commonKeys.length?<div className="sc-batch-common-grid">{slots.filter(s=>draft.commonKeys.includes(s.key)).map(s=>{
              const value=draft.commonValues[s.key];
              return <div className="sc-batch-common-field" key={s.key}>
                <div className="sc-batch-field-label"><strong>{s.key}</strong><button type="button" aria-label={'设为逐行 '+s.key} title="改为逐行不同"
                  disabled={working} onClick={()=>alter(d=>changeCommon(d,s.key,false))}><GridIcon size={14}/><span>逐行</span></button></div>
                <SlotCellInput slot={{...s,label:'共用 '+s.key}} value={value} assets={commonAssets(s,value,assets)} palettes={palettes}
                  onChange={v=>alter(d=>({...d,commonValues:{...d.commonValues,[s.key]:v}}))}/>
                {!hasValue(value)&&<small>沿用母版{!s.defaultValue&&s.kind!=='image'?'（未填写）':''}</small>}
              </div>;
            })}</div>:<small>尚无共用变量，可从逐行字段中选择。</small>}
            {slots.some(s=>!draft.commonKeys.includes(s.key))&&<details className="sc-details sc-batch-field-controls"><summary><SettingsIcon size={14}/>逐行字段</summary>
              <div>{slots.filter(s=>!draft.commonKeys.includes(s.key)).map(s=><button key={s.key} type="button"
                aria-label={'设为共用 '+s.key} disabled={working} title="成为共用变量，使用当前行的值" onClick={()=>alter(d=>changeCommon(d,s.key,true))}><CopyIcon size={12}/>{s.key}</button>)}</div></details>}
          </section>
          <TemplateVariableGrid recordLabel="记录名称" rows={draft.rows} selectedId={draft.selectedId} slots={slots.filter(s=>!draft.commonKeys.includes(s.key))}
            assets={assets} palettes={palettes} select={id=>setDrafts(prev=>prev[currentKey]?{...prev,[currentKey]:{...prev[currentKey]!,selectedId:id}}:prev)} update={update} setValue={setValue}
            add={add} remove={remove} selectedRows={picked} onSelectRows={setPicked}
            batchSetValue={(ids,key,value)=>alter(d=>({...d,rows:d.rows.map(r=>ids.includes(r.id)?{...r,values:{...r.values,[key]:value}}:r) }))}/>
        </div>:<div className="sc-batch-empty"><LayersIcon size={34}/><strong>从模板开始批量生产</strong>
          <span>选中左侧母版后，系统会自动生成真实变量列。无需新建项目。</span></div>}
      </section>}
      right={{label:'调整校样宽度',content:active?<BatchLivePreview ctx={ctx} rows={dataRows} selectedId={draft?.selectedId??''} grid={actualGrid} automatic={automatic}
        setAutomatic={v=>{if(!v)setGrid(prev=>({...prev,columns:actualGrid.columns}));setAutomatic(v);}} updateGrid={patch=>setGrid(prev=>({...prev,...patch}))}/>: <div className="sc-live-preview"/>}}/>
    </div>
    <footer className="sc-batch-footer">
      <div className="sc-batch-output">
        {draft&&<label className="sc-batch-filename"><span>批次文件名</span><div><input type="text" aria-label="批次文件名" disabled={working}
          value={draft.fileName} onChange={e=>alter(d=>({...d,fileName:e.target.value}))} placeholder="输入文件名"/><small>{/\.tdraw$/i.test(draft.fileName)?'':'.tdraw'}</small></div></label>}
        <div className="sc-batch-target"><div role="group" aria-label="输出位置">
          <label><input type="radio" name="batch-target" checked={!projectMode} aria-label="独立输出文件夹" disabled={working} onChange={()=>setTarget('standalone')}/>独立目录</label>
          <label><input type="radio" name="batch-target" checked={projectMode} aria-label="当前项目" disabled={working||!rootPath} onChange={()=>setTarget('project')}/>当前项目</label></div>
          {projectMode?<span className="sc-batch-path" title={dirHint}>{dirHint}</span>:<button type="button" disabled={working} onClick={()=>void pickDirectory()}
            aria-label="选择输出文件夹" title={dirHint||'选择输出文件夹'}><FolderInputIcon size={15}/><span>{dirHint||'选择输出文件夹'}</span></button>}</div>
        <button className="primary" type="button" disabled={working||!!error} onClick={()=>void generate()}><PlayIcon size={16}/>{working?'生成中…':'一键批量生成'}</button>
      </div>
      <div className="sc-batch-status">
        <span><strong>{enabled.length}</strong> / {draft?.rows.length??0} 件启用 · {usable} 件字段完整 · {enabled.length?1:0} 页{blankRows?' · '+blankRows+' 行含空字段（沿用母版）':''}</span>
        <span role={failed||error&&draft?'alert':'status'}>{status||error||switchMessage}</span>
        {resultPath&&<div className="sc-batch-result"><CheckIcon size={14}/><span title={resultPath}>{resultPath}</span>
          <button type="button" aria-label="打开成品" onClick={()=>void openResult(false)}><FileTextIcon size={14}/>打开成品</button>
          <button type="button" aria-label="打开输出文件夹" onClick={()=>void openResult(true)}><FolderOpenIcon size={14}/>打开文件夹</button></div>}
      </div>
    </footer>
  </div>;
}
