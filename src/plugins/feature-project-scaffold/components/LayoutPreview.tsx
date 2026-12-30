import { useState, type CSSProperties } from 'react';
import type { Context } from 'cordis';
import { EyeIcon, GridIcon, LayoutGridIcon, ImageIcon, MinusIcon, PlusIcon, LayersIcon } from '@shared/icons';
import { IPC_COMMANDS, type TraceDrawBatchGenerateRequest } from '@shared/protocol';
import { MAX_ROSTER_ROWS } from '../logic/rosterImport';
import { layoutValues, usesArchive } from '../logic/tableModel';
import type { ScaffoldRow } from '../types';

export const layouts = [
  ['poster', '图文海报'], ['material', '物料信息栏'], ['text', '快速文字'],
  ['blank', '空白画稿'], ['archive', '档案母版'],
] as const;

type Proof = Pick<TraceDrawBatchGenerateRequest, 'rows' | 'grid'>;

function Paper({ row, index, project, ctx, edit }: {
  row: ScaffoldRow; index: number; project: string; ctx: Context; edit?: (key: string) => void;
}) {
  const values: ScaffoldRow['values'] = layoutValues(row, project, index);
  const native = usesArchive(row);
  const layout = native && row.groupName.startsWith('TPL_POSTER_') ? 'poster'
    : native && row.groupName.startsWith('TPL_MATERIAL_') ? 'material'
    : native && row.groupName.startsWith('TPL_TEXT_') ? 'text' : row.layout;
  const img = String(values['主图'] ?? '');
  const motif = !native && !img && values['几何配图'] === true;
  const title = String(values['主标题']);
  const style = { '--tone': String(values['主题色'] || '#1d4ed8') } as CSSProperties;
  if (row.outputFormat !== 'tracedraw' || !layout || layout === 'blank' || layout === 'archive') {
    return <div className="sc-paper sc-plain"><LayersIcon size={28} />
      <strong>{row.outputName}</strong>{native ? row.templateId ? '实际预览可查看母版原稿' : '请在右侧选择母版' :
        row.outputFormat === 'cdr' ? 'CDR · 尺寸示意' : row.outputFormat === 'psd' ? 'PSD · 空白画稿' : '空白画稿'}</div>;
  }
  // Same millimetre coordinate system as layout.js; typography alone is approximate in HTML.
  const w=Math.max(.01,row.widthMm), h=Math.max(.01,row.heightMm), u=Math.min(w,h)/100;
  const area = (x:number,y:number,b:number,d:number):CSSProperties => ({
    position:'absolute',left:x/w*100+'%',top:y/h*100+'%',width:b/w*100+'%',height:d/h*100+'%',right:'auto',bottom:'auto',
  });
  const textBox=(key:string,value:unknown,x:number,y:number,b:number,d:number,textSize:number,cls:string) => {
    if (!value) return null;
    const size = Math.min(textSize*u, b/Math.max(1,Array.from(String(value)).length));
    const props={...area(x,y,b,d),fontSize:size/w*100+'cqw'};
    return key === '主标题' ? <button type="button" className="sc-title" style={props} aria-label="编辑主标题"
      disabled={!edit} onClick={()=>edit?.(key)}>{String(value)}</button> :
      <span className={'sc-print-text '+cls} style={props}>{String(value)}</span>;
  };
  const picture=(x:number,y:number,b:number,d:number) => <button className={'sc-image'+(img||motif?'':' is-placeholder')}
    type="button" style={area(x,y,b,d)} disabled={!edit} aria-label="编辑主图" onClick={()=>edit?.('主图')}>
    {img ? <img alt="主图" src={ctx.bridge.toAssetUrl(img)}/> : motif ? <div className="sc-art" aria-label="几何配图"><i/><i/><i/><i/></div> :
      <span className="sc-empty-image"><ImageIcon size={16}/><span>选择主图</span></span>}
  </button>;
  const split=w>=h && (!!img||motif), b=split?w*.43:w-12*u, top=!split&&(img||motif)?h*.56:h*.26;
  return <div style={style} className={'sc-paper sc-'+layout}>
    {layout === 'poster' && <>
      <i className="sc-page-accent" style={area(0,0,w,2*u)}/>
      {img||motif ? split ? picture(w*.52,6*u,w*.43,h-12*u) : picture(6*u,6*u,b,h*.45) :
        picture(w*.61,5*u,w*.34,h*.16)}
      {textBox('项目名称',values['项目名称'],6*u,top,b,5*u,5,'tone')}
      {textBox('主标题',title,6*u,top+7*u,b,15*u,19,'')}
      {textBox('副标题',values['副标题'],6*u,top+24*u,b,8*u,7,'')}
      {textBox('备注',values['备注'],6*u,h-10*u,b,5*u,4,'tone')}
    </>}
    {layout === 'material' && <>
      <i className="sc-mat-band" style={area(0,0,w,10*u)}/><i className="sc-page-accent" style={area(0,0,u,10*u)}/>
      {textBox('序号',values['序号'],2*u,0,6*u,10*u,5,'tone')}
      {textBox('主标题',title,10*u,u,w*.32,5*u,5.6,'')}
      {textBox('项目名称',values['项目名称'],10*u,6*u,w*.32,3*u,3.2,'tone')}
      {textBox('规格',values['规格'],w*.46,0,w*.52,10*u,4.1,'')}
      {picture(3*u,13*u,w-6*u,h-16*u)}
    </>}
    {layout === 'text' && <>
      {textBox('主标题',title,5*u,h*.32,w-10*u,h*.25,28,'tone')}
      {textBox('副标题',values['副标题'],5*u,h*.60,w-10*u,h*.12,10,'')}
    </>}
  </div>;
}

