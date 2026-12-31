import { useMemo, useRef, useState, useSyncExternalStore } from 'react';
import type { Context } from 'cordis';
import { StudioPanel } from '@core/shell/StudioPanel';
import {
  SettingsIcon,
  GridIcon,
  EyeIcon,
  CopyIcon,
  FileTextIcon,
  FolderInputIcon,
  FolderPlusIcon,

  LayersIcon,
  PlayIcon,
  PlusIcon,
  TrashIcon,
} from '@shared/icons';
import { createEmptyIntelligenceConfig } from '@shared/domain';
import type { PublicArchiveService } from '@shared/publicArchive';
import { IPC_COMMANDS, IPC_EVENTS } from '@shared/protocol';
import {
  DEFAULT_SCAFFOLD_DIRS,
  applyGlobalValuesToRows,
  buildPlannedMaterialNames,
  collectDynamicSlots,
  isNativeTemplate,
  layoutValues,
  usesArchive,
  createEmptyScaffoldRow,
} from '../logic/tableModel';
import type { ScaffoldRow } from '../types';
import { canImpose, MAX_ROSTER_ROWS } from '../logic/rosterImport';
import { BatchWorkbench } from './BatchWorkbench';
import { TemplateVariableGrid } from './TemplateVariableGrid';
import { switchRowTemplate } from '../logic/templateSwitch';
import { TemplateListImport } from './TemplateListImport';
import { MaterialInspector } from './MaterialInspector';
import { LayoutPreview } from './LayoutPreview';
import { SlotCellInput } from './SlotCellInput';
import './ProjectScaffoldPanel.css';

function getPublicArchive(ctx: Context): PublicArchiveService | undefined {
  return ctx.get('publicArchive') as PublicArchiveService | undefined;
}

export function ProjectScaffoldToolbarButton({ ctx }: { ctx: Context }) {
  const service = ctx.projectScaffold;
  const open = useSyncExternalStore(
    (cb) => service?.subscribe(cb) ?? (() => {}),
    () => service?.isOpen() ?? false,
    () => false,
  );
  if (!service) return null;
  return (
    <button
      type="button"
      className={open ? 'fl-btn is-active' : 'fl-btn'}
      aria-pressed={open}
      title="打开建项脚手架与模板批量生成"
      onClick={() => service.togglePanel()}
    >
      <FolderPlusIcon size={14} />
      <span>模板建项</span>
    </button>
  );
}

export function ProjectScaffoldPanel({ctx,embedded=false}:{ctx:Context;embedded?:boolean}) {
  const service=ctx.projectScaffold;
  const open=useSyncExternalStore(cb=>service?.subscribe(cb)??(()=>{}),()=>service?.isOpen()??false,()=>false);
  const pubArchive=getPublicArchive(ctx);
  useSyncExternalStore(cb=>pubArchive?.subscribe(cb)??(()=>{}),()=>pubArchive?.getEntries().map(e=>e.id+e.updatedAt).join(',')??'',()=> '');
  const [mode,setMode]=useState<'batch'|'ordinary'>(()=>pubArchive?.getTemplates().some(isNativeTemplate)?'batch':'ordinary');
  const [visited,setVisited]=useState(()=>new Set([mode]));
  const change=(next:'batch'|'ordinary')=>{setMode(next);setVisited(prev=>new Set([...prev,next]));};
  if(!service||(!embedded&&!open))return null;
  return <StudioPanel embedded={embedded} ctx={ctx} panelId="project-scaffold" mode="modeless" scope="window" collapsible
    ariaLabel="模板建项" header={<div className="fl-sc-header"><FolderPlusIcon size={17}/><strong>模板建项</strong><span>物料工作台</span></div>}
    initialSize={{width:1280,height:760}} minSize={{width:460,height:360}} onClose={()=>service.closePanel()}>
    <div className="sc-studio-body">
      <div className="sc-mode-tabs" role="group" aria-label="物料工作模式">
        <button type="button" aria-pressed={mode==='batch'} onClick={()=>change('batch')}><GridIcon size={16}/>模板批量生产</button>
        <button type="button" aria-pressed={mode==='ordinary'} onClick={()=>change('ordinary')}><FileTextIcon size={16}/>普通画稿</button>
      </div>
      {visited.has('batch')&&<div className="sc-studio-pane" hidden={mode!=='batch'}><BatchWorkbench ctx={ctx} active={mode==='batch'}/></div>}
      {visited.has('ordinary')&&<div className="sc-studio-pane" hidden={mode!=='ordinary'}><OrdinaryScaffold ctx={ctx} embedded={true}/></div>}
    </div>
  </StudioPanel>;
}

