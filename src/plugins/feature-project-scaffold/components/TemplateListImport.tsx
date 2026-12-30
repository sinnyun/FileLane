import { useMemo, useState } from 'react';
import type { TemplateSlotDescriptor } from '@shared/domain';
import { ClipboardIcon, FolderInputIcon } from '@shared/icons';
import type { ScaffoldRow } from '../types';
import { previewRoster, materializeRoster, mappingOptions } from '../logic/rosterImport';
import { usesArchive } from '../logic/tableModel';

export function TemplateListImport({ source, slots, onImport }: {
  source: ScaffoldRow; slots: readonly TemplateSlotDescriptor[]; onImport: (items: ScaffoldRow[])=>boolean;
}) {
  const [text,setText]=useState('');
  const native=usesArchive(source);
  const [header,setHeader]=useState(false);
  const [columns,setColumns]=useState<Record<number,string>>({});
  const proof=useMemo(()=>previewRoster(text,slots,native,{header,columns}),[text,slots,native,header,columns]);
  const example=slots.filter(s=>s.kind==='text').map(s=>s.key).slice(0,5).join('\t');
  return <details className="sc-details sc-list-import"><summary><ClipboardIcon size={14}/>粘贴清单导入</summary>
    <label className="sc-field"><small>{native ?
      '先填好共用变量，再粘贴 Excel 表格（包括表头）。未列出的变量沿用当前物料。' :
      '从 Excel 复制带表头的清单，或按「名称、尺寸、主标题」粘贴。支持制表符、CSV。'}</small>
      <textarea rows={4} aria-label="粘贴物料清单" placeholder={native ? example || '姓名\t公司' : '签到墙,4000×2400,欢迎莅临'}
        value={text} onChange={e=>{if(text.split(/\r?\n/,1)[0]!==e.target.value.split(/\r?\n/,1)[0]) setColumns({}); setText(e.target.value);}}/></label>
    {text.trim() && <div aria-label="导入预览" className="sc-import-preview" aria-live="polite">
      <label className="sc-check"><input type="checkbox" checked={header} onChange={e=>setHeader(e.target.checked)}/>指定首行为表头</label>
      {proof.headers.length>0 && <details className="sc-mapping" open={proof.destinations.some(f=>!f) || undefined}>
        <summary>调整列对应的模板变量</summary>{proof.headers.map((h,i)=><label key={i} className="sc-field"><span>{h || '无标题'}</span>
          <select aria-label={'映射第 '+(i+1)+' 列：'+h} value={proof.destinations[i]??''}
            onChange={e=>setColumns(v=>({...v,[i]:e.target.value}))}><option value="">自动匹配</option>
            {mappingOptions(slots).map(f=><option key={f.key} value={f.key}>{f.label}</option>)}</select></label>)}</details>}
      {proof.mapping.length>0 && <small>{proof.mapping.join('；')}</small>}
      {proof.items.length>0 && <><strong>识别到 {proof.items.length} 行</strong>
        <ol>{proof.items.slice(0,3).map((r,i)=><li key={i}>{[r.name,...Object.values(r.values).filter(v=>v!==r.name)].join(' · ')}</li>)}</ol>
        {proof.items.length>3 && <small>仅预览前 3 行，导入全部 {proof.items.length} 行。</small>}</>}
      {proof.issues.length>0 && <div role="alert">{proof.issues.slice(0,4).map((issue,i)=><div key={i}>第 {issue.line} 行：{issue.message}</div>)}
        {proof.issues.length>4 && <small>另有 {proof.issues.length-4} 处问题。</small>}
        <strong>请修正后整体导入，不会跳过名单。</strong></div>}
      {proof.items.length>0 && !proof.issues.length && <small>用清单替换当前一行，其他物料不变。</small>}
    </div>}
    <button type="button" disabled={!proof.items.length || !!proof.issues.length || (native && !source.templateId)}
      onClick={()=>{if (!onImport(materializeRoster(proof,source))) return;setText('');setColumns({});setHeader(false);}}><FolderInputIcon size={14}/>导入清单</button>
  </details>;
}