export function LayoutPreview({ ctx, row, rows, project, request, changeLayout, edit, selectProofRow }: {
  ctx: Context; row: ScaffoldRow; rows: ScaffoldRow[]; project: string; request: Proof;
  selectProofRow?:(id:string)=>void;
  changeLayout: (layout: ScaffoldRow['layout']) => void; edit: (key: string) => void;
}) {
  const [zoom, setZoom] = useState(100);
  const [proof, setProof] = useState<{key: string; url?: string; error?: string}>();
  const [imageMetrics, setImageMetrics] = useState<{url:string;ratio:number}>();
  const key = JSON.stringify(request);
  const current = proof?.key === key ? proof : undefined;
  const pending = current && !current.url && !current.error;
  const proofRatio = imageMetrics && current?.url === imageMetrics.url ? imageMetrics.ratio : undefined;
  const render = async () => {
    setProof({ key });
    try {
      const url = await ctx.bridge.invoke(IPC_COMMANDS.TRACEDRAW_PREVIEW_LAYOUT, request);
      if (!url?.startsWith('data:image/png')) throw new Error('实际预览需要桌面端 TraceDraw');
      setProof(old => old?.key === key ? { key, url } : old);
    } catch (err) {
      setProof(old => old?.key === key ? { key, error: String(err) } : old);
    }
  };
  const grid = request.grid;
  const sheets = grid ? rows.filter(r => r.enabled) : [row];
  const columns = grid ? Math.max(1, Math.min(sheets.length, grid.columns)) : 1;
  const lines = Math.ceil(sheets.length / columns);
  const width = Math.max(1,row.widthMm), height = Math.max(1,row.heightMm);
  const margin = grid?.margin ?? 0;
  const totalW = width * columns + (columns - 1) * (grid?.gapX ?? 0) + 2 * margin;
  const totalH = height * lines + (lines - 1) * (grid?.gapY ?? 0) + 2 * margin;
  const ratio = Math.max(.05, Math.min(20, totalW / totalH));
  const canRender = (grid || row.outputFormat === 'tracedraw') && (!usesArchive(row) || !!row.templateId);
  return <div className="sc-stage">
    <div className="sc-tools">
      <div className="sc-segment">
        <button type="button" aria-pressed={!current?.url} onClick={() => setProof(undefined)}><LayoutGridIcon size={14}/>{grid ? '拼版示意' : '布局示意'}</button>
        {canRender && <button disabled={!!pending || sheets.length > MAX_ROSTER_ROWS} title={sheets.length > MAX_ROSTER_ROWS ? '一次最多预览 '+MAX_ROSTER_ROWS+' 件物料' : '后台渲染，不生成项目文件'} aria-pressed={!!current?.url} onClick={() => void render()}>
          <EyeIcon size={14} />{pending ? '渲染中…' : '实际预览'}</button>}
      </div>
      <div className="sc-zoom">
        <button aria-label="缩小预览" disabled={zoom <= 50} onClick={() => setZoom(zoom-25)}><MinusIcon size={14}/></button>
        <button aria-label="适应画布" title="适应画布" onClick={() => setZoom(100)}><GridIcon size={12}/>{zoom}%</button>
        <button aria-label="放大预览" disabled={zoom >= 250} onClick={() => setZoom(zoom+25)}><PlusIcon size={14}/></button>
      </div>
    </div>
    <div className="sc-viewport">
      {current?.url ? <img className="sc-proof" alt="TraceDraw 实际预览" src={current.url}
        key={current.url} onLoad={e => {
          const { naturalWidth, naturalHeight }=e.currentTarget;
          if (naturalWidth > 0 && naturalHeight > 0) setImageMetrics({url:current.url!,ratio:naturalWidth/naturalHeight});
        }}
        style={proofRatio ? {width:`min(${zoom*.88}cqw, ${zoom*.82*proofRatio}cqh)`,height:'auto'}
          : {maxWidth:`${zoom*.88}cqw`,maxHeight:`${zoom*.82}cqh`}} /> :
        <div className="sc-sheet" style={{
          width: `min(${zoom*.88}cqw, ${zoom*.82*ratio}cqh)`, aspectRatio: ratio,
          gridTemplateColumns: `repeat(${columns}, 1fr)`, gridTemplateRows: `repeat(${lines}, 1fr)`,
          borderInline: `calc(min(${zoom*.88}cqw, ${zoom*.82*ratio}cqh) * ${margin/totalW}) solid white`,
          borderBlock: `calc(min(${zoom*.88}cqw, ${zoom*.82*ratio}cqh) * ${margin/totalW}) solid white`,
          columnGap: `${(grid?.gapX ?? 0)/totalW*100}%`, rowGap: `${(grid?.gapY ?? 0)/totalH*100}%`,
        }}>
          {sheets.slice(0,64).map(sheet => <div className="sc-page-box" key={sheet.id}><Paper ctx={ctx} project={project}
            row={sheet} index={rows.indexOf(sheet)} edit={grid || usesArchive(sheet) ? undefined : edit}/>
            {grid && selectProofRow && <button className="sc-proof-select" type="button" aria-label={'定位到变量表：'+sheet.outputName}
              title={'点击编辑 '+sheet.outputName} onClick={()=>selectProofRow(sheet.id)}/>}</div>)}
        </div>}
    </div>
    <div className="sc-caption" aria-live="polite">{current?.error ? <span role="alert">{current.error}</span> :
      grid ? `${sheets.length} 件 · ${columns} 列 × ${lines} 行${sheets.length > 64 && !current?.url ? ' · 示意前 64 件，实际预览含全部' : ''}` :
      usesArchive(row) ? '沿用母版页面尺寸' : `${row.widthMm} × ${row.heightMm} mm`}
    </div>
    {row.outputFormat === 'tracedraw' && !(usesArchive(row) && row.templateId) && <div className="sc-layouts" role="group" aria-label="TraceDraw 版式">
      {layouts.map(([id, name]) => <button key={id} type="button" aria-pressed={row.layout === id}
        onClick={() => changeLayout(id)}>
        <span className={'sc-mini mini-'+id}>{id === 'archive' ? <LayersIcon size={20}/> : <><i/><i/><i/></>}</span>{name}
      </button>)}
    </div>}
  </div>;
}