function OrdinaryScaffold({ ctx, embedded = false }: { ctx: Context; embedded?: boolean }) {
  const service = ctx.projectScaffold;
  const pubArchive = getPublicArchive(ctx);

  useSyncExternalStore(
    (cb) => service?.subscribe(cb) ?? (() => {}),
    () => service?.isOpen() ?? false,
    () => false,
  );
  useSyncExternalStore(
    (cb) => pubArchive?.subscribe(cb) ?? (() => {}),
    () =>
      pubArchive
        ? pubArchive
            .getEntries()
            .map((e) => `${e.id}:${e.updatedAt}:${e.templateSlots?.length ?? 0}`)
            .join(',')
        : '',
    () => '',
  );

  const templates = pubArchive?.getTemplates() ?? [];
  const inputRoot = useRef<HTMLDivElement>(null);
  const project = useSyncExternalStore(cb => ctx.canvasState.subscribe(cb), () => ctx.canvasState.getState().workspaceName);
  const rootPath = useSyncExternalStore(cb => ctx.canvasState.subscribe(cb), () => ctx.canvasState.getState().rootPath);
  const [targetMode, setTargetMode] = useState<'project'|'standalone'>();
  const standalone = !rootPath || targetMode === 'standalone';
  const [outputDir, setOutputDir] = useState('');
  const nativeTemplates = templates.filter(isNativeTemplate);
  const assets = pubArchive?.getAssets() ?? [];
  const palettes = pubArchive?.getPalettes() ?? [];

  const [selectedDirs, setSelectedDirs] = useState<string[]>([...DEFAULT_SCAFFOLD_DIRS]);
  const [initialRow] = useState(() => createEmptyScaffoldRow(!rootPath && nativeTemplates.length>0 ? {outputFormat:'tracedraw',layout:'archive',groupName:'',fitToA3:false}:{}));
  const [rows, setRows] = useState<ScaffoldRow[]>([initialRow]);
  const [selectedId, select] = useState(initialRow.id);
  const row = rows.find(r => r.id === selectedId) ?? rows[0];
  const [globalValues, setGlobalValues] = useState<Record<string, string | number | boolean>>({});
  const [saveToProject, setSaveToProject] = useState(true);
  const [combine, setCombine] = useState(false);
  const [grid, setGrid] = useState({ columns: 2, gapX: 5, gapY: 5, margin: 10 });
  const enabled = rows.filter(row => row.enabled);
  const canCombine = (standalone || enabled.length>1) && canImpose(rows, standalone);
  const sheetMode = !!canCombine && (standalone || combine);
  const [centerMode,setCenterMode] = useState<'table'|'preview'>('table');
  const [exportPreview, setExportPreview] = useState(false);

  const [running, setRunning] = useState(false);
  const [progressText, setProgressText] = useState('');
  const [summary, setSummary] = useState('');

  const dynamicSlots = useMemo(() => collectDynamicSlots(rows, templates), [rows, templates]);

  if (!service || (!embedded && !service.isOpen())) return null;

  const toggleDir = (dir: string) => {
    setSelectedDirs((prev) =>
      prev.includes(dir) ? prev.filter((d) => d !== dir) : [...prev, dir],
    );
  };

  const updateRow = (id: string, patch: Partial<ScaffoldRow>) => {
    setRows((prev) => prev.map((r) => (r.id === id ? { ...r, ...patch, lastResult: undefined } : r)));
  };

  const updateRowValue = (id: string, key: string, value: string | number | boolean) => {
    setRows((prev) =>
      prev.map((r) => (r.id === id ? { ...r, lastResult: undefined, values: { ...r.values, [key]: value } } : r)),
    );
  };

  const add = (format: 'cdr'|'tracedraw') => {
    const draft = createEmptyScaffoldRow(format === 'tracedraw' ? {outputFormat:format, layout:'poster', widthMm:420, fitToA3:false} : {});
    setRows(prev => format === 'tracedraw' && prev.length === 1 && prev[0] === initialRow ? [draft] : [...prev,draft]); select(draft.id);
  };
  const duplicateRow = (row: ScaffoldRow) => {
    const id = 'row-'+crypto.randomUUID(); select(id);
    setRows((prev) => [
      ...prev,
      { ...row, id, values: { ...row.values }, lastResult: undefined },
    ]);
  };

  const handleImport = (items: ScaffoldRow[]) => {
    if (!row || !items.length) return false;
    const next = rows.flatMap(r => r.id===row.id ? items : [r]);
    const count = next.filter(r=>r.enabled).length;
    const imposed = canImpose(next,standalone);
    if (count>MAX_ROSTER_ROWS && imposed) {ctx.ui.pushToast('单页拼版最多 '+MAX_ROSTER_ROWS+' 件。','warning');return false;}
    setRows(next); select(items[0]!.id);
    setCombine(imposed);
    if (imposed) setGrid(prev=>({...prev, columns:Math.ceil(Math.sqrt(count))}));
    setSummary('已导入 '+items.length+' 件'+(imposed?'，将生成一个单页文件。':'。'));return true;
  };

  const chooseOutput = async () => {
    try {
      const {path}=await ctx.bridge.invoke(IPC_COMMANDS.HOST_PICK_DIRECTORY,{title:'选择批量生成的输出文件夹'});
      if (path) setOutputDir(path);
      return path || undefined;
    } catch (error) { ctx.ui.pushToast('无法选择输出文件夹：'+String(error),'error'); return undefined; }
  };

  const handleApplyGlobals = () => {
    setRows(prev => prev.map(item => {
      const slots = collectDynamicSlots([item],templates);
      const allowed = Object.fromEntries(slots.filter(s => s.key in globalValues).map(s => [s.key,globalValues[s.key]!]));
      return applyGlobalValuesToRows([item],allowed)[0]!;
    }));
  };

  const isTemplate = !!row && usesArchive(row) && !!row.templateId && !!row.groupName;
  const sameTemplate = (item:ScaffoldRow) => isTemplate && usesArchive(item) && item.templateId===row!.templateId && item.groupName===row!.groupName;
  const cohort = rows.filter(sameTemplate);
  const switchTemplate = (templateId:string, groupName:string, entireTable:boolean) => {
    if (!templateId) return;
    if (!row) {const draft=createEmptyScaffoldRow({outputFormat:'tracedraw',layout:'archive',templateId,groupName,fitToA3:false});setRows([draft]);select(draft.id);setCenterMode('table');return;}
    const hidden=new Set<string>();
    const next=rows.map(r=>{
      if (r.id!==row.id && !(entireTable && sameTemplate(r))) return r;
      const changed=switchRowTemplate(r,templateId,groupName,templates);
      changed.hidden.forEach(k=>hidden.add(k)); return changed.row;
    });
    setRows(next);setCenterMode('table');
    const count=next.filter(r=>r.enabled).length;
    if (canImpose(next,standalone)) {setCombine(true);setGrid(g=>({...g,columns:Math.max(1,Math.ceil(Math.sqrt(count)))}));}
    setSummary(hidden.size ? '不兼容字段已保留，切回原模板可恢复：'+[...hidden].join('、') : '已按模板变量更新表格。');
  };
  const newTableRow = () => {
    if (!row) return;
    if (cohort.length>=MAX_ROSTER_ROWS) {ctx.ui.pushToast('单页最多 '+MAX_ROSTER_ROWS+' 件。','warning');return;}
    const item=createEmptyScaffoldRow({...row,id:'row-'+crypto.randomUUID(),outputName:'物料 '+(cohort.length+1),values:{},
      templateValueDrafts:undefined,enabled:true,lastResult:undefined});
    const next=[...rows,item]; setRows(next);select(item.id);
    if (canImpose(next,standalone)) {setCombine(true);setGrid(g=>({...g,columns:Math.ceil(Math.sqrt(next.filter(r=>r.enabled).length))}));}
  };
  const removeRow = (id:string) => {
    const i=rows.findIndex(r=>r.id===id);
    if (id===row?.id) select((rows[i+1]??rows[i-1])?.id??'');
    setRows(prev=>prev.filter(r=>r.id!==id));
  };

  const toWire = (row: ScaffoldRow, index: number, projectName: string) => ({
          id: row.id,
          enabled: row.enabled,
          outputFormat: row.outputFormat,
          saveToProject: standalone || (row.outputFormat === 'tracedraw' && saveToProject),
          layout: row.outputFormat === 'tracedraw' ? row.layout : undefined,
          templatePath: row.outputFormat === 'cdr' || usesArchive(row) ? templates.find(t => t.id === row.templateId)?.sourcePath ?? null : null,
          outputName: row.outputName,
          targetSubdir: standalone ? '' : row.targetSubdir,
          values: row.outputFormat === 'tracedraw' ? {...layoutValues(row, projectName, index),...row.values} : row.values,
          widthMm: row.widthMm,
          heightMm: row.heightMm,
          dpi: row.dpi,
          fitToA3: row.fitToA3,
          groupName: row.groupName,
          paletteColors: row.paletteColors,
          exportPreview: row.outputFormat === 'cdr' && exportPreview,

  });

  const handleGenerate = async () => {
    const state = ctx.canvasState.getState();
    const epoch = ctx.canvasState.getDocumentEpoch();
    if (running) return;
    if (standalone && !sheetMode) {
      ctx.ui.pushToast('独立输出使用资产库的 TraceDraw 母版。请选择同一母版和样式组；CDR、PSD 等仍在当前项目中生成。','warning'); return;
    }
    if (standalone && sheetMode && enabled.length>MAX_ROSTER_ROWS) {ctx.ui.pushToast('单页拼版最多 '+MAX_ROSTER_ROWS+' 件。','warning');return;}
    setRunning(true);
    setSummary('');
    setProgressText('正在准备批量生成…');
    const taskId = ctx.tasks.startTask({ category: 'other', title: '模板批量建项', total: 1 });
    const dispose = ctx.on(IPC_EVENTS.TRACEDRAW_PROGRESS, (payload) => {
      if (payload?.message) {
        setProgressText(payload.message);
        ctx.tasks.updateTask(taskId, { detail: payload.message });
      }
    });

    try {
      const folder = standalone ? outputDir || await chooseOutput() : undefined;
      if (standalone && !folder) {ctx.tasks.completeTask(taskId);return;}
      for (const row of rows.filter(r => r.enabled && usesArchive(r))) {
        if (!nativeTemplates.some(t => t.id === row.templateId)) throw new Error('请选择资产库中的 TraceDraw 母版');
      }
      const response = await ctx.bridge.invoke(IPC_COMMANDS.TRACEDRAW_BATCH_GENERATE, {
        projectRoot: standalone ? '' : state.rootPath!,
        ...(standalone ? {standaloneOutputDir:folder} : {}),
        grid: sheetMode ? grid : undefined,
        createDirs: standalone ? [] : selectedDirs,
        rows: rows.map((item,index) => toWire(item,index,standalone ? '' : state.workspaceName)),
      });

      const byRowId = new Map(response.results.map((r) => [r.rowId, r]));
      setRows((prev) => prev.map((r) => rows.includes(r) ? { ...r, lastResult: byRowId.get(r.id) } : r));

      const current = ctx.canvasState.getState();
      const successful = rows.filter((row) => row.enabled && byRowId.get(row.id)?.ok);
      if (!standalone && current.rootPath === state.rootPath && epoch === ctx.canvasState.getDocumentEpoch() && successful.length) {
        const config = current.intelligence ?? createEmptyIntelligenceConfig();
        ctx.canvasState.setIntelligenceConfig({
          ...config,
          plannedMaterials: buildPlannedMaterialNames(successful, config.plannedMaterials),
        });
      }

      const firstError = response.results.find(result => !result.ok)?.error;
      const saved = response.results.find(r=>r.ok && r.outputPath)?.outputPath;
      const msg = (sheetMode && saved && !response.failed
        ? '生成完成：'+response.succeeded+' 件已排入同一页，文件：'+saved
        : `生成完成：成功 ${response.succeeded} 项，失败 ${response.failed} 项，创建目录 ${response.createdDirs.length} 个`)
        + (firstError ? `。原因：${firstError}` : '');
      setSummary(msg);
      ctx.ui.pushToast(msg, response.failed > 0 ? 'warning' : 'success');
      ctx.tasks.completeTask(taskId);
    } catch (err) {
      const msg = `批量生成失败：${String(err)}`;
      setSummary(msg);
      ctx.ui.pushToast(msg, 'error');
      ctx.tasks.failTask(taskId, msg);
    } finally {
      dispose();
      setRunning(false);
      setProgressText('');
    }
  };

  const previewGrid = sheetMode ? grid : undefined;
  const proofRows = previewGrid ? enabled : row ? [row] : [];
  const proofRequest = { rows: proofRows.map(item => ({...toWire(item,rows.indexOf(item),standalone?'':project),enabled:true})), grid:previewGrid };
  const pickField = (key: string) => {
    const field = Array.from(inputRoot.current?.querySelectorAll<HTMLElement>('[data-sc-slot]') ?? []).find(el => el.dataset.scSlot === key);
    field?.querySelector<HTMLElement>('input, select, textarea')?.focus();
  };
  return <div className="fl-sc-root">
      <div className="sc-workbench">
        <section className="sc-rail" aria-label="物料列表">
          <header className="sc-section-head"><h3><LayersIcon size={15}/>物料</h3><span className="sc-count">{rows.length}</span></header>
          <div className="sc-rail-body">
            <label className="sc-field sc-template-picker"><span><LayersIcon size={14}/> 选择自定义模板</span>
              <select aria-label="选择自定义模板" value={isTemplate ? JSON.stringify([row!.templateId,row!.groupName]) : ''}
                title="切换当前表格的母版，同名同类型字段会保留" onChange={e=>{if(e.target.value){const [id,group]=JSON.parse(e.target.value);switchTemplate(id,group,true);}}}>
                <option value="">选择档案母版与组…</option>
                {nativeTemplates.flatMap(t=>Array.from(new Set((t.templateSlots??[]).filter(s=>s.kind==='frame').map(s=>s.key))).map(group=>
                  <option key={JSON.stringify([t.id,group])} value={JSON.stringify([t.id,group])}>{t.title} / {group}</option>))}
              </select></label>
            <ol className="sc-items">{rows.map((item,i) => <li key={item.id} className={row?.id === item.id ? 'is-selected' : ''}>
              <button type="button" aria-pressed={row?.id === item.id} onClick={() => select(item.id)} title={item.outputName}
                aria-label={'选择物料 '+(i+1)+'：'+(item.outputName || '未命名')}>
                <span className={'sc-doc-icon type-'+item.outputFormat} aria-hidden="true">{item.outputFormat === 'tracedraw' && typeof item.values['主图'] === 'string' && item.values['主图']
                  ? <img src={ctx.bridge.toAssetUrl(item.values['主图'])} alt="" loading="lazy"/>
                  : item.outputFormat === 'tracedraw' && item.layout && item.layout !== 'archive' ?
                    <span className={'sc-mini mini-'+item.layout}><i/><i/><i/></span> : <FileTextIcon size={18}/>}</span>
                <span className="sc-item-name"><strong>{item.outputName || '未命名物料'}</strong><small>
                  {item.outputFormat === 'tracedraw' ? 'TraceDraw' : item.outputFormat.toUpperCase()} · {item.lastResult ?
                    item.lastResult.ok ? item.outputFormat === 'tracedraw' && !item.lastResult.outputPath ? '已新建草稿' : '已生成' : '失败' :
                    item.enabled ? '待生成' : '已停用'}
                </small></span>
              </button>
              <input type="checkbox" aria-label={'启用 '+item.outputName} checked={item.enabled}
                onChange={e => updateRow(item.id,{enabled:e.target.checked})}/>
            </li>)}</ol>
            <button className="sc-add" onClick={() => add('tracedraw')}><PlusIcon size={15}/>新增 TraceDraw 草稿</button>
            <button className="sc-add sc-secondary" onClick={() => add('cdr')}><FileTextIcon size={14}/>新增 CDR / PSD</button>
            {row && <TemplateListImport source={row} slots={collectDynamicSlots([row],templates)} onImport={handleImport}/>}
            {!standalone && <details className="sc-details"><summary><FolderPlusIcon size={14}/>建项目录</summary>
              {DEFAULT_SCAFFOLD_DIRS.map(dir => <label key={dir} className="sc-check"><input type="checkbox" checked={selectedDirs.includes(dir)}
                onChange={() => toggleDir(dir)}/>{dir}</label>)}</details>}
            {rows.length > 1 && dynamicSlots.length > 0 && <details className="sc-details"><summary><CopyIcon size={14}/>批量填充</summary>
              {dynamicSlots.map(slot => <div className="sc-field" key={slot.kind+':'+slot.key}><span>{slot.label}</span>
                <SlotCellInput slot={slot} value={globalValues[slot.key]} assets={assets} palettes={palettes}
                  onChange={next => setGlobalValues(prev => ({...prev,[slot.key]:next}))}/></div>)}
              <button type="button" onClick={handleApplyGlobals}><CopyIcon size={14}/>填充到全部物料</button></details>}
            {pubArchive && <button className="sc-library" onClick={() => pubArchive.openPanel('template')}><LayersIcon size={14}/>资产库模板</button>}
          </div>
        </section>
        <section className="sc-center" aria-label="版式预览">
          <header className="sc-section-head"><h3>{isTemplate && centerMode==='table' ? <><GridIcon size={15}/>模板数据</> : <><EyeIcon size={15}/>版式预览</>}</h3><span className="sc-current-name" title={row?.outputName}>{row?.outputName}</span></header>
          {isTemplate && <div className="sc-center-tabs" role="group" aria-label="模板工作区">
            <button type="button" aria-pressed={centerMode==='table'} onClick={()=>setCenterMode('table')}><GridIcon size={14}/>变量表</button>
            <button type="button" aria-pressed={centerMode==='preview'} onClick={()=>setCenterMode('preview')}><EyeIcon size={14}/>版式预览</button></div>}
          {isTemplate && centerMode==='table' ? <TemplateVariableGrid rows={cohort} selectedId={row!.id} slots={collectDynamicSlots([row!],templates)}
            assets={assets} palettes={palettes} select={select} update={updateRow} setValue={updateRowValue} add={newTableRow} remove={removeRow}/> :
            row ? <LayoutPreview ctx={ctx} row={row} rows={rows} project={standalone?'':project} request={proofRequest} edit={pickField} selectProofRow={id=>{select(id);setCenterMode('table');}}
            changeLayout={layout => {if (row.layout !== layout) updateRow(row.id,{layout,templateId:'',groupName:''});}}/> :
            <div className="sc-no-selection"><LayersIcon size={32}/><strong>尚无物料</strong><span>在左侧新增一件物料开始排版。</span></div>}
          {canCombine && <div className="sc-imposition"><label className="sc-check"><input type="checkbox" checked={sheetMode} disabled={standalone}
            onChange={e => setCombine(e.target.checked)}/><GridIcon size={14}/>合并为单页拼版</label>
            {sheetMode && <div className="sc-grid-fields">{([['columns','列数'],['gapX','横向间距'],['gapY','纵向间距'],['margin','页边距']] as const).map(([key,label]) =>
              <label key={key}>{label}<input type="number" step={key === 'columns' ? 1 : .5} min={key === 'columns'?1:0} value={grid[key]}
                onChange={e => {const n=Number(e.target.value);setGrid(prev => ({...prev,[key]:key==='columns'?Math.max(1,Math.floor(n)):Math.max(0,n)}));}}/></label>)}<small>间距 / 边距：mm</small></div>}</div>}
        </section>
        <section className="sc-inspector" aria-label="当前物料设置">
          <header className="sc-section-head"><h3><SettingsIcon size={15}/>当前物料</h3><div className="sc-inline">
            {row && <><button aria-label={'复制物料 '+row.outputName} title="复制当前物料" onClick={() => duplicateRow(row)}><CopyIcon size={14}/></button>
              <button aria-label={'删除物料 '+row.outputName} title="删除当前物料" onClick={() => {const i=rows.indexOf(row);
                select((rows[i+1] ?? rows[i-1])?.id ?? '');setRows(prev => prev.filter(r=>r.id!==row.id));}}><TrashIcon size={14}/></button></>}
          </div></header>
          {row && <MaterialInspector key={row.id} row={row} templates={templates} assets={assets} palettes={palettes}
            standalone={standalone} saveToProject={saveToProject} setSaveToProject={setSaveToProject} exportPreview={exportPreview} setExportPreview={setExportPreview}
            inputRoot={inputRoot} update={p=>p.templateId && p.groupName && usesArchive(row) ? switchTemplate(p.templateId,p.groupName,false) : updateRow(row.id,p)} setValue={(k,v)=>updateRowValue(row.id,k,v)}
            openTemplates={pubArchive ? () => pubArchive.openPanel('template') : undefined}/>}
        </section>
      </div>
      <footer className="fl-sc-footer">
        <div className="sc-destination" role="group" aria-label="输出位置">
          <label title={rootPath || '尚未打开项目'}><input type="radio" name="sc-target" aria-label="当前项目"
            disabled={running || !rootPath} checked={!standalone} onChange={()=>setTargetMode('project')}/>当前项目</label>
          <label><input type="radio" name="sc-target" aria-label="独立输出文件夹" checked={standalone} disabled={running}
            onChange={()=>setTargetMode('standalone')}/>独立输出文件夹</label>
          {standalone && <button type="button" disabled={running} onClick={()=>void chooseOutput()} aria-label="选择输出文件夹"
            title={outputDir || '直接将单页拼版保存到所选文件夹'}><FolderInputIcon size={14}/>{outputDir || '选择输出文件夹'}</button>}
        </div>
        <span className="sc-summary" role="status">
          {progressText ||
            summary ||
            (enabled.some((item) => usesArchive(item) && !item.templateId)
              ? `已启用 ${enabled.length} / ${rows.length} 件物料 · 请先选择 .tdraw 母版`
              : `已启用 ${enabled.length} / ${rows.length} 件物料`)}
        </span>
        <button
          className="primary"
          disabled={running || !enabled.length || enabled.some((item) => usesArchive(item) && !item.templateId)}
          onClick={() => void handleGenerate()}
        >
          <PlayIcon size={15}/>
          {running ? '生成中…' : '一键批量生成'}
        </button>
      </footer>
    </div>;
}
