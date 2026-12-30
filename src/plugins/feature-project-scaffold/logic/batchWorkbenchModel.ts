import type { PublicArchiveEntry,TemplateSlotDescriptor } from '@shared/domain';
import type { ScaffoldRow } from '../types';
import {createEmptyScaffoldRow,collectDynamicSlots} from './tableModel';
import { switchRowTemplate } from './templateSwitch';
type Values=ScaffoldRow['values'];
export type BatchDraft={rows:ScaffoldRow[]; commonKeys:string[]; commonValues:Values; selectedId:string; fileName:string};
export type ChosenTemplate={id:string;group:string};

const present=(value:unknown)=>value!==undefined && value!==null && (typeof value!=='string' || !!value.trim());
const commonDefault=(s:TemplateSlotDescriptor)=>s.kind==='image' || s.kind==='color'||s.kind==='stroke' ||
  (s.kind==='text' && /^(会议|活动|项目|赛事|典礼|培训|展览|品牌|组织|主办|承办|颁奖单位|event|conference|project|brand)(名称|主题|标题|标志|单位|logo|name|title)?$/i.test(s.key));

export function sourceRow(chosen:ChosenTemplate, values:Values={}){
  return createEmptyScaffoldRow({outputFormat:'tracedraw',layout:'archive',templateId:chosen.id,groupName:chosen.group,targetSubdir:'02_平面设计文件',
    outputName:'物料 1',fitToA3:false,values});
}
export function masterSlots(chosen:ChosenTemplate,templates:readonly PublicArchiveEntry[]){
  const keys=new Set<string>();
  return collectDynamicSlots([sourceRow(chosen)],templates).filter(s=>{if(keys.has(s.key))return false;keys.add(s.key);return true;});
}
export function createBatchDraft(chosen:ChosenTemplate,templates:readonly PublicArchiveEntry[],before?:BatchDraft):BatchDraft{
  const template=templates.find(t=>t.id===chosen.id);
  const slots=masterSlots(chosen,templates), commonKeys=slots.filter(commonDefault).map(s=>s.key);
  const baseline=sourceRow(chosen);
  const migrated=before?.rows.map(row=>switchRowTemplate({...row,values:{...row.values,...before.commonValues}},chosen.id,chosen.group,templates).row);
  const rows=migrated?.length?migrated:[baseline];
  const commonValues:Values={};
  const common = commonKeys.filter(key=>{
    const distinct = new Set(rows.map(r=>r.values[key]));
    if (distinct.size>1) return false;
    if (present(rows[0]?.values[key]))commonValues[key]=rows[0]!.values[key]!;
    return true;
  });
  return {rows,commonKeys:common,commonValues,selectedId:rows[0]!.id,fileName:(template?.title || chosen.group).replace(/[<>:"/\\|?*\x00-\x1f]/g,'_')+'_拼版'};
}
export function effectiveValues(draft:BatchDraft,row:ScaffoldRow):Values{
  const vals={...row.values};
  for(const key of draft.commonKeys){
    if(present(draft.commonValues[key]))vals[key]=draft.commonValues[key]!;
    else delete vals[key];
  }
  return vals;
}
export function changeCommon(draft:BatchDraft,key:string,toCommon:boolean):BatchDraft{
  if(toCommon){
    const row=draft.rows.find(r=>r.id===draft.selectedId)??draft.rows[0];
    const next={...draft.commonValues};if(row && present(row.values[key]))next[key]=row.values[key]!;
    return {...draft,commonKeys:[...draft.commonKeys,key],commonValues:next};
  }
  const next={...draft.commonValues};delete next[key];
  return {...draft,commonKeys:draft.commonKeys.filter(k=>k!==key),commonValues:next,
    rows:draft.rows.map(row=>({...row,values:{...row.values,...(present(draft.commonValues[key])?{[key]:draft.commonValues[key]}:{})}}))};
}
export function importIntoDraft(draft:BatchDraft,incoming:ScaffoldRow[]):BatchDraft {
  if(!incoming.length)return draft;
  const values={...draft.commonValues};
  const commonKeys=draft.commonKeys.filter(key=>{
    const defined=new Set(incoming.map(r=>r.values[key]).filter(present));
    if(defined.size>1) return false;
    if(defined.size===1) values[key]=[...defined][0]!;
    return true;
  });
  const rows=incoming.map(row=>({...row,values:{...row.values,...Object.fromEntries(draft.commonKeys.filter(k=>!commonKeys.includes(k)&&!present(row.values[k])&&present(values[k])).map(k=>[k,values[k]]))}}));
  return {...draft,rows,selectedId:rows[0]!.id,commonKeys,commonValues:Object.fromEntries(commonKeys.filter(k=>present(values[k])).map(k=>[k,values[k]!]))};
}
export function filenameIssue(raw:string) {
  const name=raw.trim();
  const stem=name.replace(/\.tdraw$/i,'');
  if(!stem)return '请输入批次文件名';
  if(name.length>240||/[<>:"/\\|?*\x00-\x1f]/.test(name)||/[. ]$/.test(stem)||/^(con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])(?:\.|$)/i.test(stem))return '文件名不合法，不能含路径或 Windows 保留名称';
  return '';
}
