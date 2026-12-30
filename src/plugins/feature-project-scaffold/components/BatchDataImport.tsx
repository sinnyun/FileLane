import { useEffect,useMemo,useRef,useState } from 'react';
import type { TemplateSlotDescriptor } from '@shared/domain';
import { ClipboardIcon,FileTextIcon,FolderInputIcon,XIcon } from '@shared/icons';
import type { ScaffoldRow } from '../types';
import { mappingOptions,materializeRoster,previewRoster } from '../logic/rosterImport';
import {readWorkbook} from '../logic/readWorkbook';

export function BatchDataImport({source,slots,onImport,disabled}:{
  source:ScaffoldRow; slots:TemplateSlotDescriptor[]; onImport:(rows:ScaffoldRow[])=>void; disabled?:boolean;
}){
  const [open,setOpen]=useState(false),[raw,setRaw]=useState(''),[header,setHeader]=useState(false);
  const [mapping,setMapping]=useState<Record<number,string>>({});
  const [error,setError]=useState(''),[reading,setReading]=useState(false),[fileName,setFileName]=useState('');
  const file=useRef<HTMLInputElement>(null),modal=useRef<HTMLDialogElement>(null);
  const alive=useRef(true);
  useEffect(()=>{alive.current=true;return ()=>{alive.current=false;};},[]);
  const proof=useMemo(()=>previewRoster(raw,slots,true,{header,columns:mapping}),[raw,slots,header,mapping]);
  useEffect(()=>{
    if(open && modal.current && !modal.current.open){if(typeof modal.current.showModal==='function')modal.current.showModal();else modal.current.setAttribute('open','');}
    if(!open && modal.current?.open){if(typeof modal.current.close==='function')modal.current.close();else modal.current.removeAttribute('open');}
  },[open]);
  const reset=()=>{setOpen(false);setRaw('');setHeader(false);setMapping({});setFileName('');setError('');};
  const importRows=(input=proof)=>{
    if(input.issues.length||!input.items.length)return;
    onImport(materializeRoster(input,source));reset();
  };
  const importFile=async (f:File)=>{
    setReading(true);setError('');setFileName(f.name);
    try{
      const content=await readWorkbook(f);
      if(!alive.current)return;
      const result=previewRoster(content,slots,true);
      if(result.items.length&&!result.issues.length){importRows(result);return;}
      setRaw(content);setMapping({});setHeader(!result.headers.length);setOpen(true);
    }catch(cause){if(alive.current){setError(String(cause));setOpen(true);}}finally{if(alive.current)setReading(false);}
  };
  return <>
    <button type="button" disabled={reading||disabled} title="导入文件将用名单替换当前模板的数据" onClick={()=>file.current?.click()}><FileTextIcon size={15}/>{reading?'读取中…':'导入 Excel / CSV'}</button>
    <input hidden ref={file} aria-label="导入表格文件" type="file" accept=".xlsx,.csv,.tsv,.txt"
      onChange={evt=>{const f=evt.target.files?.[0];evt.target.value='';if(f)void importFile(f);}}/>
    <button type="button" disabled={disabled||reading} onClick={()=>setOpen(true)}><ClipboardIcon size={15}/>粘贴表格</button>
    <dialog ref={modal} className="sc-batch-import-modal" aria-label="粘贴或导入数据"
      onCancel={e=>{e.preventDefault();setOpen(false);}}>
      <div className="sc-batch-modal-head"><strong>{fileName?'导入 '+fileName:'粘贴 Excel / CSV'}</strong>
        <button type="button" aria-label="关闭导入" onClick={()=>setOpen(false)}><XIcon size={16}/></button></div>
      <p>拖入前先核对列名。未提供的字段沿用共用值或母版。导入会用整份有效数据替换当前名单。</p>
      {error && <p role="alert">{error}</p>}
      <textarea aria-label="粘贴物料清单" rows={6} value={raw} placeholder={slots.map(s=>s.key).join('\t')}
        autoFocus onChange={e=>{if(raw.split(/\r?\n/,1)[0]!==e.target.value.split(/\r?\n/,1)[0])setMapping({});setRaw(e.target.value);setError('');}}/>
      <label className="sc-check"><input type="checkbox" checked={header} onChange={e=>setHeader(e.target.checked)}/>指定首行为表头</label>
      {proof.headers.length>0 && proof.issues.length>0 && <div className="sc-batch-map">
        <strong>请将无法匹配的列对应到变量</strong>
        {proof.headers.map((h,i)=><label className="sc-field" key={i}>{h||'无标题'}
          <select aria-label={'映射第 '+(i+1)+' 列：'+h} value={proof.destinations[i]??''}
            onChange={e=>setMapping(prev=>({...prev,[i]:e.target.value}))}>
            <option value="">自动匹配</option>{mappingOptions(slots).map(f=><option key={f.key} value={f.key}>{f.label}</option>)}
          </select></label>)}</div>}
      {!!proof.items.length && <div role="status">识别到 {proof.items.length} 行{proof.mapping.length?' · '+proof.mapping.join('；'):''}</div>}
      {!!proof.issues.length && <div role="alert">{proof.issues.slice(0,5).map((i,n)=><div key={n}>第 {i.line} 行：{i.message}</div>)}
        {proof.issues.length>5&&'…另有 '+(proof.issues.length-5)+' 项；请整份修正。'}</div>}
      <div className="sc-batch-modal-footer"><button type="button" onClick={()=>setOpen(false)}><XIcon size={14}/>取消</button>
        <button type="button" className="primary" disabled={!!proof.issues.length||!proof.items.length} onClick={()=>importRows()}><FolderInputIcon size={15}/>导入清单</button></div>
    </dialog>
  </>;
}
